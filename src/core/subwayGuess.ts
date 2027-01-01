/**
 * 地下の区間（#186）が、地下鉄に乗ったものかを推測する（#187、PM 2027-01-01）。
 *
 * 地下では位置がほとんど当てにならないので、区間の前後の地上の点だけを使う：
 * 1. 区間の前の点・後の点から、STATION_RADIUS_M（500m）以内の地下鉄の駅を探す
 * 2. 前の駅から後の駅まで、線路でつながるか（railNetwork.ts）
 * 3. 線路の長さ ÷ かかった時間が、MIN_SPEED_KMH〜MAX_SPEED_KMH（時速 6〜60km）に入るか
 *    - 下の 6km：地下街を歩いただけ（時速 4〜5km）と分ける。区間には、ホームでの待ちと駅の中の歩きも入るので、
 *      乗っている間の速さ（時速 30km ほど）より、ずっと遅く出る（2026-12-31 の実地で、時速 10km）
 *    - 上の 60km：線路の長さに合わない、遠くの駅の組を外す
 * 4. 当てはまる組のうち、前後の点と駅の近さの合計がいちばん小さい組
 *
 * 地下と判定した区間（気圧が上がった、など）だけを見る。電波が弱いだけの区間（地上の駅の中など）は見ない。
 * 地下の駅の真上の地上を歩いた場合は、気圧が上がらないので、ここまで来ない。
 */
import { distanceM } from './geo.ts'
import { type RailNetwork, railPath, stationsNear } from './railNetwork.ts'
import type { TimedPoint } from './underground.ts'
import type { LatLon } from './geo.ts'

export interface SubwayGuessOptions {
  stationRadiusM?: number
  minSpeedKmh?: number
  maxSpeedKmh?: number
}

export const SUBWAY_GUESS_DEFAULTS: Readonly<Required<SubwayGuessOptions>> = {
  stationRadiusM: 500,
  minSpeedKmh: 6,
  maxSpeedKmh: 60,
}

/** 地下鉄の推測 */
export interface SubwayGuess {
  operator: string
  /** 路線名。乗り入れで 2つの路線にまたがるときは「・」でつなぐ */
  line: string
  from: string
  to: string
  /** 線路の形（乗った駅 → 降りた駅） */
  path: LatLon[]
  lengthM: number
  /** 線路の長さ ÷ 区間の時間（時速 km）。ホームでの待ちも入るので、乗っている間より遅い */
  speedKmh: number
}

/**
 * 区間の前の点（before）と後の点（after）から、地下鉄の推測を返す。当てはまらなければ null
 */
export function guessSubway(before: TimedPoint, after: TimedPoint, net: RailNetwork, options: SubwayGuessOptions = {}): SubwayGuess | null {
  const o = { ...SUBWAY_GUESS_DEFAULTS, ...options }
  const hours = (after.tMs - before.tMs) / 3_600_000
  if (hours <= 0) return null
  let best: (SubwayGuess & { score: number }) | null = null
  for (const a of stationsNear(net, before, o.stationRadiusM)) {
    for (const b of stationsNear(net, after, o.stationRadiusM)) {
      // 同じ名前の駅（路線が違う同じ駅）どうしは、乗っていない
      if (a.name === b.name) continue
      const rail = railPath(net, a, b)
      if (!rail) continue
      const speedKmh = rail.lengthM / 1000 / hours
      if (speedKmh < o.minSpeedKmh || speedKmh > o.maxSpeedKmh) continue
      const score = distanceM(before, a) + distanceM(after, b)
      if (best && best.score <= score) continue
      best = {
        operator: a.operator,
        line: a.line === b.line ? a.line : `${a.line}・${b.line}`,
        from: a.name,
        to: b.name,
        path: rail.path,
        lengthM: rail.lengthM,
        speedKmh,
        score,
      }
    }
  }
  if (!best) return null
  // score は選ぶためだけに使うので、返す形から外す（Ruby の hash.except(:score)）
  const { score: _score, ...guess } = best
  return guess
}
