/**
 * 普段のルートからの「ずれ」を、端末の中で求める（Spike #111）。
 *
 * 「普段のルート」の表し方を3つ試し、今の位置からの距離（m）を返す。
 * どれを使うか・警戒レベルにどう使うかは、ADR-007（#112）で決める。結果は docs/design/spike-111-route-deviation.md。
 *
 * | 案 | 持つもの | ずれ |
 * |---|---|---|
 * | A 点の集まり | 通った点を全部（マス目で引けるようにする） | いちばん近い点までの距離 |
 * | B マス目 | 20m のマスごとの「通った回数（何回の移動で）」 | 決めた回数以上通ったマスまでの距離 |
 * | C 代表の線 | 同じ出発・到着の移動ごとに、真ん中の1本を間引いた線 | いちばん近い線分までの距離 |
 *
 * 緯度経度は、近くの1点を原点にした平面（東が x、北が y、単位 m）に直してから扱う。
 * 市内の数 km なら、平面とみなした誤差は無視できる（geo.ts の distanceM と比べて 0.1% 以下）。
 */
import type { LatLon } from './geo.ts'

/** 平面の上の点（m）。x：東、y：北 */
export interface Pt {
  x: number
  y: number
}

const EARTH_RADIUS_M = 6_371_000

/**
 * 緯度経度を、origin を原点にした平面（m）に直す（正距円筒図法の近似）。
 * 経度 1度の長さは、緯度が高いほど短い（cos(緯度) 倍）ので、x にだけ掛ける
 */
export function toLocal(origin: LatLon, p: LatLon): Pt {
  const rad = Math.PI / 180
  return {
    x: (p.longitude - origin.longitude) * rad * EARTH_RADIUS_M * Math.cos(origin.latitude * rad),
    y: (p.latitude - origin.latitude) * rad * EARTH_RADIUS_M,
  }
}

/** 点 p から、線分 a–b までのいちばん短い距離（m） */
export function distanceToSegment(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len2 = dx * dx + dy * dy
  // 線分の上で p にいちばん近い位置を、a から b への割合 t（0〜1）で求める。a と b が同じ点なら t = 0
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2))
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy))
}

/** マスの番号を、Map のキーにする文字列にする（Ruby なら [i, j] をそのままキーにできるが、JS の Map は配列を値で比べない） */
function cellKey(i: number, j: number): string {
  return `${i},${j}`
}

function cellOf(p: Pt, cellM: number): [number, number] {
  return [Math.floor(p.x / cellM), Math.floor(p.y / cellM)]
}

// ── 案 A：点の集まり ────────────────────────────────────────────

/** 通った点を、マスごとに分けて持つ。近い点を探すとき、周りのマスだけを見ればよい */
export interface PointIndex {
  cellM: number
  cells: Map<string, Pt[]>
  size: number
}

export function buildPointIndex(points: readonly Pt[], cellM = 50): PointIndex {
  const cells = new Map<string, Pt[]>()
  for (const p of points) {
    const key = cellKey(...cellOf(p, cellM))
    // Ruby の (cells[key] ||= []) << p
    const list = cells.get(key)
    if (list) list.push(p)
    else cells.set(key, [p])
  }
  return { cellM, cells, size: points.length }
}

/**
 * いちばん近い点までの距離。maxM より遠ければ maxM を返す（周りのマスを maxM の分だけ見る）。
 * 「ずれ」を判定するには、しきい値より遠いと分かれば足りるので、遠くまでは探さない
 */
export function pointIndexDistance(index: PointIndex, p: Pt, maxM = 200): number {
  const [ci, cj] = cellOf(p, index.cellM)
  const rings = Math.ceil(maxM / index.cellM)
  let best = maxM
  for (let i = ci - rings; i <= ci + rings; i++) {
    for (let j = cj - rings; j <= cj + rings; j++) {
      for (const q of index.cells.get(cellKey(i, j)) ?? []) best = Math.min(best, Math.hypot(p.x - q.x, p.y - q.y))
    }
  }
  return best
}

// ── 案 B：マス目 ──────────────────────────────────────────────

/** マスごとの、通った移動の数（同じ移動で同じマスを何度通っても 1） */
export interface TripGrid {
  cellM: number
  counts: Map<string, number>
}

