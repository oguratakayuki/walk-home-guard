/**
 * 実機の加速度・ジャイロを SensorSource として使う（#14）。devicemotion イベントを MotionEvent にして流す。
 *
 * - Android の Chrome では、devicemotion に許可は要らない（https の画面なら届く）。
 *   届かない端末（センサーがない・ブラウザの設定で止めている）は、detect の HealthMonitor が
 *   「動きが止まっている」と知らせる
 * - 周波数（1秒に何回届くか）を info に残す。機種によって 50〜100Hz と違う（リスク R5、#32）。
 *   動きの特徴量は 50Hz に並べ直してから計算するので、周波数が違っても使える
 */
import { toMotionSample } from './deviceMotion.ts'
import type { SensorListener, SensorSource } from './SensorSource.ts'

export interface MotionInfo {
  /** これまでに届いたイベントの数 */
  count: number
  /** 実際に届いた周波数（Hz）。届いたイベントの数 ÷ 最初から最後までの時間。2件未満なら null */
  measuredHz: number | null
  /** ブラウザが申告する間隔（DeviceMotionEvent.interval、ミリ秒） */
  intervalMs: number | null
}

export class MotionSource implements SensorSource {
  readonly name = 'motion'
  info: MotionInfo = { count: 0, measuredHz: null, intervalMs: null }
  private handler: ((event: DeviceMotionEvent) => void) | null = null
  private finish: (() => void) | null = null

  /** @param startedAtMs 計測を始めた時刻（performance.now() の値）。音と同じ時計にそろえるため、DeviceSource から渡す */
  async start(listener: SensorListener, startedAtMs = performance.now()): Promise<void> {
    let firstT: number | null = null
    this.info = { count: 0, measuredHz: null, intervalMs: null }
    this.handler = (event) => {
      const sample = toMotionSample(event, startedAtMs)
      if (!sample) return
      firstT ??= sample.t // `??=` は、null のときだけ代入する（Ruby の ||=）
      this.info.count += 1
      this.info.intervalMs = event.interval
      if (this.info.count >= 2 && sample.t > firstT) this.info.measuredHz = (this.info.count - 1) / (sample.t - firstT)
      listener({ kind: 'motion', ...sample })
    }
    window.addEventListener('devicemotion', this.handler)
    await new Promise<void>((resolve) => {
      this.finish = resolve
    })
  }

  stop(): void {
    if (this.handler) window.removeEventListener('devicemotion', this.handler)
    this.handler = null
    this.finish?.()
    this.finish = null
  }
}
