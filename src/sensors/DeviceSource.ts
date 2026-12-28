/**
 * この端末のマイクと加速度・ジャイロ・移動の速さ（#82）を、1本の SensorSource にまとめる（#14）。
 *
 * パイプライン（detect）は、入力を1つだけ受け取る。マイク（MicSource）と動き（MotionSource）を同じ時計
 * （計測開始からの秒）で動かし、イベントを同じ listener に流す。さらに 1秒ごとにハートビートを流し、
 * detect がセンサーの停止を確かめられるようにする（health.ts）。
 * マイクの許可を得たら、位置の許可を求め（許可のダイアログが重ならないよう、この順にする）、
 * アプリ版（Capacitor）では、画面を消しても計測を続ける仕組みをオンにし、停止で戻す（keepAlive.ts）。
 * 位置の許可がなくても、計測は止めない（速さを流さず、動きだけで判定する）。
 *
 * ```
 * MicSource      ─ AudioChunk ───┐
 * MotionSource   ─ MotionEvent ──┤
 * LocationSource ─ SpeedEvent ───┤
 * HandlingSource ─ HandlingEvent ┼─▶ listener（detect）
 * ProximitySource ─ ProximityEvent ┤（記録モードだけ。#37）
 * 1秒ごと        ─ Heartbeat ────┘
 * ```
 *
 * 接近センサー（外付け。#37・ADR-009）は、使えなくても計測を止めない。届かないことがある前提で扱う。
 */
import { HandlingSource } from './HandlingSource.ts'
import { canKeepAlive, startKeepAlive, stopKeepAlive } from './keepAlive.ts'
import { LocationSource, type LocationStatus, requestLocationPermission } from './LocationSource.ts'
import { MicSource } from './MicSource.ts'
import { MotionSource } from './MotionSource.ts'
import { ProximitySource } from './ProximitySource.ts'
import type { SensorListener, SensorSource } from './SensorSource.ts'

export class DeviceSource implements SensorSource {
  readonly name = 'device'
  readonly mic: MicSource
  readonly motion = new MotionSource()
  readonly location = new LocationSource()
  /** スマホの操作（タッチ・前に出た・裏に回った。#103） */
  readonly handling = new HandlingSource()
  /** 接近センサー（#37）。使わないとき（記録モード以外）は null。BLE の受け取りは電池を多く使うため */
  readonly proximity: ProximitySource | null
  /** 位置の許可を求めた結果を、LocationSource に渡す（マイクの許可のあとに決まる） */
  private resolveLocation: ((status: LocationStatus) => void) | null = null
  private timer: number | null = null
  /** 画面を消しても計測を続ける仕組みを、オンにしようとしたか（停止で戻すため） */
  private keepingAlive = false
  /**
   * 画面を消しても計測を続けられるか（画面に出す）。'unsupported' はブラウザ（PWA）、'pending' はマイクの許可の前、
   * 'on' はオン、それ以外はオンにできなかった理由
   */
  keepAlive: string = canKeepAlive() ? 'pending' : 'unsupported'

  constructor(sampleRate = 48000, options: { proximity?: boolean } = {}) {
    this.proximity = options.proximity ? new ProximitySource() : null
    this.mic = new MicSource(sampleRate, async () => {
      const location = await requestLocationPermission()
      this.resolveLocation?.(location)
      if (!canKeepAlive()) return
      try {
        this.keepingAlive = true
        await startKeepAlive({ location: location === 'on' })
        this.keepAlive = 'on'
      } catch (error) {
        // オンにできなくても、画面をつけたままなら計測できる。止めずに、理由を画面に出す
        this.keepAlive = `失敗：${error instanceof Error ? error.message : String(error)}`
      }
    })
  }

  get sampleRate(): number {
    return this.mic.sampleRate
  }

  async start(listener: SensorListener): Promise<void> {
    const startedAtMs = performance.now()
    const seconds = () => (performance.now() - startedAtMs) / 1000
    this.timer = window.setInterval(() => listener({ kind: 'heartbeat', t: seconds() }), 1000)
    const locationReady = new Promise<LocationStatus>((resolve) => {
      this.resolveLocation = resolve
    })
    try {
      // すべてが終わる（stop が呼ばれる）まで待つ。マイクの許可が得られないなどで1つが失敗したら、ほかも止める
      await Promise.all([
        this.mic.start(listener, startedAtMs),
        this.motion.start(listener, startedAtMs),
        this.location.start(listener, startedAtMs, locationReady),
        this.handling.start(listener, startedAtMs),
        // 使わないときは、すぐに終わる Promise を置く（Promise.all の並びをそろえる）
        this.proximity?.start(listener, startedAtMs) ?? Promise.resolve(),
      ])
    } catch (error) {
      this.stop()
      throw error
    }
  }

  stop(): void {
    if (this.timer !== null) window.clearInterval(this.timer)
    this.timer = null
    this.mic.stop()
    this.motion.stop()
    this.location.stop()
    this.handling.stop()
    this.proximity?.stop()
    this.resolveLocation = null
    if (this.keepingAlive) {
      this.keepingAlive = false
      // 戻せなくても、計測は止まっている。通知が残るだけなので、画面には出さない
      stopKeepAlive().catch(() => {})
    }
  }
}
