/**
 * 通勤ルートの登録（#175、ADR-011）。本人が「行き・帰り」を登録した移動と、家・勤め先の場所の形と、計算。
 *
 * 流れ（ADR-011 の 1・2）：
 * ```
 * 始める ─▶ recording（点を間引いて足す）─▶ 終える ─▶ unconfirmed（生の点と、区間が 1つ）
 *                 │                                           │ タイムラインで確かめる（#177）
 *                 └─ やめる：何も残さない                      ▼
 *                                                  confirmed（10m で間引いた線と区間だけ。生の点は消す）
 * ```
 *
 * ここは計算だけ（保存は sensors/routeStore.ts、位置の受け取りは sensors/RouteRecorder.ts）。
 * 区間に分けて移動手段を推測するのは #176。それまでは、登録 1回を 1つの区間（移動手段は「分からない」）にする。
 */
import { distanceM, type LatLon } from './geo.ts'
import { simplify, toLocal } from './routeDeviation.ts'
import type { RailNetwork } from './railNetwork.ts'
import { guessSubway } from './subwayGuess.ts'
import { inferModes, MODE_DEFAULTS, type RailIndex, stationMark } from './tripModes.ts'
import { drawingDistanceM, findWeakSpans, type PathDrawing, type PathJoin, type SkipSpan, splitPath, splitPieces, toDrawing, type WeakSpan } from './underground.ts'

export type Direction = 'outbound' | 'return'

/** 移動手段。#176 で推測し、本人が直せる（#177） */
/** transfer：鉄道と鉄道の間に、駅で乗り換えた時間（#176） */
export type TransportMode = 'walk' | 'bicycle' | 'bus' | 'train' | 'subway' | 'transfer' | 'unknown'

/** 登録の間に残す 1点 */
export interface RouteFix extends LatLon {
  /** 時刻（Date.now() の値。ミリ秒） */
  tMs: number
  accuracyM: number
}

/**
 * 間引かずに残す生の点（#185）。地下で位置が飛ぶ様子を、あとから確かめる（#186）。確かめたら消す
 */
export interface RawRouteFix extends RouteFix {
  /** GPS がはかった速さ（m/s）。分からなければ省く */
  speedMps?: number
  altitudeM?: number
  headingDeg?: number
}

/** 気圧の 1回分（#185）。時刻は Date.now() の値 */
export interface RoutePressure {
  tMs: number
  hPa: number
}

/** 衛星の受かり方の 1回分（#185）。項目は core/signals.ts の GnssSample と同じ（t の代わりに tMs） */
export interface RouteGnss {
  tMs: number
  visible: number
  used: number
  meanCn0Used?: number
  maxCn0: number
}

/** 家・勤め先など、本人が名前を付けた場所（ADR-011 の 2・5） */
export interface Place extends LatLon {
  id: string
  name: string
  /** この半径（m）の中を、その場所とみなす */
  radiusM: number
}

export interface RouteSegment {
  startMs: number
  endMs: number
  mode: TransportMode
  /** inferred：推測した ／ user：本人が直した（推測し直しても上書きしない、#176） */
  modeBy: 'inferred' | 'user'
  distanceM: number
  /** 乗り換えの区間で、地図に印を描く所（駅か、点の平均。#198）。点を消したあとも描けるよう、区間に持たせる */
  markAt?: LatLon
}

export type TripState = 'recording' | 'unconfirmed' | 'confirmed'

