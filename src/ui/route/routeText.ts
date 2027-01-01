/**
 * ルートの登録の画面（#175）に出す文を決める。画面（RouteView.tsx）は並べるだけにし、文はここで単体テストする。
 */
import type { Direction, RegisteredTrip, TransportMode, TripState } from '../../core/commuteRoute.ts'

export const DIRECTION_TEXT: Record<Direction, string> = { outbound: '行き', return: '帰り' }

export const STATE_TEXT: Record<TripState, string> = {
  recording: '登録中',
  unconfirmed: '確かめ待ち',
  confirmed: '確かめた',
}

/** 時刻を「12/29（火）8:10」の形にする。端末の時刻帯で出す */
export function clockText(ms: number): string {
  const d = new Date(ms)
  const week = '日月火水木金土'[d.getDay()]
  return `${d.getMonth() + 1}/${d.getDate()}（${week}）${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** かかった時間を「1時間5分」「12分」の形にする */
export function durationText(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes < 60) return `${minutes}分`
  return `${Math.floor(minutes / 60)}時間${minutes % 60}分`
}

/** 距離を「850m」「1.7km」の形にする */
export function distanceText(m: number): string {
  return m < 1000 ? `${Math.round(m / 10) * 10}m` : `${(m / 1000).toFixed(1)}km`
}

/** 一覧の 1行：「12/29（火）8:10 行き 25分・1.7km（確かめ待ち）」 */
export function tripSummary(trip: RegisteredTrip): string {
  const distance = trip.segments.reduce((sum, s) => sum + s.distanceM, 0)
  const parts = [clockText(trip.startedAtMs), DIRECTION_TEXT[trip.direction]]
  if (trip.endedAtMs !== null) parts.push(`${durationText(trip.endedAtMs - trip.startedAtMs)}・${distanceText(distance)}`)
  return `${parts.join(' ')}（${STATE_TEXT[trip.state]}）`
}

/** 登録中の表示：「行きを登録中・12分・残した点 42」 */
export function recordingText(trip: RegisteredTrip, nowMs: number): string {
  return `${DIRECTION_TEXT[trip.direction]}を登録中・${durationText(nowMs - trip.startedAtMs)}・残した点 ${trip.fixes.length}`
}

/** 移動手段の名前と、タイムラインに出す印（#177） */
export const MODE_TEXT: Record<TransportMode, string> = {
  walk: '🚶 徒歩',
  bicycle: '🚲 自転車',
  bus: '🚌 バス',
  train: '🚃 電車',
  subway: '🚇 地下鉄',
  transfer: '🔁 乗り換え',
  unknown: '❔ 分からない',
}

/** 時刻だけ（「8:10」） */
export function timeText(ms: number): string {
  const d = new Date(ms)
  return `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`
}
