/**
 * 接近センサーの知らせを SensorSource として流す（#37・ADR-009）。今は SwitchBot 人感センサーPro だけ。
 *
 * - BLE の画面で「自分のセンサー」に登録した機器（ownSensor.ts）の電波だけを使う。ほかの家の機器は使わない
 * - 電波の中身の読み方は core/bleAdvert.ts の readPresence（実機から読んだ仮説）
 * - 流すのは core/proximity.ts の形（機種によらない）。機器の番号（MAC アドレス）は流さない
 *
 * 使えなくても、記録・見守りは止めない（外付けのセンサーは、いつもあるとは限らないため）。
 * 登録がない・ブラウザ（PWA）・Bluetooth が切れている、などのときは、何も流さずに status に理由を書く。
 *
 * あとで足す：M5Stack ＋ サーマルカメラ（MLX90640）。同じ ProximityEvent を流す別の入力を作り、DeviceSource で選ぶ。
 */
import { keepName, readPresence } from '../core/bleAdvert.ts'
import { type ProximityReading, type ProximitySample, proximityAt, shouldKeep } from '../core/proximity.ts'
import { bleAvailability, startBleScan, stopBleScan } from './bleScan.ts'
import { loadOwnSensor } from './ownSensor.ts'
import type { SensorListener, SensorSource } from './SensorSource.ts'

/** 機器の名前（記録に残す。機種が替わっても見分けられるように） */
const DEVICE = 'switchbot-presence'

/**
 * 画面に出す状態。'off' は使わない（登録なし・ブラウザ）、'starting' は始めている途中、'on' は受け取り中、
 * それ以外は始められなかった理由
 */
export type ProximityStatus = 'off' | 'starting' | 'on' | string

export class ProximitySource implements SensorSource {
  readonly name = 'proximity'
  status: ProximityStatus = 'off'
  /** 最後に届いた知らせ（画面に出すため。記録に残したかどうかによらない） */
  last: ProximitySample | null = null
  private finish: (() => void) | null = null
  private startedAtMs = 0
  private scanning = false
  /** stop が呼ばれたか。始める途中（許可を聞いている間など）で止められたときに、受け取りを残さないため */
  private stopped = false

  /** @param startedAtMs 計測を始めた時刻（performance.now() の値）。ほかの入力と同じ時計にそろえる */
  async start(listener: SensorListener, startedAtMs = performance.now()): Promise<void> {
    this.startedAtMs = startedAtMs
    const own = loadOwnSensor()
    const available = bleAvailability()
    if (available !== 'ok') this.status = 'off'
    else if (own === null) this.status = 'off'
    else await this.scan(own, listener, startedAtMs)
    if (this.stopped) {
      // 始める途中で止められた。始まってしまった受け取りを止めて終える
      this.stop()
      return
    }
    // 止める（stop）まで待つ。ほかの入力（DeviceSource の Promise.all）と、終わり方をそろえる
    await new Promise<void>((resolve) => {
      this.finish = resolve
    })
  }

  private async scan(own: string, listener: SensorListener, startedAtMs: number): Promise<void> {
    this.status = 'starting'
    let name: string | null = null
    let kept: ProximitySample | null = null
    try {
      await startBleScan((deviceId, snapshot) => {
        if (deviceId !== own) return
        // 名前は、入っている電波と入っていない電波がある。覚えておく
        name = keepName(name, snapshot.name)
        const presence = readPresence(name, snapshot.fields)
        if (presence === null) return
        const sample: ProximitySample = {
          t: (performance.now() - startedAtMs) / 1000,
          device: DEVICE,
          state: presence.detected ? 'present' : 'absent',
          sinceChangeSec: presence.secondsSinceChange,
          rssi: snapshot.rssi,
        }
        this.last = sample
        if (!shouldKeep(kept, sample)) return
        kept = sample
        // { kind, ...sample } は、sample の中身に kind を足した新しいオブジェクト。Ruby の sample.merge(kind: ...)
        listener({ kind: 'proximity', ...sample })
      })
      this.scanning = true
      this.status = 'on'
    } catch (error) {
      // 許可を断った・Bluetooth が切れている など。記録は止めない
      this.status = `使えません：${error instanceof Error ? error.message : String(error)}`
    }
  }

  /** 今の読みと、最後に届いてからの秒数（画面に出すため）。古すぎれば unknown */
  now(): { reading: ProximityReading; ageSec: number | null } {
    if (this.last === null) return { reading: 'unknown', ageSec: null }
    const t = (performance.now() - this.startedAtMs) / 1000
    return { reading: proximityAt([this.last], t), ageSec: t - this.last.t }
  }

  stop(): void {
    this.stopped = true
    if (this.scanning) void stopBleScan().catch(() => {})
    this.scanning = false
    this.finish?.()
    this.finish = null
  }
}
