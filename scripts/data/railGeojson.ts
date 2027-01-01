/**
 * 【開発用】国土数値情報「鉄道データ」（N02）の GeoJSON を、アプリに入れる形（RailData、src/core/railNetwork.ts）にする（#187）。
 *
 * N02 の項目（GeoJSON の properties）：
 * - N02_003 路線名・N02_004 運営会社・N02_005 駅名（駅だけ）
 * - 路線（RailroadSection）は、駅と駅の間などの短い区間ごとの折れ線。駅（Station）は、ホームの形の折れ線
 *
 * 切り出し方：
 * - 区間の頂点が 1つでも範囲（BOX）の中にあれば残す。県境をまたぐ区間も、途中まで切らずに残す
 * - 座標は小数 5桁（約 1m）に丸める。元は 6桁以上あり、ファイルが大きくなるだけのため
 * - 駅の位置は、ホームの線のまん中の頂点
 * - 地下鉄かどうかは、運営会社で決める（N02 に地下の項目はない）
 */
import type { RailData, RailLine, RailStation } from '../../src/core/railNetwork.ts'

export interface N02Feature {
  properties: Record<string, string | null>
  geometry: { type: 'LineString' | 'MultiLineString'; coordinates: number[][] | number[][][] }
}

/** 緯度経度の範囲 */
export interface Box {
  south: number
  north: number
  west: number
  east: number
}

/** 福岡県を囲む四角（県の外の区間も少し入る。入れすぎても線が増えるだけで、推測には使わない） */
export const FUKUOKA_BOX: Box = { south: 33.0, north: 34.0, west: 129.95, east: 131.2 }

/** 地下鉄の運営会社（N02_004）。福岡市地下鉄（福岡市交通局）は「福岡市」と書かれている */
export const SUBWAY_OPERATORS = ['福岡市']

/** LineString も MultiLineString も、折れ線の並びにそろえる */
function linesOf(f: N02Feature): number[][][] {
  return f.geometry.type === 'MultiLineString' ? (f.geometry.coordinates as number[][][]) : [f.geometry.coordinates as number[][]]
}

const round5 = (x: number) => Math.round(x * 1e5) / 1e5
const inBox = (box: Box, [lon, lat]: number[]) => lat >= box.south && lat <= box.north && lon >= box.west && lon <= box.east

export function toRailData(sections: readonly N02Feature[], stations: readonly N02Feature[], source: string, box: Box = FUKUOKA_BOX): RailData {
  const lines = new Map<string, RailLine>()
  for (const f of sections) {
    const operator = f.properties.N02_004 ?? ''
    const line = f.properties.N02_003 ?? ''
    const paths = linesOf(f).filter((path) => path.some((c) => inBox(box, c)))
    if (paths.length === 0) continue
    const key = `${operator}/${line}`
    // 路線ごとに 1つにまとめる（Ruby の group_by に近い）
    const entry = lines.get(key) ?? { operator, line, subway: SUBWAY_OPERATORS.includes(operator), paths: [] }
    entry.paths.push(...paths.map((path) => path.map(([lon, lat]) => [round5(lon), round5(lat)] as [number, number])))
    lines.set(key, entry)
  }
  const railStations: RailStation[] = []
  for (const f of stations) {
    const path = linesOf(f)[0]
    const mid = path[Math.floor(path.length / 2)]
    if (!inBox(box, mid)) continue
    railStations.push({
      operator: f.properties.N02_004 ?? '',
      line: f.properties.N02_003 ?? '',
      name: f.properties.N02_005 ?? '',
      latitude: round5(mid[1]),
      longitude: round5(mid[0]),
    })
  }
  // 並びを決めておく（同じ元のデータからは、同じファイルができるように）
  const byName = (a: { operator: string; line: string }, b: { operator: string; line: string }) =>
    a.operator.localeCompare(b.operator) || a.line.localeCompare(b.line)
  return {
    source,
    lines: [...lines.values()].sort(byName),
    stations: railStations.sort((a, b) => byName(a, b) || a.name.localeCompare(b.name) || a.latitude - b.latitude),
  }
}