export interface RegisteredTrip {
  id: string
  direction: Direction
  startedAtMs: number
  /** 終えた時刻。登録中は null */
  endedAtMs: number | null
  state: TripState
  /** 登録の間の生の点（10秒か 20m ごとに間引いたもの）。確かめたら空にする */
  fixes: RouteFix[]
  /** 間引かない生の点・気圧・衛星（#185）。#185 より前の登録にはない。確かめたら消す（ADR-011 の 2） */
  rawFixes?: RawRouteFix[]
  pressure?: RoutePressure[]
  gnss?: RouteGnss[]
  /** 確かめたあとに残す、10m で間引いた線 */
  line: LatLon[]
  /** line[i] から line[i + 1] を点線で描く i（地下・電波の弱い区間をまたぐ所、#186）。#186 より前の線にはない */
  dashedAfter?: number[]
  /** dashedAfter のうち、点線のかわりに線路に沿った線で描く所（地下鉄と推測した区間、#187） */
  railAfter?: { after: number; path: LatLon[] }[]
  /** 位置が当てにならない区間（#186）。登録を終えたときに求める。時刻だけなので、確かめたあとも残す */
  weakSpans?: WeakSpan[]
  segments: RouteSegment[]
  /** user：本人が区間を分けた・つなげた（#188）。分け方を推測し直さない（手段は modeBy で区間ごとに持つ） */
  segmentsBy?: 'user'
}

/** 点を間引く間隔（ADR-003）：10秒か 20m ごとに 1点 */
export const THIN_SEC = 10
export const THIN_M = 20
/** これより精度の悪い点は捨てる（ADR-003） */
export const MAX_ACCURACY_M = 50
/** 押し忘れ：始めてこの時間がたったら止める（ADR-011 の 1） */
export const AUTO_STOP_MS = 3 * 60 * 60 * 1000
/** 押し忘れ：登録した場所に着いて、この時間動かなければ「終えますか」と知らせる */
export const ARRIVAL_MS = 10 * 60 * 1000
/** 確かめたあとの線を間引く幅（m）。#111 の simplify と同じ */
export const LINE_TOLERANCE_M = 10
/** 家・勤め先の半径の既定値（m） */
export const DEFAULT_PLACE_RADIUS_M = 100

export function newTrip(direction: Direction, startedAtMs: number): RegisteredTrip {
  return { id: `trip-${startedAtMs}`, direction, startedAtMs, endedAtMs: null, state: 'recording', fixes: [], line: [], segments: [] }
}

/**
 * この点を残すか。精度が悪ければ捨てる。前に残した点から 10秒たったか、20m 動いたら残す。
 * 1秒ごとに届く位置を、そのまま全部は残さない（1日 2時間動いても約 700点、ADR-003）
 */
export function shouldKeep(last: RouteFix | undefined, fix: RouteFix): boolean {
  if (!(fix.accuracyM <= MAX_ACCURACY_M)) return false // NaN も捨てる
  if (!last) return true
  return fix.tMs - last.tMs >= THIN_SEC * 1000 || distanceM(last, fix) >= THIN_M
}

/** 押し忘れで、止めるか */
export function shouldAutoStop(trip: RegisteredTrip, nowMs: number): boolean {
  return trip.state === 'recording' && nowMs - trip.startedAtMs >= AUTO_STOP_MS
}

function inside(place: Place, p: LatLon): boolean {
  return distanceM(place, p) <= place.radiusM
}

/**
 * 登録した場所に着いて 10分動いていなければ、その場所を返す（「登録を終えますか」と知らせる）。
 *
 * 後ろから見て、同じ場所の中にいる点が続く間をさかのぼる。その最初の点から 10分たっていれば、着いたとみなす。
 * 出発した場所（家から行きを始めた、など）で知らせないよう、一度その場所の外に出たことを条件にする
 */
export function arrivedAt(trip: RegisteredTrip, places: readonly Place[], nowMs: number): Place | null {
  const { fixes } = trip
  const last = fixes.at(-1)
  if (trip.state !== 'recording' || !last) return null
  for (const place of places) {
    if (!inside(place, last)) continue
    // findLastIndex は Ruby の rindex { ... }：外にいた最後の点
    const lastOutside = fixes.findLastIndex((f) => !inside(place, f))
    if (lastOutside < 0) continue // 一度も外に出ていない（出発した場所）
    const arrivedMs = fixes[lastOutside + 1].tMs
    if (nowMs - arrivedMs >= ARRIVAL_MS) return place
  }
  return null
}

