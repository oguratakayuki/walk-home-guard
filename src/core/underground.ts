/**
 * 地下や屋内で、位置が当てにならない区間を見つける（#186）。見つけた区間の点は、地図の線に使わない。
 *
 * 2026-12-30 の地下鉄では、点がこう届いた（位置だけ。気圧と衛星は #185 より前で、取っていない）：
 * ```
 * 30〜50秒、同じ所で止まる → 40〜78秒、届かない → 約 1km 横に飛ぶ（時速 293km・668km）→ また止まる …
 * ```
 * 飛んだ点の精度も 20〜46m と出ていて、精度で捨てる決まり（50m より粗い点）では外せなかった。
 *
 * 手がかり（どれか 1つで、怪しい時間とする）：
 *
 * | 手がかり | 決まり | 地上の動きと分けられる理由 |
 * |---|---|---|
 * | 途切れ | 次の点まで GAP_SEC（30秒）以上 | 地上では 1〜10秒ごとに届く |
 * | ありえない速さ | 前の点から MAX_SPEED_KMH（時速 150km）より速い | 地上の快速電車でも時速 130km まで |
 * | 衛星 | 位置に使った衛星が MIN_USED（4）未満の間が、GNSS_WEAK_SEC（20秒）以上続く | 位置を決めるには 4つ要る |
 *
 * 距離だけでは決めない。地上の快速電車は、10秒で 300m 以上進むため。
 *
 * 怪しい時間どうしが MERGE_SEC（120秒）以内なら、1つの区間にまとめる（地下では、止まる・途切れる・飛ぶが交互に来る）。
 * 区間の始まりと終わりは、その前後で最後・最初に届いた点の時刻。
 *
 * 地下か（ただ電波が弱いだけか）は、気圧で決める：
 * - 区間の中の気圧が、入る前の 60秒より PRESSURE_RISE_HPA（0.8 hPa）以上高い：地下（約 7m 以上低い所にいる）
 * - 気圧がない記録（#185 より前・センサーのない端末）：ありえない速さで飛び、UNDERGROUND_MIN_SEC（120秒）以上続いたら地下
 * - どちらでもない：電波の弱い所（屋内など）。線には使わないが、地下とは出さない
 *
 * 気圧の上がり方は、駅の深さで変わる。値は、実地の記録（地下に入る・出るのラベル、#185）で直す。
 *
 * 地下鉄に乗ったと推測した区間（#187、subwayGuess.ts）は、点線のかわりに、線路に沿った線でつなぐ。
 */
import { distanceM, type LatLon } from './geo.ts'
import type { SubwayGuess } from './subwayGuess.ts'

/** 時刻（Date.now() のミリ秒）つきの点。RouteFix と同じ形（commuteRoute.ts は、この部品を使う側） */
export interface TimedPoint extends LatLon {
  tMs: number
}

export interface UndergroundOptions {
  gapSec?: number
  maxSpeedKmh?: number
  minUsed?: number
  gnssWeakSec?: number
  mergeSec?: number
  pressureRiseHPa?: number
  pressureBaselineSec?: number
  undergroundMinSec?: number
}

export const UNDERGROUND_DEFAULTS: Readonly<Required<UndergroundOptions>> = {
  gapSec: 30,
  maxSpeedKmh: 150,
  minUsed: 4,
  gnssWeakSec: 20,
  mergeSec: 120,
  pressureRiseHPa: 0.8,
  pressureBaselineSec: 60,
  undergroundMinSec: 120,
}

/** 位置が当てにならない区間 */
export interface WeakSpan {
  startMs: number
  endMs: number
  /** 地下と判定したか（false は、電波の弱い所） */
  underground: boolean
  /** どの手がかりがあったか（あとで実地の記録と見比べるため） */
  reasons: {
    gap: boolean
    jump: boolean
    gnss: boolean
    /** 入る前の 60秒と比べて、区間の中の気圧がどれだけ高いか（hPa）。気圧がなければ null */
    pressureRiseHPa: number | null
  }
  /** 地下鉄に乗ったという推測（#187）。線路のデータを読んだあとに足す。なければ、点線でつなぐ */
  subway?: SubwayGuess
}

/** 怪しい時間（まとめる前） */
interface Suspect {
  startMs: number
  endMs: number
  gap: boolean
  jump: boolean
  gnss: boolean
}

/** 衛星の 1回分（RouteGnss の、ここで使う項目だけ） */
export interface GnssUsed {
  tMs: number
  used: number
}

/** 気圧の 1回分 */
export interface PressureAt {
  tMs: number
  hPa: number
}

