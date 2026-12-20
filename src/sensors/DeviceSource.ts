/**
 * この端末のマイクと加速度・ジャイロを、1本の SensorSource にまとめる（#14）。
 *
 * パイプライン（detect）は、入力を1つだけ受け取る。マイク（MicSource）と動き（MotionSource）を同じ時計
 * （計測開始からの秒）で動かし、イベントを同じ listener に流す。さらに 1秒ごとにハートビートを流し、
 * detect がセンサーの停止を確かめられるようにする（health.ts）。
 *
 * ```
 * MicSource    ─ AudioChunk ──┐
 * MotionSource ─ MotionEvent ─┼─▶ listener（detect）
 * 1秒ごと      ─ Heartbeat ───┘
 * ```
 */
import { MicSource } from './MicSource.ts'
import { MotionSource } from './MotionSource.ts'
import type { SensorListener, SensorSource } from './SensorSource.ts'

export class DeviceSource implements SensorSource {
  readonly name = 'device'
  readonly mic: MicSource
  readonly motion = new MotionSource()
  private timer: number | null = null

  constructor(sampleRate = 48000) {
    this.mic = new MicSource(sampleRate)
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
  }
}