/**
 * 終わりに止まっていた分を切る。最後の点から 20m より離れていた最後の点の、次の点（着いた点）までを残す。
 * 家に着いてから「終える」を押すまでの間を、移動の時間に入れないため（ADR-011 の 1）
 */
export function trimStationaryTail(fixes: readonly RouteFix[]): RouteFix[] {
  const last = fixes.at(-1)
  if (!last) return []
  const lastAway = fixes.findLastIndex((f) => distanceM(f, last) > THIN_M)
  return fixes.slice(0, lastAway + 2) // lastAway が -1（ずっと動いていない）なら、最初の 1点だけ
}

/** 点を順に結んだ長さ（m） */
export function pathDistanceM(points: readonly LatLon[]): number {
  let total = 0
  for (let i = 1; i < points.length; i++) total += distanceM(points[i - 1], points[i])
  return total
}

/**
 * 「登録を終える」：終わりの止まっていた分を切り、登録 1回を 1つの区間にする（#176 までの仮の区間）。
 * 点が 2つ未満（ほとんど動いていない）なら null（残すものがない）
 */
export function finishTrip(trip: RegisteredTrip): RegisteredTrip | null {
  const fixes = trimStationaryTail(trip.fixes)
  if (fixes.length < 2) return null
  const startMs = fixes[0].tMs
  const endMs = fixes[fixes.length - 1].tMs
  const weakSpans = tripWeakSpans({ ...trip, fixes })
  // 長さは、地下・電波の弱い区間をまっすぐに測る（飛んだ点を足すと、2026-12-30 の行きは 8.1km が 4.1km になる）
  const distance = drawingDistanceM(splitPath(fixes, weakSpans))
  return {
    ...trip,
    state: 'unconfirmed',
    endedAtMs: endMs,
    fixes,
    weakSpans,
    segments: [{ startMs, endMs, mode: 'unknown', modeBy: 'inferred', distanceM: distance }],
  }
}

/**
 * 位置が当てにならない区間（#186）。生の点（#185）があれば、それで求める（1秒ごとなので、途切れが細かく分かる）。
 * 区間は、間引いた点の時刻にそろえる（地図に描くのは、間引いた点のため）
 */
export function tripWeakSpans(trip: RegisteredTrip): WeakSpan[] {
  const points = trip.rawFixes && trip.rawFixes.length >= 2 ? trip.rawFixes : trip.fixes
  const spans = findWeakSpans(points, trip.gnss ?? [], trip.pressure ?? [])
  return spans.map((s) => ({ ...s, ...snapSpan(s, trip.fixes) }))
}

/** 区間の始まり・終わりを、間引いた点の時刻にそろえる（前で最後・後で最初の点） */
function snapSpan(span: WeakSpan, fixes: readonly RouteFix[]): { startMs: number; endMs: number } {
  const before = fixes.findLast((f) => f.tMs <= span.startMs)
  const after = fixes.find((f) => f.tMs >= span.endMs)
  return { startMs: before?.tMs ?? span.startMs, endMs: after?.tMs ?? span.endMs }
}

/** 緯度経度の線を、10m で間引く。平面に直して simplify（#111）にかけ、残った点の元の緯度経度を返す */
export function simplifyLatLon(points: readonly LatLon[], tolM = LINE_TOLERANCE_M): LatLon[] {
  if (points.length <= 2) return points.map(({ latitude, longitude }) => ({ latitude, longitude }))
  const origin = points[0]
  // 何番目の点かを持たせて間引く（simplify は、渡した点のオブジェクトをそのまま返す）
  const local = points.map((p, i) => ({ ...toLocal(origin, p), i }))
  return simplify(local, tolM).map((p) => {
    const { latitude, longitude } = points[(p as (typeof local)[number]).i]
    return { latitude, longitude }
  })
}