function median(xs: readonly number[]): number | null {
  if (xs.length === 0) return null
  const s = [...xs].sort((a, b) => a - b)
  const mid = Math.floor(s.length / 2)
  return s.length % 2 === 1 ? s[mid] : (s[mid - 1] + s[mid]) / 2
}

/** 2つの点の間の速さ（時速 km）。同じ時刻なら Infinity（動いていれば）か 0 */
function speedKmh(a: TimedPoint, b: TimedPoint): number {
  const d = distanceM(a, b)
  const sec = (b.tMs - a.tMs) / 1000
  if (sec <= 0) return d > 0 ? Infinity : 0
  return (d / sec) * 3.6
}

/** 点の並びから、途切れとありえない速さの時間を拾う */
function suspectsFromPoints(points: readonly TimedPoint[], o: Required<UndergroundOptions>): Suspect[] {
  const out: Suspect[] = []
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]
    const b = points[i]
    const gap = b.tMs - a.tMs >= o.gapSec * 1000
    const jump = speedKmh(a, b) > o.maxSpeedKmh
    if (gap || jump) out.push({ startMs: a.tMs, endMs: b.tMs, gap, jump, gnss: false })
  }
  return out
}

/** 衛星が足りない間が gnssWeakSec 以上続いた時間を拾う */
function suspectsFromGnss(gnss: readonly GnssUsed[], o: Required<UndergroundOptions>): Suspect[] {
  const out: Suspect[] = []
  let start: number | null = null
  let last = 0
  const close = () => {
    if (start !== null && last - start >= o.gnssWeakSec * 1000) out.push({ startMs: start, endMs: last, gap: false, jump: false, gnss: true })
    start = null
  }
  for (const g of gnss) {
    if (g.used < o.minUsed) {
      start ??= g.tMs // まだ始まっていなければ、ここから（Ruby の start ||= g.t_ms）
      last = g.tMs
    } else {
      close()
    }
  }
  close()
  return out
}

/** 区間の始まり・終わりを、その前後で最後・最初に届いた点の時刻にそろえる（点がなければそのまま） */
function snapToPoints(span: { startMs: number; endMs: number }, points: readonly TimedPoint[]): { startMs: number; endMs: number } {
  // findLast は Ruby の reverse.find（後ろから探して、最初に当たったもの）
  const before = points.findLast((p) => p.tMs <= span.startMs)
  const after = points.find((p) => p.tMs >= span.endMs)
  return { startMs: before?.tMs ?? span.startMs, endMs: after?.tMs ?? span.endMs }
}

/** 区間の中の気圧が、入る前より何 hPa 高いか。どちらかの気圧がなければ null */
function pressureRise(span: { startMs: number; endMs: number }, pressure: readonly PressureAt[], o: Required<UndergroundOptions>): number | null {
  const before = median(pressure.filter((p) => p.tMs >= span.startMs - o.pressureBaselineSec * 1000 && p.tMs <= span.startMs).map((p) => p.hPa))
  const inside = median(pressure.filter((p) => p.tMs > span.startMs && p.tMs < span.endMs).map((p) => p.hPa))
  return before === null || inside === null ? null : inside - before
}

/**
 * 位置が当てにならない区間を、時刻の順に返す。
 * @param points 届いた点（時刻の順）。生の点（rawFixes）があれば、間引いた点より細かく分かる
 * @param gnss 衛星の受かり方（なければ、点と気圧だけで決める）
 * @param pressure 気圧（なければ、地下かどうかは「飛んだか・長さ」で決める）
 */
export function findWeakSpans(
  points: readonly TimedPoint[],
  gnss: readonly GnssUsed[] = [],
  pressure: readonly PressureAt[] = [],
  options: UndergroundOptions = {},
): WeakSpan[] {
  const o = { ...UNDERGROUND_DEFAULTS, ...options }
  const suspects = [...suspectsFromPoints(points, o), ...suspectsFromGnss(gnss, o)].sort((a, b) => a.startMs - b.startMs)

  // 近い怪しい時間を 1つにまとめる（Ruby の slice_when { |a, b| b.start - a.end > merge } に近い）
  const merged: Suspect[] = []
  for (const s of suspects) {
    const last = merged.at(-1)
    if (last && s.startMs - last.endMs <= o.mergeSec * 1000) {
      last.endMs = Math.max(last.endMs, s.endMs)
      last.gap ||= s.gap
      last.jump ||= s.jump
      last.gnss ||= s.gnss
    } else {
      merged.push({ ...s })
    }
  }

  return merged.map((s) => {
    const { startMs, endMs } = snapToPoints(s, points)
    const rise = pressureRise({ startMs, endMs }, pressure, o)
    const longJump = s.jump && endMs - startMs >= o.undergroundMinSec * 1000
    const underground = rise !== null ? rise >= o.pressureRiseHPa : longJump
    return { startMs, endMs, underground, reasons: { gap: s.gap, jump: s.jump, gnss: s.gnss, pressureRiseHPa: rise } }
  })
}

