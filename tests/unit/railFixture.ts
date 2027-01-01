/**
 * テスト用の、架空の路線と駅（#187）。railNetwork・subwayGuess・commuteRoute のテストで使う。
 * 実在の路線・駅ではない。緯度経度は、福岡市くらいの緯度の架空の点から、北と東へずらして作る。
 *
 * ```
 *   C ━━━━━━ D      架空1号線：A（原点）→ B（北 2.5km）→ C（北 5km）。地下鉄
 *   ┃               架空2号線：C → D（C から東 2km）。C の頂点を 1号線と共にする（乗り入れ）。地下鉄
 *   B      F        架空3号線：E（東 1km）→ F（E から北 3km）。ほかとつながらない。地下鉄
 *   ┃      ┃        地上線：原点の西 100m を南北に。地上の電車（subway: false）
 *   A      E
 * ```
 */
import type { RailData } from '../../src/core/railNetwork.ts'

export const ORIGIN = { latitude: 33.6, longitude: 130.4 }
/** 北へ 1m あたりの緯度（度） */
export const LAT_PER_M = 1 / 111_195
/** 東へ 1m あたりの経度（度）。緯度 33.6 度 */
export const LON_PER_M = 1 / (111_195 * Math.cos((33.6 * Math.PI) / 180))

/** 原点から北へ northM、東へ eastM の [経度, 緯度] */
export const at = (northM: number, eastM = 0): [number, number] => [ORIGIN.longitude + eastM * LON_PER_M, ORIGIN.latitude + northM * LAT_PER_M]
const station = (operator: string, line: string, name: string, northM: number, eastM = 0) => {
  const [longitude, latitude] = at(northM, eastM)
  return { operator, line, name, latitude, longitude }
}
/** from から to まで、step m ごとの頂点 */
const range = (from: number, to: number, step = 250) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step)

export const RAIL: RailData = {
  source: 'test',
  lines: [
    // 区間を 2つに分けておく（B で切れる）。頂点の座標が同じなら、つながる
    { operator: '架空市', line: '架空1号線', subway: true, paths: [range(0, 2500).map((n) => at(n)), range(2500, 5000).map((n) => at(n))] },
    { operator: '架空市', line: '架空2号線', subway: true, paths: [range(0, 2000).map((e) => at(5000, e))] },
    { operator: '架空市', line: '架空3号線', subway: true, paths: [range(0, 3000).map((n) => at(n, 1000))] },
    { operator: '架空鉄道', line: '地上線', subway: false, paths: [range(-1000, 6000).map((n) => at(n, -100))] },
  ],
  stations: [
    station('架空市', '架空1号線', 'A', 0),
    station('架空市', '架空1号線', 'B', 2500),
    station('架空市', '架空1号線', 'C', 5000),
    station('架空市', '架空2号線', 'C', 5000),
    station('架空市', '架空2号線', 'D', 5000, 2000),
    station('架空市', '架空3号線', 'E', 0, 1000),
    station('架空市', '架空3号線', 'F', 3000, 1000),
    station('架空鉄道', '地上線', '地上の駅', 0, -100),
  ],
}