/**
 * タイムラインで確かめた（#177）：生の点を消し、10m で間引いた線と区間だけを残す（ADR-011 の 2）。
 * 時刻の付いた点を残さないので、どの時刻にどこにいたかは、区間の始まりと終わりまでしか分からない
 */
export function confirmTrip(trip: RegisteredTrip): RegisteredTrip {
  if (trip.state !== 'unconfirmed') return trip
  // { ...trip, a: x } は、trip を写して a だけ変える（Ruby の trip.merge(a: x)）。rawFixes などは undefined にして消す。
  // 地下・電波の弱い区間の点は線に使わない（#186）
  // 実線の切れ端ごとに間引き、つなぐ。切れ端の境目（点線の所）は、間引きで消えないよう切れ端の端に置く
  // 地下鉄と推測した所（#187）は、線路に沿った線も残す（確かめる前に withSubwayGuesses で足しておく）
  // 乗り換えの区間の点も、線に使わない（#198。印は区間の markAt に残る）
  const { solid, joins } = splitPieces(trip.fixes, drawSpans(trip))
  const line: LatLon[] = []
  const dashedAfter: number[] = []
  const railAfter: { after: number; path: LatLon[] }[] = []
  solid.forEach((piece, i) => {
    if (i > 0) {
      dashedAfter.push(line.length - 1)
      const join = joins[i - 1]
      if (join.kind === 'rail') railAfter.push({ after: line.length - 1, path: join.path })
    }
    line.push(...simplifyLatLon(piece))
  })
  return {
    ...trip,
    state: 'confirmed',
    line,
    dashedAfter,
    railAfter,
    weakSpans: trip.weakSpans ?? tripWeakSpans(trip),
    fixes: [],
    rawFixes: undefined,
    pressure: undefined,
    gnss: undefined,
  }
}

/** 家・勤め先を、今の位置に置く（同じ id があれば置き換える） */
export function placeAt(id: string, name: string, at: LatLon, radiusM = DEFAULT_PLACE_RADIUS_M): Place {
  return { id, name, latitude: at.latitude, longitude: at.longitude, radiusM }
}

// ── タイムラインと地図（#177） ─────────────────────────────────

/** 地図に描く線：確かめる前は生の点、確かめたあとは間引いた線 */
export function tripPath(trip: RegisteredTrip): LatLon[] {
  return trip.state === 'confirmed' ? trip.line : trip.fixes
}

/**
 * 地図に描く形（#186）：地下・電波の弱い区間の点を使わず、その前後を点線でつなぐ。
 * 確かめる前は点から求める（#186 より前に登録した移動も、開けば直って見える）。確かめたあとは、残した線と点線の印から作る
 */
export function tripDrawing(trip: RegisteredTrip): PathDrawing {
  const marks = transferMarks(trip.segments)
  if (trip.state !== 'confirmed') return { ...splitPath(trip.fixes, drawSpans(trip)), marks }
  const dashedAfter = new Set(trip.dashedAfter ?? [])
  // after → 線路の形（Ruby の to_h { |r| [r.after, r.path] }）
  const railAfter = new Map((trip.railAfter ?? []).map((r) => [r.after, r.path]))
  const solid: LatLon[][] = [[]]
  const joins: PathJoin[] = []
  trip.line.forEach((p, i) => {
    solid[solid.length - 1].push(p)
    if (dashedAfter.has(i) && trip.line[i + 1]) {
      const path = railAfter.get(i)
      joins.push(path ? { kind: 'rail', path } : { kind: 'dashed' })
      solid.push([])
    }
  })
  return { ...toDrawing({ solid, joins }), marks }
}

/** 乗り換えの区間の時間（#198）。この間の点は線に使わず、前後を点線でつなぐ（大きな駅の中で、線がからまるため） */
export function transferSpans(segments: readonly RouteSegment[]): SkipSpan[] {
  return segments.filter((s) => s.mode === 'transfer').map((s) => ({ startMs: s.startMs, endMs: s.endMs }))
}

