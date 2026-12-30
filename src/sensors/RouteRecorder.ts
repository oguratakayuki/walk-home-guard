/**
 * 通勤ルートの登録の間だけ、位置を受け取って残す（#175、ADR-011 の 1・2）。
 *
 * - 見守りの位置（LocationSource）とは別。見守りは緯度経度を捨てるが、ここは本人が登録を始めたときだけ残す
 * - 点は commuteRoute.ts の shouldKeep で間引き、残すたびに端末の中（routeStore.ts）に保存する
 * - 間引かない生の点と、気圧・衛星（#185）も一緒に残す。地下で位置が飛ぶ様子を、あとから確かめるため（#186）
 * - 画面を消しても続ける：フォアグラウンドサービス（位置の種類だけ）で、通知に「ルートを登録中」を出す（ADR-004）
 * - 押し忘れ：3時間で止める。登録した場所に着いて 10分動かなければ、画面に「終えますか」を出す
 *
 * 外へは送らない。生の点は、タイムラインで確かめたら消す（confirmTrip、#177）。
 */
import { Geolocation } from '@capacitor/geolocation'
import {
  arrivedAt,
  type Direction,
  finishTrip,
  newTrip,
  type Place,
  type RawRouteFix,
  type RegisteredTrip,
  type RouteFix,
  shouldAutoStop,
  shouldKeep,
} from '../core/commuteRoute.ts'
import { subscribeEnvironment } from './EnvironmentSource.ts'
import { startKeepAlive } from './keepAlive.ts'
import { requestLocationPermission, speedOf } from './LocationSource.ts'
import { deleteTrip, saveTrip } from './routeStore.ts'

export interface RouteRecorderState {
  trip: RegisteredTrip
  /** 最後に届いた位置の精度（m）。残さなかった点も含む */
  lastAccuracyM: number | null
  /** 着いたとみなした場所（「登録を終えますか」を出す）。なければ null */
  arrived: Place | null
}

const DIRECTION_TEXT: Record<Direction, string> = { outbound: '行き', return: '帰り' }

/** 押し忘れを確かめる間隔。位置が届かない間（地下など）も確かめるため、位置とは別に回す */
const CHECK_INTERVAL_MS = 30_000

export class RouteRecorder {
  private trip: RegisteredTrip | null = null
  private watchId: string | null = null
  private timer: ReturnType<typeof setInterval> | null = null
  private lastAccuracyM: number | null = null
  /** 画面を消しても動かす仕組みを、やめるための関数 */
  private releaseKeepAlive: (() => Promise<void>) | null = null
  /** 気圧と衛星の受け取りを、やめるための関数 */
  private stopEnvironment: (() => void) | null = null
  /** 保存を 1つずつ順に行う（前の保存が終わる前に次を書くと、古い中身で上書きされうるため） */
  private saving: Promise<void> = Promise.resolve()

  private readonly places: readonly Place[]
  private readonly onChange: (state: RouteRecorderState | null, finished?: RegisteredTrip | null) => void

  /**
   * @param places 着いたかを確かめる場所（家・勤め先）
   * @param onChange 点が増えた・着いた・止まったとき。止まったときは state が null で、finished に終えた移動（残さなければ null）
   */
  constructor(places: readonly Place[], onChange: (state: RouteRecorderState | null, finished?: RegisteredTrip | null) => void) {
    this.places = places
    this.onChange = onChange
  }

