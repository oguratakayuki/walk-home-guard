/**
 * 登録した移動を区間に分け、区間ごとの移動手段を推測する（#176、決まりは PM 2027-01-02）。
 *
 * 手がかりは、点（時刻つきの位置）・地下の区間（#186）と地下鉄の推測（#187）・気圧・地上の線路と駅（#187 のデータ）。
 * 決まり（上から順に当てる）：
 * 1. 地下鉄：地下の区間で地下鉄と推測できたら、区間の始まりから、気圧が元に戻った時刻まで。
 *    そのあと区間の終わりまでは、駅の中を歩いた時間として、乗り換えの候補にする（2027-01-01 の実地で、戻った時刻は「地下から出る」の 4秒後）
 * 2. 電車：線路から 30m 以内で、時速 15km 以上で動いていた点のまとまり。駅に止まる 3分までは、間に入れてよい。
 *    時速 40km を超えた時間が 1分以上あるものだけ（線路沿いを走る自転車と分ける）。
 *    電車と電車の間で、その場から 50m 以内にいただけなら、長く止まっても停車とみなす
 *    （2027-01-01 の実地で、駅で 220秒止まった。乗り換えなら、ホームの間を歩くので動く）
 * 3. 徒歩：時速 8km 未満（線路の近くでも。大きな駅の中は、線路のすぐ近くを歩く）
 * 4. 残り：時速 30km を超えた時間があればバス、なければ自転車
 * 5. 乗り換え：鉄道（電車・地下鉄）と鉄道の間の徒歩で、点の 8割が駅の 300m 以内
 * 6. 1分より短い区間は、となりにまとめる
 *
 * 実地の記録での数字（ラベルの区間ごと）：地上の電車は速さの中央が時速 39〜105km・線路から 30m 以内が 95〜99%。
 * 大きな駅の中を歩くのは、速さの中央がほぼ 0・線路から 30m 以内が 79%。道を歩くのは時速 5km。
 */
import type { LatLon } from './geo.ts'
import { distanceM } from './geo.ts'
import type { RailData } from './railNetwork.ts'
import { distanceToLine, type Pt, toLocal } from './routeDeviation.ts'
import type { PressureAt, TimedPoint, WeakSpan } from './underground.ts'

/** 推測する移動手段（commuteRoute.ts の TransportMode と同じ値） */
export type InferredMode = 'walk' | 'bicycle' | 'bus' | 'train' | 'subway' | 'transfer' | 'unknown'

export interface ModeOptions {
  railNearM?: number
  movingKmh?: number
  trainKmh?: number
  trainFastSec?: number
  stationStopSec?: number
  stopStayM?: number
  walkKmh?: number
  busKmh?: number
  transferRadiusM?: number
  transferShare?: number
  minSegmentSec?: number
  speedWindowSec?: number
  exitRiseHPa?: number
}

export const MODE_DEFAULTS: Readonly<Required<ModeOptions>> = {
  railNearM: 30,
  movingKmh: 15,
  trainKmh: 40,
  trainFastSec: 60,
  stationStopSec: 180,
  stopStayM: 50,
  walkKmh: 8,
  busKmh: 30,
  transferRadiusM: 300,
  transferShare: 0.8,
  minSegmentSec: 60,
  /** 速さは、前後 30秒の点の間の距離から求める（1点ずつだと、点の揺れで速く出る） */
  speedWindowSec: 30,
  /** 区間に入る前より、これだけ高い間を「まだ地下」とみなす（hPa。地下の判定の 0.8 より小さく、戻りきるまでを取る） */
  exitRiseHPa: 0.3,
}

/** 推測した区間 1つ */
export interface ModePiece {
  startMs: number
  endMs: number
  mode: InferredMode
}

// ── 地上の線路と駅を、近くを速く探せる形にする ─────────────────────

/** 地上の線路の線分と駅を、格子（CELL_M 四方）に分けて持つ */
export interface RailIndex {
  origin: LatLon
  cells: Map<string, [Pt, Pt][]>
  stations: Pt[]
  /** stations と同じ順の、駅の緯度経度（乗り換えの印を、駅の所に描くため。#198） */
  stationsAt: LatLon[]
}

