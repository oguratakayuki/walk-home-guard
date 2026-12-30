/**
 * 実機の移動の速さを SensorSource のイベント（SpeedEvent）にして流す（#82、ADR-003 の ①）。
 *
 * - 速さは、GPS の受信機が直接はかった値（`coords.speed`、m/s）を使う。位置の差分からは求めない
 *   （ビルの間で位置が 10〜30m 飛んでも、崩れにくいため）
 * - **緯度経度は、受け取ったこの場所で捨てる**。イベントにも、info にも入れない
 *   - 例外（#118・#130）：前の位置・地下に入った点からの距離を出すため、**3点まで**（直前の位置・直前の良い位置・
 *     入った点）をメモリに置く（relativeMoves.ts）。止めたら消す。保存も、外への受け渡しもしない。
 *     イベントに入れるのは、距離（m）と秒数だけ
 * - 例外（#185）：記録モードでは（recordPosition）、緯度経度も PositionEvent で流す。見守りでは流さない（ADR-003 の追記）
 * - 位置の許可がない・おおよその位置だけ許可された（速さが取れない）・端末の位置の機能がオフ、のときは、
 *   計測を止めずに、速さを流さないだけにする（パイプラインは動きだけで判定する）
 *
 * アプリ版（Capacitor）では、Android の位置のサービス（Google Play 開発者サービス）から受け取る。
 * ブラウザでは、ブラウザの位置の機能（navigator.geolocation）から受け取る（プラグインが切り替える）。
 */
import { Capacitor } from '@capacitor/core'
import { Geolocation, type Position } from '@capacitor/geolocation'
import { RelativeMoves } from './relativeMoves.ts'
import type { PositionEvent, SensorListener } from './SensorSource.ts'

/**
 * 位置の状態。'pending'：許可を待っている ／ 'on'：受け取っている ／ 'denied'：許可がない ／
 * 'coarse'：おおよその位置だけ許可（速さが取れない）／ それ以外：受け取れなかった理由
 */
export type LocationStatus = 'pending' | 'on' | 'denied' | 'coarse' | string

export interface LocationInfo {
  status: LocationStatus
  /** 届いた位置の数 */
  count: number
  /** そのうち、速さが付いていなかった数 */
  withoutSpeed: number
  /** 最後に届いた速さ（m/s）。まだなければ null */
  lastSpeedMps: number | null
  /** 最後に届いた位置の精度（m）。緯度経度ではなく、どれだけ確かかの目安なので画面に出す */
  lastAccuracyM: number | null
}

/**
 * 位置の許可を求める。速さに要る「正確な位置」が許可されたかを返す。
 * Android 14 以降、位置の種類のフォアグラウンドサービスを始めるには、その前にこの許可が要る（keepAlive.ts）
 */
export async function requestLocationPermission(): Promise<LocationStatus> {
  // ブラウザでは、位置を受け取り始めたときにブラウザが許可を求める。ここでは機能があるかだけ見る
  if (!Capacitor.isNativePlatform()) return 'geolocation' in navigator ? 'on' : '❔ この端末では位置を使えない'
  try {
    const status = await Geolocation.requestPermissions({ permissions: ['location'] })
    if (status.location === 'granted') return 'on'
    // Android 12 以降は「おおよその位置」だけを選べる。そのときは速さが付かないので使わない
    return status.coarseLocation === 'granted' ? 'coarse' : 'denied'
  } catch (error) {
    // 端末の位置の機能（設定の「位置情報」）がオフだと、ここで失敗する
    return `失敗：${error instanceof Error ? error.message : String(error)}`
  }
}

/** 位置の情報から、速さ（m/s）だけを取り出す。付いていない・壊れた値なら null */
export function speedOf(position: Pick<Position, 'coords'>): number | null {
  const speed = position.coords.speed
  return typeof speed === 'number' && Number.isFinite(speed) && speed >= 0 ? speed : null
}

