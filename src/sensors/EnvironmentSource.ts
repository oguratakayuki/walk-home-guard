/**
 * 気圧と衛星の受かり方（#185）を、SensorSource のイベント（pressure・gnss）にして流す。
 *
 * - 読むのは Android のコード（android/.../EnvironmentSensorsPlugin.java）。WebView からは読めないため
 * - ブラウザ版（PWA）では何も流さない（status は 'unsupported'）
 * - プラグインは 1つなので、記録モードとルートの登録が同時に使っても、読み始めるのは 1回だけにする
 *   （使う人の数を数える。Ruby の参照カウント）。どちらかが止めても、もう一方には届き続ける
 */
import { Capacitor, type PluginListenerHandle, registerPlugin } from '@capacitor/core'
import type { GnssSample, PressureSample } from '../core/signals.ts'
import type { SensorListener } from './SensorSource.ts'

interface RawPressure {
  tMs: number
  hPa: number
}
interface RawGnss {
  tMs: number
  visible: number
  used: number
  meanCn0Used: number
  maxCn0: number
}

interface EnvironmentSensors {
  available(): Promise<{ pressure: boolean; gnss: boolean }>
  start(options: { pressure: boolean; gnss: boolean }): Promise<{ pressure: boolean; gnss: boolean }>
  stop(): Promise<void>
  addListener(event: 'pressure', fn: (data: RawPressure) => void): Promise<PluginListenerHandle>
  addListener(event: 'gnss', fn: (data: RawGnss) => void): Promise<PluginListenerHandle>
}

// registerPlugin は、名前で Java のクラス（@CapacitorPlugin(name = "EnvironmentSensors")）とつなぐ
const plugin = registerPlugin<EnvironmentSensors>('EnvironmentSensors')

/** 端末の時計（ミリ秒）で届いた気圧と衛星。受け取る人ごとに、自分の時計（計測の秒）に直す */
export interface EnvironmentListener {
  pressure?: (tMs: number, hPa: number) => void
  gnss?: (tMs: number, sample: Omit<GnssSample, 't'>) => void
}

const listeners = new Set<EnvironmentListener>()
let handles: PluginListenerHandle[] = []
let starting: Promise<{ pressure: boolean; gnss: boolean }> | null = null

/**
 * 気圧と衛星を受け取り始める。返す関数を呼ぶと、受け取るのをやめる（最後の 1人がやめたら、プラグインを止める）。
 * 返す started は、それぞれ読み始められたか（センサーがない・位置の許可がないなら false）
 */
export async function subscribeEnvironment(listener: EnvironmentListener): Promise<{ started: { pressure: boolean; gnss: boolean }; unsubscribe: () => void }> {
  if (!Capacitor.isNativePlatform()) return { started: { pressure: false, gnss: false }, unsubscribe: () => {} }
  listeners.add(listener)
  // ??= は、まだ始めていなければ始める（Ruby の @starting ||= ...）
  starting ??= (async () => {
    handles = await Promise.all([
      plugin.addListener('pressure', (d) => listeners.forEach((l) => l.pressure?.(d.tMs, d.hPa))),
      plugin.addListener('gnss', (d) =>
        listeners.forEach((l) =>
          l.gnss?.(d.tMs, { visible: d.visible, used: d.used, maxCn0: d.maxCn0, ...(d.meanCn0Used >= 0 ? { meanCn0Used: d.meanCn0Used } : {}) }),
        ),
      ),
    ])
    return plugin.start({ pressure: true, gnss: true })
  })().catch(() => ({ pressure: false, gnss: false }))
  const started = await starting
  let done = false
  return {
    started,
    unsubscribe: () => {
      if (done) return
      done = true
      listeners.delete(listener)
      if (listeners.size > 0) return
      starting = null
      const old = handles
      handles = []
      old.forEach((h) => void h.remove())
      plugin.stop().catch(() => {})
    },
  }
}

/** 状態：'unsupported' ブラウザ版 ／ 'pending' 始める前 ／ 'on' 受け取っている ／ 'off' センサーがない・許可がない */
export type EnvironmentStatus = 'unsupported' | 'pending' | 'on' | 'off'

/**
 * DeviceSource（記録モード）の中で使う形。ほかの入力と同じ start / stop で、計測の秒（t）に直したイベントを流す
 */
export class EnvironmentSource {
  readonly name = 'environment'
  pressureStatus: EnvironmentStatus = Capacitor.isNativePlatform() ? 'pending' : 'unsupported'
  gnssStatus: EnvironmentStatus = this.pressureStatus
  pressureCount = 0
  gnssCount = 0
  /** 最後に届いた気圧（hPa）。画面に出す */
  lastHPa: number | null = null
  /** 最後に届いた、位置に使った衛星の数 */
  lastUsed: number | null = null
  private unsubscribe: (() => void) | null = null
  private finish: (() => void) | null = null

  /**
   * @param startedAtMs 計測を始めた時刻（performance.now() の値）。端末の時計のミリ秒から、計測の秒に直すのに使う
   * @param ready 位置の許可を求め終えたら完了する Promise。衛星は位置の許可がないと読めないので、その後に始める
   */
  async start(listener: SensorListener, startedAtMs: number, ready: Promise<unknown> = Promise.resolve()): Promise<void> {
    if (!Capacitor.isNativePlatform()) return
    // 端末の時計（Date.now()）と performance.now() の差。tMs − これ − startedAtMs が、計測を始めてからのミリ秒
    const offsetMs = Date.now() - performance.now()
    const toT = (tMs: number) => (tMs - offsetMs - startedAtMs) / 1000
    const finished = new Promise<void>((resolve) => {
      this.finish = resolve
    })
    // 許可を待つ間に止められたら、そこで終える
    const go = await Promise.race([ready.then(() => true), finished.then(() => false)])
    if (!go) return
    const { started, unsubscribe } = await subscribeEnvironment({
      pressure: (tMs, hPa) => {
        this.pressureCount += 1
        this.lastHPa = hPa
        listener({ kind: 'pressure', t: toT(tMs), hPa } satisfies { kind: 'pressure' } & PressureSample)
      },
      gnss: (tMs, sample) => {
        this.gnssCount += 1
        this.lastUsed = sample.used
        listener({ kind: 'gnss', t: toT(tMs), ...sample })
      },
    })
    this.pressureStatus = started.pressure ? 'on' : 'off'
    this.gnssStatus = started.gnss ? 'on' : 'off'
    // 始めるのを待つ間に止められていたら、すぐやめる
    if (this.finish === null) unsubscribe()
    else this.unsubscribe = unsubscribe
    return finished
  }

  stop(): void {
    this.unsubscribe?.()
    this.unsubscribe = null
    this.finish?.()
    this.finish = null
  }
}