const CELL_M = 200

/**
 * 地上の線路（地下鉄でない路線）の線分と、すべての駅（地下鉄の駅も。乗り換えに使う）を、格子に分ける。
 * 線分は、かかるすべての格子に入れる（長い線分もあるため）
 */
export function buildRailIndex(data: RailData): RailIndex {
  const first = data.stations[0] ?? { latitude: 0, longitude: 0 }
  const origin = { latitude: first.latitude, longitude: first.longitude }
  const local = ([lon, lat]: [number, number]) => toLocal(origin, { latitude: lat, longitude: lon })
  const cells = new Map<string, [Pt, Pt][]>()
  for (const line of data.lines.filter((l) => !l.subway)) {
    for (const path of line.paths) {
      for (let i = 1; i < path.length; i++) {
        const a = local(path[i - 1])
        const b = local(path[i])
        for (let cx = Math.floor(Math.min(a.x, b.x) / CELL_M); cx <= Math.floor(Math.max(a.x, b.x) / CELL_M); cx++) {
          for (let cy = Math.floor(Math.min(a.y, b.y) / CELL_M); cy <= Math.floor(Math.max(a.y, b.y) / CELL_M); cy++) {
            const k = `${cx},${cy}`
            const list = cells.get(k) ?? []
            list.push([a, b])
            cells.set(k, list)
          }
        }
      }
    }
  }
  return {
    origin,
    cells,
    stations: data.stations.map((s) => toLocal(origin, s)),
    stationsAt: data.stations.map((s) => ({ latitude: s.latitude, longitude: s.longitude })),
  }
}

/** いちばん近い地上の線路までの距離（m）。まわりの格子（約 200m）になければ Infinity */
export function railDistanceM(index: RailIndex, p: LatLon): number {
  const q = toLocal(index.origin, p)
  let best = Infinity
  const cx = Math.floor(q.x / CELL_M)
  const cy = Math.floor(q.y / CELL_M)
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (const [a, b] of index.cells.get(`${cx + dx},${cy + dy}`) ?? []) best = Math.min(best, distanceToLine(q, [a, b]))
    }
  }
  return best
}

/** 駅（地上・地下鉄のどれか）の radiusM 以内か */
export function nearStation(index: RailIndex, p: LatLon, radiusM: number): boolean {
  const q = toLocal(index.origin, p)
  return index.stations.some((s) => Math.hypot(s.x - q.x, s.y - q.y) <= radiusM)
}

/**
 * 乗り換えの印を描く所（#198）：点の平均の位置から radiusM 以内で、いちばん近い駅。なければ点の平均の位置。
 * 点がなければ null。大きな駅の中では点が飛ぶので、1点ずつではなく平均を使う
 */
export function stationMark(index: RailIndex, points: readonly LatLon[], radiusM: number): LatLon | null {
  if (points.length === 0) return null
  // 平均（reduce で足し、数で割る。Ruby の sum / size）
  const center = {
    latitude: points.reduce((n, p) => n + p.latitude, 0) / points.length,
    longitude: points.reduce((n, p) => n + p.longitude, 0) / points.length,
  }
  const q = toLocal(index.origin, center)
  let best: LatLon = center
  let bestM = radiusM
  for (let i = 0; i < index.stations.length; i++) {
    const d = Math.hypot(index.stations[i].x - q.x, index.stations[i].y - q.y)
    if (d <= bestM) {
      bestM = d
      best = index.stationsAt[i]
    }
  }
  return best
}

// ── 推測 ─────────────────────────────────────────────

const inSpan = (t: number, s: WeakSpan) => t > s.startMs && t < s.endMs

/**
 * 地下鉄の区間の終わり：区間の中で、入る前の 60秒より exitRiseHPa 以上高かった最後の時刻。
 * 気圧がなければ、区間の終わり
 */
