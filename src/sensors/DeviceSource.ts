/**
 * この端末のマイクと加速度・ジャイロを、1本の SensorSource にまとめる（#14）。
 *
 * パイプライン（detect）は、入力を1つだけ受け取る。マイク（MicSource）と動き（MotionSource）を同じ時計
 * （計測開始からの秒）で動かし、イベントを同じ listener に流す。さらに 1秒ごとにハートビートを流し、
 * detect がセンサーの停止を確かめられるようにする（health.ts）。
 * アプリ版（Capacitor）では、マイクの許可を得たら、画面を消しても計測を続ける仕組みをオンにし、停止で戻す（keepAlive.ts）。
 *
 * ```
 * MicSource    ─ AudioChunk ──┐
 * MotionSource ─ MotionEvent ─┼─▶ listener（detect）
 * 1秒ごと      ─ Heartbeat ───┘
 * ```
 */
import { canKeepAlive, startKeepAlive, stopKeepAlive } from './keepAlive.ts'
import { MicSource } from './MicSource.ts'
import { MotionSource } from './MotionSource.ts'
import type { SensorListener, SensorSource } from './SensorSource.ts'

export class DeviceSource implements SensorSource {
  readonly name = 'device'
  readonly mic: MicSource
  readonly motion = new MotionSource()
  private timer: number | null = null
  /** 画面を消しても計測を続ける仕組みを、オンにしようとしたか（停止で戻すため） */
  private keepingAlive = false
  /**
   * 画面を消しても計測を続けられるか（画面に出す）。'unsupported' はブラウザ（PWA）、'pending' はマイクの許可の前、
   * 'on' はオン、それ以外はオンにできなかった理由
   */
  keepAlive: string = canKeepAlive() ? 'pending' : 'unsupported'

  constructor(sampleRate = 48000) {
    this.mic = new MicSource(sampleRate, async () => {
      if (!canKeepAlive()) return
      try {
        this.keepingAlive = true
        await startKeepAlive()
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
    try {
      // 両方が終わる（stop が呼ばれる）まで待つ。マイクの許可が得られないなどで片方が失敗したら、もう片方も止める
      await Promise.all([this.mic.start(listener, startedAtMs), this.motion.start(listener, startedAtMs)])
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
    if (this.keepingAlive) {
      this.keepingAlive = false
      // 戻せなくても、計測は止まっている。通知が残るだけなので、画面には出さない
      stopKeepAlive().catch(() => {})
    }
  }
}