/** 線に使わない時間：地下・電波の弱い区間と、乗り換えの区間 */
function drawSpans(trip: RegisteredTrip): SkipSpan[] {
  return [...(trip.weakSpans ?? tripWeakSpans(trip)), ...transferSpans(trip.segments)]
}

/** 乗り換えの印（区間に持たせた所） */
function transferMarks(segments: readonly RouteSegment[]): LatLon[] {
  return segments.flatMap((s) => (s.mode === 'transfer' && s.markAt ? [s.markAt] : []))
}

/**
 * 地下と判定した区間に、地下鉄の推測を足す（#187）。線路のデータを読んだあと、画面で呼ぶ。
 * 区間が 1つだけの移動（#176 より前）は、その長さも、線路に沿った線で測り直す。
 * 確かめたあとの移動は、確かめたときの推測を残しているので、そのまま返す
 */
export function withSubwayGuesses(trip: RegisteredTrip, net: RailNetwork): RegisteredTrip {
  if (trip.state === 'confirmed') return trip
  const spans = (trip.weakSpans ?? tripWeakSpans(trip)).map((span) => {
    if (!span.underground) return span
    // 区間の前で最後・後で最初の地上の点（区間の始まりと終わりは、間引いた点の時刻にそろえてある）
    const before = trip.fixes.findLast((f) => f.tMs <= span.startMs)
    const after = trip.fixes.find((f) => f.tMs >= span.endMs)
    const subway = before && after ? guessSubway(before, after, net) : null
    // subway がなければ、前の推測を消す（...span から subway を外す。Ruby の span.except(:subway)）
    const { subway: _old, ...rest } = span
    return subway ? { ...rest, subway } : rest
  })
  const next = { ...trip, weakSpans: spans }
  if (trip.segments.length !== 1) return next
  const distanceM = drawingDistanceM(splitPath(trip.fixes, spans))
  return { ...next, segments: [{ ...trip.segments[0], distanceM }] }
}

/**
 * 区間を、地下・電波の弱い区間の始まりと終わりで分ける（#196、PM 2027-01-02）。
 * 分けた区間ごとに、移動手段を選べるようにするため。
 * ```
 * 分ける前： [──────────── 17:44〜18:46 ────────────]
 * 分けたあと：[17:44〜17:45][┆ 17:45〜18:11 ┆][18:11〜18:46]
 * ```
 * - 分けるのは、区間が 1つだけ（#176 より前の仮の区間）で、確かめる前の移動だけ。
 *   確かめたあとは時刻の付いた点がなく、区間ごとの長さを測れないため
 * - 手段の初めの値：元の区間を本人が直していれば、その手段をどの区間にも引き継ぐ。
 *   推測のままなら、地下鉄と推測した区間（#187）を「地下鉄」にし、ほかは元のまま
 * - 長さ：地上の区間は点を順に結んだ長さ。地下の区間は、前後の点をまっすぐ（点線）か、線路に沿って（青い線）結んだ長さ。
 *   足すと、地図の線の長さ（drawingDistanceM）と同じになる
 */
