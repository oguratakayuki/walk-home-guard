/**
 * subwayGuess.ts（#187）の部品の仕様。
 *
 * 何を：地下の区間の前後の地上の点から、地下鉄に乗ったか、どの駅からどの駅までかを推測すること。
 * 何のために：地下では位置が飛ぶので、線を線路の形にし、長さも線路で測るため（PM 2027-01-01）。
 * 何を担保するか：
 *   - 前後の点に近い駅の組を選ぶ（いちばん近い組）
 *   - 線路の長さ ÷ 時間が、地下鉄としてありえないとき（歩く速さ・速すぎる）は、推測しない
 *   - 近くに駅がない・同じ名前の駅（乗り換えただけ）は、推測しない
 * 路線と駅は架空（railFixture.ts）。最後の 1つだけ、手元の実地の記録（temp-data/、コミットしない）で確かめる。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { tripDrawing, withSubwayGuesses, type RegisteredTrip } from '../../src/core/commuteRoute.ts'
import { buildRailNetwork, type RailData, railPath } from '../../src/core/railNetwork.ts'
import { guessSubway } from '../../src/core/subwayGuess.ts'
import { drawingDistanceM } from '../../src/core/underground.ts'
import { at, RAIL } from './railFixture.ts'

const net = buildRailNetwork(RAIL)
/** 原点から北へ northM・東へ eastM、時刻 tSec 秒の点 */
const point = (northM: number, eastM: number, tSec: number) => {
  const [longitude, latitude] = at(northM, eastM)
  return { latitude, longitude, tMs: tSec * 1000 }
}

describe('guessSubway：地下鉄の推測', () => {
  it('A の近くで入り、C の近くで出た（15分で 5km、時速 20km）：架空1号線の A → C', () => {
    const guess = guessSubway(point(-80, 30, 0), point(5060, -20, 900), net)
    assert.ok(guess)
    assert.deepEqual([guess.line, guess.from, guess.to], ['架空1号線', 'A', 'C'])
    assert.ok(Math.abs(guess.lengthM - 5000) < 5)
    assert.ok(Math.abs(guess.speedKmh - 20) < 0.1)
  })

  it('乗り入れ（A → D）は、路線名を「・」でつなぐ', () => {
    const guess = guessSubway(point(0, 0, 0), point(5000, 2000, 1200), net)
    assert.equal(guess?.line, '架空1号線・架空2号線')
  })

  it('歩く速さ（A の近くから B の近くまで 40分、時速 3.75km）：地下街を歩いただけとみなし、推測しない', () => {
    assert.equal(guessSubway(point(0, 0, 0), point(2500, 0, 2400), net), null)
  })

  it('速すぎる（5km を 3分、時速 100km）：推測しない', () => {
    assert.equal(guessSubway(point(0, 0, 0), point(5000, 0, 180), net), null)
  })

  it('近く（500m）に駅がない、同じ駅で出た（C の 1号線 → C の 2号線）：推測しない', () => {
    assert.equal(guessSubway(point(0, 3000, 0), point(5000, 0, 900), net), null)
    assert.equal(guessSubway(point(5000, 0, 0), point(5000, 0, 900), net), null)
  })
})

/**
 * 手元の実地の記録（2026-12-31、正解のラベル付き）。temp-data/ がなければ飛ばす。
 * 駅の名前は、区間の設定（temp-data/legs-20261231.json、コミットしない）の 1つ目の区間と比べる（テストには書かない）
 */
const TRIP = 'temp-data/drive-download-20270101T023932Z-1-001/ルートの登録.json'
const LEGS = 'temp-data/legs-20261231.json'
describe('実地の記録（手元だけ）', { skip: !existsSync(TRIP) || !existsSync(LEGS) }, () => {
  it('地下鉄の区間で、乗った駅と降りた駅が当たり、線の長さが線路の 0.9〜1.1倍になる', () => {
    const rail = JSON.parse(readFileSync('public/data/rail-fukuoka.json', 'utf8')) as RailData
    const real = buildRailNetwork(rail)
    const { trip } = JSON.parse(readFileSync(TRIP, 'utf8')) as { trip: RegisteredTrip }
    const leg = (JSON.parse(readFileSync(LEGS, 'utf8')) as { legs: { line: string; from: string; to: string }[] }).legs[0]
    const guessed = withSubwayGuesses(trip, real)
    const subway = guessed.weakSpans?.find((s) => s.subway)?.subway
    assert.ok(subway, '地下鉄の推測がない')
    assert.deepEqual([subway.line, subway.from, subway.to], [leg.line, leg.from, leg.to])
    const stations = (name: string) => real.stations.find((s) => s.line === leg.line && s.name === name)!
    const truth = railPath(real, stations(leg.from), stations(leg.to))!.lengthM
    // 地図に描く青い線（前の地上の点 → 線路 → 後の地上の点）の長さ
    const rails = tripDrawing(guessed).rail ?? []
    assert.equal(rails.length, 1)
    const drawn = drawingDistanceM({ solid: [], dashed: [], rail: rails })
    assert.ok(drawn / truth > 0.9 && drawn / truth < 1.1, `${(drawn / truth).toFixed(2)}倍`)
  })
})
