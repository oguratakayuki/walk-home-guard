/**
 * 画面を消しても計測を続けるための仕組みを、オン・オフする（#14。ADR-004 の案 A）。
 *
 * アプリ版（Capacitor）の中でだけ動く。ブラウザ（PWA）では何もしない（画面を消すと止まる。ADR-001）。
 * 1. フォアグラウンドサービス（マイクの種類。位置の許可があれば位置の種類も。#82）：通知欄に「見守り中」を出し、
 *    Android にアプリを止めないよう頼む。これがないと、Android は裏に回ったアプリのマイクに 0 だけの音を渡し、
 *    位置も届けなくなる
 * 2. WebView に「見えている」と思わせ続ける（android の KeepVisibleWebView）：これがないと、
 *    画面が消えて約1分で、WebView がページの JavaScript と音の処理を止める
 *
 * Spike #25 の試験の画面で確かめた手順と同じ（結果は ADR-004。試験の画面は #125 で消した）。
 *
 * 記録モードとルートの登録は、同時に使うことがある（#185）。startKeepAlive は、やめるための関数を返す。
 * 使っている機能の頼みを合わせて 1つのサービスにし（keepAliveRequests.ts）、最後の 1つがやめたら止める。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { ForegroundService, ServiceType } from '@capawesome-team/capacitor-android-foreground-service'
import { combineRequests, type KeepAliveRequest, sameRequest } from './keepAliveRequests.ts'

/**
 * アプリ側（android/.../WebViewVisibilityPlugin.java）のプラグイン。registerPlugin は、名前で Java のクラスとつなぐ。
 * 型は自分で書く（Java から型は作られない）
 */
interface WebViewVisibility {
  setKeepVisible(options: { enabled: boolean }): Promise<void>
}
const webViewVisibility = registerPlugin<WebViewVisibility>('WebViewVisibility')

/** 通知の番号。同じ番号で出し直すと、通知が1つにまとまる */
const NOTIFICATION_ID = 1

/** アプリ版の中で動いているか */
export function canKeepAlive(): boolean {
  return Capacitor.isNativePlatform()
}

/** 今使っている機能の頼み。キーは、startKeepAlive を呼ぶたびに作る印（Symbol） */
const requests = new Map<symbol, KeepAliveRequest>()
/** 今のサービスの形。動いていなければ null */
let current: KeepAliveRequest | null = null
/** サービスを出し直す・止める処理を、順番に行うためのつなぎ */
let applying: Promise<void> = Promise.resolve()

/**
 * 画面を消しても計測を続けるようにする。マイクの許可（と位置の許可）を得たあと（画面が見えている間）に呼ぶ。
 * Android 14 以降は、この順でないと、その種類のフォアグラウンドサービスを始められない。
 * 位置の許可がないのに位置の種類で始めると失敗するので、許可があるときだけ足す
 * @param options.location 位置の種類も足すか
 * @param options.microphone マイクの種類を使うか（既定 true）。ルートの登録（#175）は位置だけなので false
 * @param options.title・options.body 通知に出す文（既定は見守りの文）
 * @returns やめるための関数。ほかの機能がまだ使っていれば、サービスは止めずに形だけ直す
 */
export async function startKeepAlive(options: {
  location: boolean
  microphone?: boolean
  title?: string
  body?: string
}): Promise<() => Promise<void>> {
  if (!canKeepAlive()) return async () => {}
  const key = Symbol('keepAlive')
  requests.set(key, {
    location: options.location,
    microphone: options.microphone ?? true,
    title: options.title ?? '見守り中',
    body: options.body ?? (options.location ? 'マイク・動きのセンサー・位置の速さで計測しています' : 'マイクと動きのセンサーで計測しています'),
  })
  // 通知を出す許可（Android 13 以降）。断られても、サービスは動く（通知が見えないだけ）
  try {
    await ForegroundService.requestPermissions()
    await apply()
  } catch (error) {
    // 始められなかった頼みは残さない（残すと、ほかの機能がやめてもサービスが止まらない）
    requests.delete(key)
    throw error
  }
  let released = false
  return async () => {
    if (released) return
    released = true
    requests.delete(key)
    await apply()
  }
}

/** 頼みを合わせた形に、サービスを合わせる（出し直す・止める）。順番に行う */
function apply(): Promise<void> {
  const run = async () => {
    const next = combineRequests([...requests.values()])
    if (sameRequest(current, next)) return
    if (next === null) {
      // 元に戻す。計測していないときは、普通のアプリと同じに止まるようにする（ADR-004 の 3）
      await webViewVisibility.setKeepVisible({ enabled: false })
      await ForegroundService.stopForegroundService()
      current = null
      return
    }
    // 種類はビットの組み合わせ（マイク 128 ＋ 位置 8）。プラグインの型は1つの値なので、as で渡す
    const serviceType = ((next.microphone ? ServiceType.Microphone : 0) | (next.location ? ServiceType.Location : 0)) as ServiceType
    // 動いている間に呼ぶと、同じ番号の通知とサービスの種類を出し直す
    await ForegroundService.startForegroundService({ id: NOTIFICATION_ID, title: next.title, body: next.body, smallIcon: 'ic_stat_monitor', serviceType, silent: true })
    await webViewVisibility.setKeepVisible({ enabled: true })
    current = next
  }
  // 前の処理が失敗しても、次は行う（Ruby の ensure に近い）
  applying = applying.then(run, run)
  return applying
}