  /** 登録を始める。位置の許可がなければ、理由を投げる */
  async start(direction: Direction): Promise<void> {
    const permission = await requestLocationPermission()
    if (permission !== 'on') throw new Error(permission === 'denied' ? '位置の許可がありません' : `位置を使えません（${permission}）`)
    this.releaseKeepAlive = await startKeepAlive({
      location: true,
      microphone: false,
      title: `ルートを登録中（${DIRECTION_TEXT[direction]}）`,
      body: '着いたら、アプリで「登録を終える」を押してください',
    })
    this.trip = { ...newTrip(direction, Date.now()), rawFixes: [], pressure: [], gnss: [] }
    this.save()
    // 気圧と衛星（#185）。ブラウザ版・センサーのない端末では、何も届かない。保存は、位置の保存と一緒に行う
    const environment = await subscribeEnvironment({
      pressure: (tMs, hPa) => {
        if (this.trip) this.trip.pressure?.push({ tMs, hPa })
      },
      gnss: (tMs, sample) => {
        if (this.trip) this.trip.gnss?.push({ tMs, ...sample })
      },
    })
    this.stopEnvironment = environment.unsubscribe
    this.watchId = await Geolocation.watchPosition(
      { enableHighAccuracy: true, interval: 1000, minimumUpdateInterval: 1000, maximumAge: 0, timeout: 10000 },
      (position) => {
        if (!position || !this.trip) return
        const { latitude, longitude, accuracy, altitude, heading } = position.coords
        const fix: RouteFix = { tMs: Date.now(), latitude, longitude, accuracyM: accuracy }
        this.lastAccuracyM = accuracy
        // 間引かない生の点（#185）。分からない値（null）は省く
        const raw: RawRouteFix = { ...fix }
        const speedMps = speedOf(position)
        if (speedMps !== null) raw.speedMps = speedMps
        if (typeof altitude === 'number') raw.altitudeM = altitude
        if (typeof heading === 'number' && Number.isFinite(heading)) raw.headingDeg = heading
        this.trip.rawFixes?.push(raw)
        if (shouldKeep(this.trip.fixes.at(-1), fix)) {
          this.trip = { ...this.trip, fixes: [...this.trip.fixes, fix] }
          this.save()
        }
        this.notify()
      },
    )
    this.timer = setInterval(() => this.check(), CHECK_INTERVAL_MS)
    this.notify()
  }

  /** 「登録を終える」：確かめ待ちにして保存する。ほとんど動いていなければ、何も残さない */
  async finish(): Promise<RegisteredTrip | null> {
    const trip = this.trip
    await this.release()
    if (!trip) return null
    const finished = finishTrip(trip)
    if (finished) await this.queue(() => saveTrip(finished))
    else await this.queue(() => deleteTrip(trip.id))
    this.onChange(null, finished)
    return finished
  }

  /** 「やめる」：それまでの点を消す */
  async cancel(): Promise<void> {
    const trip = this.trip
    await this.release()
    if (trip) await this.queue(() => deleteTrip(trip.id))
    this.onChange(null, null)
  }

  private check(): void {
    if (!this.trip) return
    if (shouldAutoStop(this.trip, Date.now())) {
      this.finish().catch(() => {})
      return
    }
    // 間引いた点が増えない間（地下・止まっている間）も、生の点と気圧・衛星を保存する
    this.save()
    this.notify()
  }

  private notify(): void {
    if (!this.trip) return
    this.onChange({ trip: this.trip, lastAccuracyM: this.lastAccuracyM, arrived: arrivedAt(this.trip, this.places, Date.now()) })
  }

  private save(): void {
    const trip = this.trip
    if (trip) this.queue(() => saveTrip(trip)).catch(() => {})
  }

  private queue(task: () => Promise<void>): Promise<void> {
    this.saving = this.saving.then(task, task)
    return this.saving
  }

  /** 位置の受け取りと、画面オフの仕組みを止める */
  private async release(): Promise<void> {
    this.trip = null
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    if (this.watchId !== null) await Geolocation.clearWatch({ id: this.watchId }).catch(() => {})
    this.watchId = null
    this.stopEnvironment?.()
    this.stopEnvironment = null
    const release = this.releaseKeepAlive
    this.releaseKeepAlive = null
    await release?.().catch(() => {})
  }
}

/** 今の位置を 1回だけ受け取る（「今いる所を家にする」）。精度が悪ければ投げる */
export async function currentPosition(): Promise<{ latitude: number; longitude: number; accuracyM: number }> {
  const permission = await requestLocationPermission()
  if (permission !== 'on') throw new Error('位置の許可がありません')
  const position = await Geolocation.getCurrentPosition({ enableHighAccuracy: true, timeout: 20000, maximumAge: 0 })
  const { latitude, longitude, accuracy } = position.coords
  if (accuracy > 50) throw new Error(`位置の精度が悪いです（${Math.round(accuracy)}m）。外に近い所で、もう一度押してください`)
  return { latitude, longitude, accuracyM: accuracy }
}