/** 地図に描く形：実線の切れ端と、区間を飛ばしてつなぐ点線 */
export interface PathDrawing {
  solid: LatLon[][]
  dashed: [LatLon, LatLon][]
  /** 地下鉄と推測した区間の、線路に沿った線（#187）。前の点 → 線路 → 後の点 */
  rail?: LatLon[][]
  /** 乗り換えた駅の印（#198）。乗り換えの区間の点は線に使わず、ここに印を 1つ描く */
  marks?: LatLon[]
}

/** 実線の切れ端どうしのつなぎ方。i 番目は、切れ端 i と i + 1 の間（確かめたあとに線を作り直すため） */
export type PathJoin = { kind: 'dashed' } | { kind: 'rail'; path: LatLon[] }

/** 線に使わない時間（地下・電波の弱い区間と、乗り換えの区間。#198）。subway があれば、線路に沿ってつなぐ */
export type SkipSpan = Pick<WeakSpan, 'startMs' | 'endMs' | 'subway'>

/** 区間の中（始まりと終わりの点は含めない）にあるか */
function insideSpan(t: number, spans: readonly SkipSpan[]): SkipSpan | undefined {
  return spans.find((s) => t > s.startMs && t < s.endMs)
}

/**
 * 点を、区間の外の実線と、区間をまたぐ点線に分ける。
 * 区間の外でも、前に残した点からありえない速さの点は捨てる（1点だけ飛んだ、など）。
 */
export function splitPath(points: readonly TimedPoint[], spans: readonly SkipSpan[], options: UndergroundOptions = {}): PathDrawing {
  return toDrawing(splitPieces(points, spans, options))
}

/** 実線の切れ端と、そのつなぎ方（joins[i] は、切れ端 i と i + 1 の間） */
export function splitPieces(
  points: readonly TimedPoint[],
  spans: readonly SkipSpan[],
  options: UndergroundOptions = {},
): { solid: LatLon[][]; joins: PathJoin[] } {
  const o = { ...UNDERGROUND_DEFAULTS, ...options }
  const solid: LatLon[][] = [[]]
  const joins: PathJoin[] = []
  let kept: TimedPoint | null = null
  for (const p of points) {
    if (insideSpan(p.tMs, spans)) continue
    // 前に残した点からこの点までの間に、まるごと入っている区間（区間の中に点がなく、途切れただけの場合も含む）
    const crossed = kept === null ? [] : spans.filter((s) => kept!.tMs <= s.startMs && p.tMs >= s.endMs)
    if (kept && crossed.length === 0 && speedKmh(kept, p) > o.maxSpeedKmh) continue
    const at: LatLon = { latitude: p.latitude, longitude: p.longitude }
    if (kept && crossed.length > 0) {
      const subway = crossed.find((s) => s.subway)?.subway
      joins.push(subway ? { kind: 'rail', path: subway.path } : { kind: 'dashed' })
      solid.push([])
    }
    solid[solid.length - 1].push(at)
    kept = p
  }
  return { solid, joins }
}

/** 切れ端とつなぎ方から、描く形を作る。つなぎは、前の切れ端の最後の点から、次の切れ端の最初の点まで */
export function toDrawing({ solid, joins }: { solid: LatLon[][]; joins: readonly PathJoin[] }): PathDrawing {
  const dashed: [LatLon, LatLon][] = []
  const rail: LatLon[][] = []
  joins.forEach((join, i) => {
    const a = solid[i].at(-1)
    const b = solid[i + 1]?.[0]
    if (!a || !b) return
    if (join.kind === 'rail') rail.push([a, ...join.path, b])
    else dashed.push([a, b])
  })
  return { solid: solid.filter((piece) => piece.length > 0), dashed, rail }
}

/** 描いた形の長さ（m）。実線は点を順に、点線はまっすぐに測る */
export function drawingDistanceM(drawing: PathDrawing): number {
  let total = 0
  for (const piece of drawing.solid) for (let i = 1; i < piece.length; i++) total += distanceM(piece[i - 1], piece[i])
  for (const [a, b] of drawing.dashed) total += distanceM(a, b)
  for (const piece of drawing.rail ?? []) for (let i = 1; i < piece.length; i++) total += distanceM(piece[i - 1], piece[i])
  return total
}
