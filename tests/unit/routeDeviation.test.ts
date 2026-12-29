/**
 * routeDeviation.ts（Spike #111）の部品の仕様。
 *
 * 何を：普段のルートの3つの表し方（点の集まり・マス目・代表の線）が、答えの分かっている形で正しい距離を返すか。
 * 何のために：Spike の比べる表（scripts/debug/spike-111-route-deviation.ts）は、この距離を数えて作る。
 *   距離そのものが間違っていると、表の差が案の差なのか、計算の誤りなのか分からなくなる。
 * 何を担保するか：平面への直し方が geo.ts の distanceM と合うこと、マス目が「1回だけ通った所」を普段に入れないこと、
 *   代表の線が、道を使い分けていても1本しか残さないこと（案 C の弱点を、仕様として固定する）。
 * RSpec でいえば、describe ごとに1つのメソッドの仕様を書き、it で境目の入力を並べる形。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { distanceM } from '../../src/core/geo.ts'
import {
  buildPointIndex,
  buildTripGrid,
  distanceToSegment,
  linesDistance,
  pointIndexDistance,
  type Pt,
  representativeLines,
  rollingMedian,
  simplify,
  toLocal,
  tripGridDistance,
} from '../../src/core/routeDeviation.ts'

/** (0,0) から東へ len m、step m ごとの点 */
function eastLine(len: number, step = 10, y = 0): Pt[] {
  return Array.from({ length: Math.floor(len / step) + 1 }, (_, i) => ({ x: i * step, y }))
}

describe('toLocal：緯度経度を平面（m）に直す', () => {
  it('市内の数 km では、ハーバーサインの距離と 0.1% 以内で合う', () => {
    // 架空の2点（福岡市くらいの緯度）。実在の住所ではない
    const origin = { latitude: 33.6, longitude: 130.4 }
    const p = { latitude: 33.62, longitude: 130.43 }
    const local = toLocal(origin, p)
    const exact = distanceM(origin, p)
    assert.ok(Math.abs(Math.hypot(local.x, local.y) - exact) / exact < 0.001)
  })

  it('東が x、北が y になる', () => {
    const origin = { latitude: 33.6, longitude: 130.4 }
    assert.ok(toLocal(origin, { latitude: 33.6, longitude: 130.41 }).x > 0)
    assert.ok(toLocal(origin, { latitude: 33.61, longitude: 130.4 }).y > 0)
  })
})

describe('distanceToSegment：点から線分までの距離', () => {
  it('線分の横なら垂線の長さ、端より外なら端までの距離', () => {
    const a = { x: 0, y: 0 }
    const b = { x: 100, y: 0 }
    assert.equal(distanceToSegment({ x: 50, y: 30 }, a, b), 30)
    assert.equal(distanceToSegment({ x: 130, y: 40 }, a, b), 50)
  })

  it('長さ 0 の線分は、点までの距離', () => {
    assert.equal(distanceToSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 }), 5)
  })
})

describe('案 A：点の集まり', () => {
  it('いちばん近い点までの距離を返し、maxM より遠ければ maxM', () => {
    const index = buildPointIndex(eastLine(500), 50)
    assert.equal(pointIndexDistance(index, { x: 205, y: 40 }), Math.hypot(5, 40))
    assert.equal(pointIndexDistance(index, { x: 200, y: 400 }, 200), 200)
  })
})

describe('案 B：マス目', () => {
  const trips = [eastLine(500), eastLine(500), [...eastLine(200), { x: 200, y: 300 }]]

  it('2回以上の移動で通ったマスだけを、普段とみなす', () => {
    const grid = buildTripGrid(trips, 20)
    // 東の通りは 3回とも（の一部を）通ったので、距離 0
    assert.equal(tripGridDistance(grid, { x: 100, y: 5 }, 2), 0)
    // (200, 300) は 1回だけ。2回以上で絞ると、普段ではない（東の通りまで、300m 近い）
    assert.ok(tripGridDistance(grid, { x: 205, y: 305 }, 2, 400) > 250)
    // 1回でよければ、普段に入る
    assert.equal(tripGridDistance(grid, { x: 205, y: 305 }, 1), 0)
  })

  it('同じ移動で同じマスを何度通っても、1回と数える', () => {
    const back = [...eastLine(100), ...eastLine(100).reverse()]
    const grid = buildTripGrid([back], 20)
    assert.equal(grid.counts.get('0,0'), 1)
  })
})

describe('案 C：代表の線', () => {
  it('simplify：まっすぐな線は、始点と終点の2点になる', () => {
    assert.deepEqual(simplify(eastLine(500), 5), [
      { x: 0, y: 0 },
      { x: 500, y: 0 },
    ])
  })

  it('simplify：曲がり角は残る', () => {
    const corner = [...eastLine(100), ...Array.from({ length: 10 }, (_, i) => ({ x: 100, y: (i + 1) * 10 }))]
    assert.deepEqual(simplify(corner, 5), [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
      { x: 100, y: 100 },
    ])
  })

  it('同じ出発・到着で道を使い分けていても、1本しか残さない（案 C の弱点）', () => {
    // 東へ行ってから北・北へ行ってから東。どちらも (0,0) → (300,300)
    const eastFirst = [...eastLine(300), ...Array.from({ length: 30 }, (_, i) => ({ x: 300, y: (i + 1) * 10 }))]
    const northFirst = [...Array.from({ length: 30 }, (_, i) => ({ x: 0, y: i * 10 })), ...eastLine(300, 10, 300)]
    const lines = representativeLines([eastFirst, eastFirst, northFirst], 50, 5)
    assert.equal(lines.length, 1)
    // 少ないほうの道（北が先）の途中は、普段から 150m 離れているとされる
    assert.ok(linesDistance(lines, { x: 0, y: 150 }) >= 150)
  })
})

describe('rollingMedian：直近 k 個の中央値', () => {
  it('1点だけ跳んでも、中央値は動かない', () => {
    assert.deepEqual(rollingMedian([10, 10, 10, 200, 10, 10], 5), [10, 10, 10, 10, 10, 10])
  })

  it('始めの k 個に満たない所は、そこまでの中央値（偶数なら真ん中2つの平均）', () => {
    assert.deepEqual(rollingMedian([10, 30, 20], 6), [10, 20, 20])
  })
})
