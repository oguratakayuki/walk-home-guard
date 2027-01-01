/**
 * 鉄道の路線と駅（#187）。線路をつないで、駅から駅までの線路の形と長さを求める。
 *
 * データは、国土数値情報「鉄道データ」（国土交通省、CC BY 4.0）を、ビルドのときに
 * scripts/data/build-rail-data.ts が切り出して、public/data/rail-fukuoka.json に置く（RailData の形）。
 *
 * つなぎ方：
 * - 路線の線（区間ごとの折れ線）の頂点を、座標が同じなら 1つの頂点にまとめる（小数 5桁＝約 1m で丸める）
 * - 駅は、その路線の頂点のうち、駅の位置にいちばん近いもの
 * - 駅から駅は、いちばん短いつながり（ダイクストラ法）
 *
 * 路線どうしが同じ頂点を持てば、乗り入れとしてつながる。持たなければ（歩いて乗り換える駅）、つながらない。
 */
import { distanceM, type LatLon } from './geo.ts'

/** 路線 1本。paths は、区間ごとの折れ線（[経度, 緯度] の並び。GeoJSON と同じ順） */
export interface RailLine {
  operator: string
  line: string
  /** 地下鉄か（ビルドのときに、運営会社で決める） */
  subway: boolean
  paths: [number, number][][]
}

/** 駅 1つ。位置は、ホームの線のまん中 */
export interface RailStation extends LatLon {
  operator: string
  line: string
  name: string
}

/** public/data/rail-fukuoka.json の形 */
export interface RailData {
  /** 出典の id（manifest.json の 1行を指す） */
  source: string
  lines: RailLine[]
  stations: RailStation[]
}

interface Edge {
  to: string
  m: number
}

/** 線路のつながり。buildRailNetwork で作る */
export interface RailNetwork {
  /** つないだ路線の駅 */
  stations: RailStation[]
  /** 頂点の名前 → 位置 */
  nodes: Map<string, LatLon>
  /** 頂点の名前 → となりの頂点と、そこまでの長さ（m） */
  edges: Map<string, Edge[]>
  /** 路線（運営会社と路線名） → その路線の頂点の名前。駅をその路線の頂点に合わせるため */
  lineNodes: Map<string, string[]>
}

/** 駅から駅の線路 */
export interface RailPath {
  /** 線路の形（乗った駅 → 降りた駅） */
  path: LatLon[]
  lengthM: number
}

const lineKey = (operator: string, line: string) => `${operator}/${line}`
/** 頂点の名前。小数 5桁（約 1m）で丸め、同じ所の頂点を 1つにまとめる */
const nodeKey = ([lon, lat]: [number, number]) => `${lon.toFixed(5)},${lat.toFixed(5)}`

/**
 * 線路のつながりを作る。keep で、つなぐ路線を選ぶ（既定は地下鉄だけ）
 */
export function buildRailNetwork(data: RailData, keep: (line: RailLine) => boolean = (line) => line.subway): RailNetwork {
  const nodes = new Map<string, LatLon>()
  const edges = new Map<string, Edge[]>()
  const lineNodes = new Map<string, string[]>()
  const addEdge = (from: string, to: string, m: number) => {
    // ?? [] は、まだなければ空の配列から始める（Ruby の Hash.new { |h, k| h[k] = [] }）
    const list = edges.get(from) ?? []
    list.push({ to, m })
    edges.set(from, list)
  }
  for (const line of data.lines.filter(keep)) {
    const mine = new Set<string>()
    for (const path of line.paths) {
      for (let i = 0; i < path.length; i++) {
        const k = nodeKey(path[i])
        nodes.set(k, { latitude: path[i][1], longitude: path[i][0] })
        mine.add(k)
        if (i === 0) continue
        const prev = nodeKey(path[i - 1])
        const m = distanceM(nodes.get(prev)!, nodes.get(k)!)
        addEdge(prev, k, m)
        addEdge(k, prev, m)
      }
    }
    lineNodes.set(lineKey(line.operator, line.line), [...mine])
  }
  const stations = data.stations.filter((s) => lineNodes.has(lineKey(s.operator, s.line)))
  return { stations, nodes, edges, lineNodes }
}

/** 駅を、その路線のいちばん近い頂点に合わせる */
function stationNode(net: RailNetwork, station: RailStation): string | null {
  let best: string | null = null
  let bestM = Infinity
  for (const k of net.lineNodes.get(lineKey(station.operator, station.line)) ?? []) {
    const m = distanceM(station, net.nodes.get(k)!)
    if (m < bestM) {
      best = k
      bestM = m
    }
  }
  return best
}

/**
 * 駅から駅までの線路の形と長さ。つながっていなければ null。
 * 頂点は、地下鉄だけなら数百なので、まだ決まっていない頂点から最小を探す簡単な形で足りる
 */
export function railPath(net: RailNetwork, from: RailStation, to: RailStation): RailPath | null {
  const start = stationNode(net, from)
  const goal = stationNode(net, to)
  if (start === null || goal === null) return null
  const dist = new Map<string, number>([[start, 0]])
  const prev = new Map<string, string>()
  const open = new Set<string>([start])
  const done = new Set<string>()
  while (open.size > 0) {
    let cur = ''
    let curM = Infinity
    for (const k of open) {
      const m = dist.get(k)!
      if (m < curM) {
        cur = k
        curM = m
      }
    }
    open.delete(cur)
    if (cur === goal) break
    done.add(cur)
    for (const e of net.edges.get(cur) ?? []) {
      if (done.has(e.to)) continue
      const m = curM + e.m
      if (m < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, m)
        prev.set(e.to, cur)
        open.add(e.to)
      }
    }
  }
  if (!dist.has(goal)) return null
  const path: LatLon[] = []
  // 着いた頂点から、来た頂点を逆にたどる
  for (let k: string | undefined = goal; k !== undefined; k = prev.get(k)) path.unshift(net.nodes.get(k)!)
  return { path, lengthM: dist.get(goal)! }
}

/** 位置から radiusM 以内の駅（近い順） */
export function stationsNear(net: RailNetwork, at: LatLon, radiusM: number): RailStation[] {
  return net.stations
    .map((s) => ({ s, m: distanceM(s, at) }))
    .filter((x) => x.m <= radiusM)
    .sort((a, b) => a.m - b.m)
    .map((x) => x.s)
}