export function undergroundExitMs(span: WeakSpan, pressure: readonly PressureAt[], exitRiseHPa: number): number {
  const before = pressure.filter((p) => p.tMs >= span.startMs - 60_000 && p.tMs < span.startMs)
  if (before.length === 0) return span.endMs
  const base = before.reduce((m, p) => m + p.hPa, 0) / before.length
  const high = pressure.filter((p) => p.tMs >= span.startMs && p.tMs <= span.endMs && p.hPa - base >= exitRiseHPa)
  return high.at(-1)?.tMs ?? span.endMs
}

/**
 * 点のまとまり（地下の区間で切った、1つの実線の切れ端）の中を、電車・徒歩・バス・自転車に分ける
 */
function classifyPiece(points: readonly TimedPoint[], rail: RailIndex, o: Required<ModeOptions>): ModePiece[] {
  if (points.length < 2) return []
  const n = points.length
  // 前後 speedWindowSec の点の間の距離 ÷ 時間（時速 km）。端では、あるだけの点で求める
  const kmh: number[] = []
  let lo = 0
  let hi = 0
  for (let i = 0; i < n; i++) {
    while (points[lo].tMs < points[i].tMs - o.speedWindowSec * 1000) lo++
    while (hi + 1 < n && points[hi + 1].tMs <= points[i].tMs + o.speedWindowSec * 1000) hi++
    const sec = (points[hi].tMs - points[lo].tMs) / 1000
    kmh.push(sec > 0 ? (distanceM(points[lo], points[hi]) / sec) * 3.6 : 0)
  }
  const near = points.map((p) => railDistanceM(rail, p) <= o.railNearM)
  // 各点は、次の点までの時間を受け持つ
  const mode: InferredMode[] = kmh.map((v) => (v < o.walkKmh ? 'walk' : 'bicycle'))

  // 2. 電車：線路の近くで動いていた点のまとまり（間に、線路の近くで止まる 3分まで）
  let i = 0
  while (i < n) {
    if (!(near[i] && kmh[i] >= o.movingKmh)) {
      i++
      continue
    }
    let last = i
    let j = i + 1
    while (j < n && near[j] && points[j].tMs - points[last].tMs <= o.stationStopSec * 1000) {
      if (kmh[j] >= o.movingKmh) last = j
      j++
    }
    let fastSec = 0
    for (let k = i; k < last; k++) if (kmh[k] >= o.trainKmh) fastSec += (points[k + 1].tMs - points[k].tMs) / 1000
    if (fastSec >= o.trainFastSec) for (let k = i; k <= last; k++) mode[k] = 'train'
    i = last + 1
  }

  // 点ごとの手段を、区間にまとめる（Ruby の chunk_while に近い）
  const pieces: ModePiece[] = []
  for (let k = 0; k + 1 < n; k++) {
    const prev = pieces.at(-1)
    if (prev && prev.mode === mode[k]) prev.endMs = points[k + 1].tMs
    else pieces.push({ startMs: points[k].tMs, endMs: points[k + 1].tMs, mode: mode[k] })
  }
  // 4. 動いていた区間：時速 30km を超えた点があればバス
  for (const p of pieces) {
    if (p.mode !== 'bicycle') continue
    const fast = points.some((q, k) => q.tMs >= p.startMs && q.tMs < p.endMs && kmh[k] >= o.busKmh)
    if (fast) p.mode = 'bus'
  }
  return pieces
}

/** となりどうしの同じ手段をつなぐ */
function joinSame(pieces: readonly ModePiece[]): ModePiece[] {
  const out: ModePiece[] = []
  for (const p of pieces) {
    const prev = out.at(-1)
    if (prev && prev.mode === p.mode) prev.endMs = p.endMs
    else out.push({ ...p })
  }
  return out
}

/**
 * 6. 短い区間を、となりにまとめる。両どなりが同じ手段ならその手段、違えば長いほう（いちばん短いものから順に）
 */