export function splitAtSpans(trip: RegisteredTrip): RegisteredTrip {
  const spans = trip.weakSpans ?? []
  const [whole] = trip.segments
  if (trip.state === 'confirmed' || trip.segmentsBy === 'user' || trip.segments.length !== 1 || spans.length === 0) return trip
  // 区間の中にかかる所だけ（はみ出た分は、区間の端で切る）
  const inside = spans
    .filter((s) => s.endMs > whole.startMs && s.startMs < whole.endMs)
    .map((s) => ({ ...s, startMs: Math.max(s.startMs, whole.startMs), endMs: Math.min(s.endMs, whole.endMs) }))
  if (inside.length === 0) return trip
  const segments: RouteSegment[] = []
  // 区間の切れ目を前から順に置く。地上 → 地下 → 地上 → …
  let cursor = whole.startMs
  const push = (startMs: number, endMs: number, mode: TransportMode, distanceM: number) => {
    if (endMs <= startMs) return
    const keep = whole.modeBy === 'user'
    segments.push({ startMs, endMs, mode: keep ? whole.mode : mode, modeBy: whole.modeBy, distanceM })
  }
  const solidM = (startMs: number, endMs: number) => pathDistanceM(trip.fixes.filter((f) => f.tMs >= startMs && f.tMs <= endMs))
  for (const span of inside) {
    push(cursor, span.startMs, whole.mode, solidM(cursor, span.startMs))
    // 区間の始まりと終わりは、間引いた点の時刻にそろえてある（snapSpan）
    const before = trip.fixes.findLast((f) => f.tMs <= span.startMs)
    const after = trip.fixes.find((f) => f.tMs >= span.endMs)
    const joinM = before && after ? pathDistanceM(span.subway ? [before, ...span.subway.path, after] : [before, after]) : 0
    push(span.startMs, span.endMs, span.subway ? 'subway' : whole.mode, joinM)
    cursor = span.endMs
  }
  push(cursor, whole.endMs, whole.mode, solidM(cursor, whole.endMs))
  return { ...trip, segments }
}

/**
 * 区間に分け、手段を推測する（#176、決まりは tripModes.ts）。線路のデータを読んだあと、画面で呼ぶ（withSubwayGuesses のあと）。
 * - 推測するのは、区間が 1つ（終えたときの仮の区間）で、推測のままの、確かめる前の移動だけ
 * - 本人が直した移動は、splitAtSpans（地下の区間の前後で分け、直した手段を引き継ぐ）にまかせる
 * - 長さは区間ごと。足すと、地図の線の長さと同じ（地下鉄の線路の長さは、地下鉄の区間に入れる）
 */
export function inferSegments(trip: RegisteredTrip, rail: RailIndex): RegisteredTrip {
  const [whole] = trip.segments
  if (trip.state === 'confirmed' || trip.segmentsBy === 'user' || trip.segments.length !== 1 || whole.modeBy === 'user') return withTransferMarks(splitAtSpans(trip), rail)
  const spans = trip.weakSpans ?? tripWeakSpans(trip)
  const pieces = inferModes(trip.fixes, spans, trip.pressure ?? [], rail)
  if (pieces.length === 0) return splitAtSpans(trip)
  // 乗り換えの区間の点は線に使わないので、長さも線と同じく、前後をまっすぐ結んで測る（#198）
  const transfers = pieces.filter((p) => p.mode === 'transfer').map((p) => ({ startMs: p.startMs, endMs: p.endMs }))
  const legs = tripLegs(trip.fixes, [...spans, ...transfers], pieces)
  const segments = pieces.map((p): RouteSegment => {
    const segment: RouteSegment = {
      startMs: p.startMs,
      endMs: p.endMs,
      mode: p.mode,
      modeBy: 'inferred',
      distanceM: legs.reduce((m, leg) => m + leg.m * overlap(leg, p), 0),
    }
    return p.mode === 'transfer' ? withMark(segment, trip.fixes, rail) : segment
  })
  return { ...trip, weakSpans: spans, segments }
}

/** 乗り換えの区間に、印の位置を足す */
function withMark(segment: RouteSegment, fixes: readonly RouteFix[], rail: RailIndex): RouteSegment {
  const markAt = stationMark(rail, transferPoints(fixes, segment), MODE_DEFAULTS.transferRadiusM)
  return markAt ? { ...segment, markAt } : segment
}

/**
 * 印の位置がない乗り換えの区間に、印の位置を足す（確かめる前の移動だけ。点が残っているため）。
 * #198 より前に区間を保存した移動（手段を直した移動）と、本人が「乗り換え」に直した区間のため
 */
