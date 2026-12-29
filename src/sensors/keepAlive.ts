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
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { ForegroundService, ServiceType } from '@capawesome-team/capacitor-android-foreground-service'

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

/**
 * 画面を消しても計測を続けるようにする。マイクの許可（と位置の許可）を得たあと（画面が見えている間）に呼ぶ。
 * Android 14 以降は、この順でないと、その種類のフォアグラウンドサービスを始められない。
 * 位置の許可がないのに位置の種類で始めると失敗するので、許可があるときだけ足す
 * @param options.location 位置の種類も足すか
 * @param options.microphone マイクの種類を使うか（既定 true）。ルートの登録（#175）は位置だけなので false
 * @param options.title・options.body 通知に出す文（既定は見守りの文）
 */
export async function startKeepAlive(options: { location: boolean; microphone?: boolean; title?: string; body?: string }): Promise<void> {
  if (!canKeepAlive()) return
  const microphone = options.microphone ?? true
  // 通知を出す許可（Android 13 以降）。断られても、サービスは動く（通知が見えないだけ）
  await ForegroundService.requestPermissions()
  // 種類はビットの組み合わせ（マイク 128 ＋ 位置 8）。プラグインの型は1つの値なので、as で渡す
  const serviceType = ((microphone ? ServiceType.Microphone : 0) | (options.location ? ServiceType.Location : 0)) as ServiceType
  await ForegroundService.startForegroundService({
    id: NOTIFICATION_ID,
    title: options.title ?? '見守り中',
    body: options.body ?? (options.location ? 'マイク・動きのセンサー・位置の速さで計測しています' : 'マイクと動きのセンサーで計測しています'),
    smallIcon: 'ic_stat_monitor',
    serviceType,
    silent: true,
  })
  await webViewVisibility.setKeepVisible({ enabled: true })
}

/** 元に戻す。計測していないときは、普通のアプリと同じに止まるようにする（ADR-004 の 3） */
export async function stopKeepAlive(): Promise<void> {
  if (!canKeepAlive()) return
  await webViewVisibility.setKeepVisible({ enabled: false })
  await ForegroundService.stopForegroundService()
}