function absorbShort(pieces: readonly ModePiece[], minMs: number): ModePiece[] {
  let out = joinSame(pieces)
  for (;;) {
    if (out.length <= 1) return out
    let idx = -1
    for (let k = 0; k < out.length; k++) {
      const len = out[k].endMs - out[k].startMs
      if (len < minMs && (idx < 0 || len < out[idx].endMs - out[idx].startMs)) idx = k
    }
    if (idx < 0) return out
    const prev = out[idx - 1]
    const next = out[idx + 1]
    const longer = !prev ? next : !next ? prev : prev.endMs - prev.startMs >= next.endMs - next.startMs ? prev : next
    const to = prev && next && prev.mode === next.mode ? prev : longer
    out = joinSame(out.map((p, k) => (k === idx ? { ...p, mode: to.mode } : p)))
  }
}

const isRail = (m: InferredMode | undefined) => m === 'train' || m === 'subway'

/**
 * 移動を区間に分け、手段を推測する。
 * fixes は時刻の順。spans は地下・電波の弱い区間（地下鉄の推測を足したもの）
 */
export function inferModes(
  fixes: readonly TimedPoint[],
  spans: readonly WeakSpan[],
  pressure: readonly PressureAt[],
  rail: RailIndex,
  options: ModeOptions = {},
): ModePiece[] {
  const o = { ...MODE_DEFAULTS, ...options }
  if (fixes.length < 2) return []
  const pieces: ModePiece[] = []
  let solid: TimedPoint[] = []
  const flush = () => {
    pieces.push(...classifyPiece(solid, rail, o))
    solid = []
  }
  // 地下の区間の中の点は使わない（飛ぶため）。区間の前後の点で、実線の切れ端を切る
  for (const f of fixes) {
    if (spans.some((s) => inSpan(f.tMs, s))) continue
    const span = spans.find((s) => solid.length > 0 && solid[solid.length - 1].tMs <= s.startMs && f.tMs >= s.endMs)
    if (span) {
      // 区間の前の点までで、実線の切れ端を切る
      flush()
      // 1. 地下の区間の手段
      if (span.subway) {
        const exit = Math.max(span.startMs, Math.min(span.endMs, undergroundExitMs(span, pressure, o.exitRiseHPa)))
        pieces.push({ startMs: span.startMs, endMs: exit, mode: 'subway' })
        if (exit < span.endMs) pieces.push({ startMs: exit, endMs: span.endMs, mode: 'walk' })
      } else {
        pieces.push({ startMs: span.startMs, endMs: span.endMs, mode: 'unknown' })
      }
    }
    solid.push(f)
  }
  flush()
  // 区間のすき間（点 1つだけの切れ端など）をなくす：次の区間の始まりまで延ばす
  pieces.sort((a, b) => a.startMs - b.startMs)
  for (let k = 0; k + 1 < pieces.length; k++) pieces[k].endMs = pieces[k + 1].startMs
  const merged = absorbShort(pieces, o.minSegmentSec * 1000)

  // 5. 乗り換え：鉄道と鉄道の間の徒歩・不明で、点の多くが駅の近く
  const out = merged.map((p, k) => {
    if (p.mode !== 'walk' && p.mode !== 'unknown') return p
    if (!isRail(merged[k - 1]?.mode) || !isRail(merged[k + 1]?.mode)) return p
    const inside = fixes.filter((f) => f.tMs >= p.startMs && f.tMs <= p.endMs && !spans.some((s) => inSpan(f.tMs, s)))
    // 電車と電車の間で、ほとんど動いていない：駅での長い停車（2.）
    const stayed = inside.length > 0 && inside.every((f) => distanceM(f, inside[0]) <= o.stopStayM)
    if (stayed && merged[k - 1].mode === 'train' && merged[k + 1].mode === 'train') return { ...p, mode: 'train' as const }
    const share = inside.length === 0 ? 1 : inside.filter((f) => nearStation(rail, f, o.transferRadiusM)).length / inside.length
    return share >= o.transferShare ? { ...p, mode: 'transfer' as const } : p
  })
  return joinSame(out)
}