export class LocationSource {
  readonly name = 'location'
  info: LocationInfo = newInfo('pending')
  /** 緯度経度も流すか（記録モードだけ。#185） */
  recordPosition = false
  private watchId: string | null = null
  private finish: (() => void) | null = null
  /** 距離を出すためだけに、位置を 3点まで持つ（#118・#130）。どこにも渡さない */
  private readonly moves = new RelativeMoves()

  /**
   * 速さを流し始める。stop() まで終わらない。
   * @param ready 位置の許可を求めた結果（DeviceSource が、マイクの許可のあとに求める）。'on' 以外なら流さない
   * @param startedAtMs 計測を始めた時刻（performance.now() の値）。音・動きと同じ時計にそろえる
   */
  async start(listener: SensorListener, startedAtMs: number, ready: Promise<LocationStatus>): Promise<void> {
    this.info = newInfo('pending')
    this.moves.reset()
    const finished = new Promise<void>((resolve) => {
      this.finish = resolve
    })
    // 許可を待つ間に止められたら、そこで終える
    const status = await Promise.race([ready, finished.then(() => 'stopped')])
    if (status === 'stopped') return
    this.info.status = status
    if (status !== 'on') return finished

    try {
      const id = await Geolocation.watchPosition(
        // 1秒ごとを頼む（端末が守れるとは限らない）。GPS を使う（enableHighAccuracy）と速さが付く
        { enableHighAccuracy: true, interval: 1000, minimumUpdateInterval: 1000, maximumAge: 0, timeout: 10000 },
        (position, error) => {
          if (!position) {
            if (error) this.info.status = `失敗：${error.message ?? String(error)}`
            return
          }
          const speedMps = speedOf(position)
          const t = (performance.now() - startedAtMs) / 1000
          // 緯度経度は、距離にするためだけに読む（#118・#130）。イベントには距離と秒数だけを入れる
          const { latitude, longitude, accuracy } = position.coords
          const move = this.moves.push({ t, latitude, longitude, accuracyM: accuracy })
          this.info.status = 'on'
          this.info.count += 1
          if (speedMps === null) this.info.withoutSpeed += 1
          this.info.lastSpeedMps = speedMps
          this.info.lastAccuracyM = position.coords.accuracy
          // 時刻は、届いた時刻で付ける（GPS の時刻は端末の時計と別なので）。1秒ごとの判定には十分
          // 精度（m）は、記録モード（#21）で、速さをどれだけ信じてよいかを見るために一緒に流す
          listener({ kind: 'speed', t, speedMps, accuracyM: position.coords.accuracy, ...move })
          if (this.recordPosition) listener(positionEvent(t, position))
        },
      )
      // 受け取り始めるのを待つ間に止められていたら、すぐ止める
      if (this.finish === null) await Geolocation.clearWatch({ id })
      else this.watchId = id
    } catch (error) {
      this.info.status = `失敗：${error instanceof Error ? error.message : String(error)}`
    }
    return finished
  }

  stop(): void {
    this.moves.reset()
    if (this.watchId !== null) Geolocation.clearWatch({ id: this.watchId }).catch(() => {})
    this.watchId = null
    this.finish?.()
    this.finish = null
  }
}

/** 位置の情報から、記録モードの PositionEvent を作る（#185）。分からない値（null・NaN）は省く */
export function positionEvent(t: number, position: Pick<Position, 'coords'>): PositionEvent {
  const { latitude, longitude, accuracy, altitude, heading } = position.coords
  const event: PositionEvent = { kind: 'position', t, latitude, longitude, accuracyM: accuracy }
  const known = (v: number | null | undefined): v is number => typeof v === 'number' && Number.isFinite(v)
  if (known(altitude)) event.altitudeM = altitude
  if (known(heading)) event.headingDeg = heading
  const speedMps = speedOf(position)
  if (speedMps !== null) event.speedMps = speedMps
  return event
}

function newInfo(status: LocationStatus): LocationInfo {
  return { status, count: 0, withoutSpeed: 0, lastSpeedMps: null, lastAccuracyM: null }
}