export function buildTripGrid(trips: readonly (readonly Pt[])[], cellM = 20): TripGrid {
  const counts = new Map<string, number>()
  for (const trip of trips) {
    // 1つの移動の中では、同じマスを 1回と数える（Ruby の trip.map { cell_of(_1) }.uniq）
    const seen = new Set(trip.map((p) => cellKey(...cellOf(p, cellM))))
    for (const key of seen) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return { cellM, counts }
}

/**
 * minTrips 回以上の移動で通ったマスの、中心までの距離から、マスの半分の対角を引いた値（0 未満は 0）。
 * 1回だけ通った寄り道や、GPS の跳びで踏んだマスを「普段」に入れないため、回数で絞る
 */
export function tripGridDistance(grid: TripGrid, p: Pt, minTrips = 2, maxM = 200): number {
  const { cellM } = grid
  const [ci, cj] = cellOf(p, cellM)
  const rings = Math.ceil(maxM / cellM)
  const halfDiag = (cellM * Math.SQRT2) / 2
  let best = maxM
  for (let i = ci - rings; i <= ci + rings; i++) {
    for (let j = cj - rings; j <= cj + rings; j++) {
      if ((grid.counts.get(cellKey(i, j)) ?? 0) < minTrips) continue
      const d = Math.hypot(p.x - (i + 0.5) * cellM, p.y - (j + 0.5) * cellM) - halfDiag
      best = Math.min(best, Math.max(0, d))
    }
  }
  return best
}

// ── 案 C：代表の線 ─────────────────────────────────────────────

/**
 * 線を間引く（ダグラス–ピューカー法）。始点と終点を結ぶ線から tolM より離れた点だけを残す。
 * まっすぐな道の途中の点は、ほとんど消える
 */
export function simplify(line: readonly Pt[], tolM: number): Pt[] {
  if (line.length <= 2) return [...line]
  const first = line[0]
  const last = line[line.length - 1]
  let farIndex = 0
  let farDist = 0
  for (let i = 1; i < line.length - 1; i++) {
    const d = distanceToSegment(line[i], first, last)
    if (d > farDist) {
      farDist = d
      farIndex = i
    }
  }
  if (farDist <= tolM) return [first, last]
  // いちばん離れた点で2つに分けて、それぞれを間引く。slice(0, n) は Ruby の line[0...n]
  const left = simplify(line.slice(0, farIndex + 1), tolM)
  const right = simplify(line.slice(farIndex), tolM)
  return [...left.slice(0, -1), ...right]
}

/** 点から線（いくつかの線分）までの距離 */
export function distanceToLine(p: Pt, line: readonly Pt[]): number {
  if (line.length === 1) return Math.hypot(p.x - line[0].x, p.y - line[0].y)
  let best = Infinity
  for (let i = 0; i + 1 < line.length; i++) best = Math.min(best, distanceToSegment(p, line[i], line[i + 1]))
  return best
}

/**
 * 移動を、出発と到着が近いもの（groupM 以内）でまとめ、まとまりごとに「真ん中の1本」を選ぶ。
 * 真ん中の1本は、ほかの移動の点までの距離の平均が、いちばん小さい移動（メドイド[^medoid]）。
 * 平均の線を作らないのは、2つの道を使い分けていると、平均が道のない場所を通るため。
 * ただし、同じ出発・到着で道を使い分けていても、1本しか残らない（案 C の弱点。Spike の結果を参照）
 *
 * [^medoid]: メドイド：まとまりの中で、ほかとの違いの合計がいちばん小さい、実在の1つ。平均（重心）と違い、必ず実際のデータの1つになる
 */
export function representativeLines(trips: readonly (readonly Pt[])[], groupM = 200, tolM = 10): Pt[][] {
  const groups: (readonly Pt[])[][] = []
  for (const trip of trips) {
    if (trip.length === 0) continue
    const start = trip[0]
    const end = trip[trip.length - 1]
    const near = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y) <= groupM
    const group = groups.find((g) => near(g[0][0], start) && near(g[0][g[0].length - 1], end))
    if (group) group.push(trip)
    else groups.push([trip])
  }
  return groups.map((group) => {
    let best = group[0]
    let bestScore = Infinity
    for (const candidate of group) {
      let total = 0
      let n = 0
      for (const other of group) {
        if (other === candidate) continue
        // 毎回すべての点を比べると重いので、10点に1点だけを見る
        for (let i = 0; i < other.length; i += 10) {
          total += distanceToLine(other[i], candidate)
          n++
        }
      }
      const score = n === 0 ? 0 : total / n
      if (score < bestScore) {
        bestScore = score
        best = candidate
      }
    }
    return simplify(best, tolM)
  })
}

export function linesDistance(lines: readonly Pt[][], p: Pt): number {
  let best = Infinity
  for (const line of lines) best = Math.min(best, distanceToLine(p, line))
  return best
}

// ── ずれの判定 ───────────────────────────────────────────────

/**
 * 直近 k 個の距離の中央値。GPS が 1点だけ跳んでも、ずれと判定しないため。
 * k = 6 は、10秒ごとの点で約1分
 */
export function rollingMedian(values: readonly number[], k: number): number[] {
  return values.map((_, i) => {
    // slice で直近 k 個を取り出し、写してから並べる（Ruby の values[[0, i - k + 1].max..i].sort）
    const recent = values.slice(Math.max(0, i - k + 1), i + 1).sort((a, b) => a - b)
    const mid = Math.floor(recent.length / 2)
    return recent.length % 2 === 1 ? recent[mid] : (recent[mid - 1] + recent[mid]) / 2
  })
}