function withTransferMarks(trip: RegisteredTrip, rail: RailIndex): RegisteredTrip {
  if (trip.state === 'confirmed' || !trip.segments.some((s) => s.mode === 'transfer' && !s.markAt)) return trip
  const segments = trip.segments.map((s) => (s.mode === 'transfer' && !s.markAt ? withMark(s, trip.fixes, rail) : s))
  return { ...trip, segments }
}

/** 乗り換えの印を決める点：区間の中の点。なければ（地下から出てすぐ乗り換えたなど）、区間の前後の点 */
function transferPoints(fixes: readonly RouteFix[], p: { startMs: number; endMs: number }): LatLon[] {
  const inside = fixes.filter((f) => f.tMs >= p.startMs && f.tMs <= p.endMs)
  if (inside.length > 0) return inside
  const before = fixes.findLast((f) => f.tMs <= p.startMs)
  const after = fixes.find((f) => f.tMs >= p.endMs)
  // flatMap で、ないもの（undefined）を外す（Ruby の compact）
  return [before, after].flatMap((f) => (f ? [f] : []))
}

/** 地図の線の、1本ずつの線分（時刻の範囲と長さ）。地下の区間をまたぐ所は、点線か線路の長さ */
interface Leg {
  startMs: number
  endMs: number
  m: number
}

function tripLegs(fixes: readonly RouteFix[], spans: readonly SkipSpan[], pieces: readonly { startMs: number; endMs: number; mode: string }[]): Leg[] {
  const outside = fixes.filter((f) => !spans.some((s) => f.tMs > s.startMs && f.tMs < s.endMs))
  const legs: Leg[] = []
  for (let i = 1; i < outside.length; i++) {
    const a = outside[i - 1]
    const b = outside[i]
    // またいだ区間（地下と乗り換えが重なることもある）。地下鉄の推測があれば、それを使う
    const crossed = spans.filter((s) => a.tMs <= s.startMs && b.tMs >= s.endMs)
    const span = crossed.find((s) => s.subway) ?? crossed[0]
    if (span?.subway) {
      // 線路の長さは、地下鉄の区間だけに入れる（降りたあとの駅の中の時間に割り振らない）
      const subway = pieces.find((p) => p.mode === 'subway' && p.startMs <= span.startMs && p.endMs > span.startMs)
      legs.push({ startMs: a.tMs, endMs: subway?.endMs ?? b.tMs, m: pathDistanceM([a, ...span.subway.path, b]) })
    } else legs.push({ startMs: a.tMs, endMs: b.tMs, m: distanceM(a, b) })
  }
  return legs
}

/** 線分の時間のうち、区間に入る割合（0〜1）。時間が 0 の線分は、始まりが区間の中なら 1 */
function overlap(leg: Leg, p: { startMs: number; endMs: number }): number {
  if (leg.endMs <= leg.startMs) return leg.startMs >= p.startMs && leg.startMs < p.endMs ? 1 : 0
  const ms = Math.min(leg.endMs, p.endMs) - Math.max(leg.startMs, p.startMs)
  return Math.max(0, ms) / (leg.endMs - leg.startMs)
}

/** その点を半径の中に含む場所（いちばん近いもの）。どこでもなければ null */
export function placeNear(places: readonly Place[], p: LatLon | undefined): Place | null {
  if (!p) return null
  let best: Place | null = null
  let bestM = Infinity
  for (const place of places) {
    const d = distanceM(place, p)
    if (d <= place.radiusM && d < bestM) {
      best = place
      bestM = d
    }
  }
  return best
}

/** 本人が、区間の移動手段を直した（#177）。推測し直しても上書きしないよう、modeBy を user にする */
export function setSegmentMode(trip: RegisteredTrip, index: number, mode: TransportMode): RegisteredTrip {
  if (!trip.segments[index]) return trip
  const segments = trip.segments.map((s, i) => (i === index ? { ...s, mode, modeBy: 'user' as const } : s))
  return { ...trip, segments }
}

/**
 * 本人が、区間を好きな時刻で 2つに分ける（#188）。
 * ```
 * 分ける前： [──── 🚶 17:44〜18:10 ────]
 * 分けたあと：[🚶 17:44〜17:52][🚶 17:52〜18:10]（手段は、どちらも元のまま。あとで選び直す）
 * ```
 * - atMs は、区間の中（始まりと終わりを除く）でなければ、何もしない
 * - 長さ：元の長さを、点を結んだ長さの比で分ける（足すと元の長さになる）。点がなければ時間の比で分ける
 * - 手段は変えないので、modeBy は元のまま。かわりに移動に segmentsBy: 'user' を付け、分け方を推測し直さないようにする
 */
export function splitSegment(trip: RegisteredTrip, index: number, atMs: number): RegisteredTrip {
  const s = trip.segments[index]
  if (!s || atMs <= s.startMs || atMs >= s.endMs) return trip
  const firstShare = splitShare(trip.fixes, s, atMs)
  const { markAt, ...rest } = s
  const first: RouteSegment = { ...rest, endMs: atMs, distanceM: s.distanceM * firstShare }
  const second: RouteSegment = { ...rest, startMs: atMs, distanceM: s.distanceM * (1 - firstShare) }
  // 乗り換えの印は、前の区間にだけ残す（同じ所に印が 2つ描かれないように）
  if (markAt) first.markAt = markAt
  // toSpliced は、元の配列を変えずに、index の 1つを 2つに置き換えた新しい配列を返す（Ruby の dup してから [index, 1] = [...]）
  return { ...trip, segmentsBy: 'user', segments: trip.segments.toSpliced(index, 1, first, second) }
}

/** 区間の長さのうち、atMs より前の割合（0〜1） */
function splitShare(fixes: readonly RouteFix[], s: RouteSegment, atMs: number): number {
  const inside = fixes.filter((f) => f.tMs >= s.startMs && f.tMs <= s.endMs)
  const before = pathDistanceM(inside.filter((f) => f.tMs <= atMs))
  const after = pathDistanceM(inside.filter((f) => f.tMs >= atMs))
  // 点が分かれ目をまたぐ所（前の最後の点と、後の最初の点の間）は、時間の比で前後に分ける
  const a = inside.findLast((f) => f.tMs <= atMs)
  const b = inside.find((f) => f.tMs > atMs)
  const crossM = a && b ? distanceM(a, b) : 0
  const crossShare = a && b ? (atMs - a.tMs) / (b.tMs - a.tMs) : 0
  const total = before + after + crossM
  if (total === 0) return (atMs - s.startMs) / (s.endMs - s.startMs)
  return (before + crossM * crossShare) / total
}

/**
 * 本人が、区間を次の区間とつなげる（#188）。手段は前の区間のもの（modeBy も）にする。あとで選び直す。
 * 移動に segmentsBy: 'user' を付ける。区間が 1つに戻っても、推測し直して分け直さないため（inferSegments・splitAtSpans）
 */
export function joinSegments(trip: RegisteredTrip, index: number): RegisteredTrip {
  const a = trip.segments[index]
  const b = trip.segments[index + 1]
  if (!a || !b) return trip
  const { markAt: _a, ...rest } = a
  const joined: RouteSegment = { ...rest, endMs: b.endMs, distanceM: a.distanceM + b.distanceM }
  // 乗り換えのままなら、どちらかの印を残す
  const markAt = a.markAt ?? b.markAt
  if (joined.mode === 'transfer' && markAt) joined.markAt = markAt
  return { ...trip, segmentsBy: 'user', segments: trip.segments.toSpliced(index, 2, joined) }
}

/** その時刻にいちばん近い点（分ける時刻を、地図に点で見せるため）。点がなければ null */
export function fixNear(fixes: readonly RouteFix[], tMs: number): RouteFix | null {
  let best: RouteFix | null = null
  for (const f of fixes) if (!best || Math.abs(f.tMs - tMs) < Math.abs(best.tMs - tMs)) best = f
  return best
}
