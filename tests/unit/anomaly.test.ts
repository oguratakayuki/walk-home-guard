/**
 * 異常スコア（src/core/anomaly.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - 最初の 60秒（キャリブレーション）は、普段の状態を覚えるだけで、スコアを出さない（0）
 * - 特徴量が正規分布に従うなら、d² が「99% 点」を超える割合は約 1% になる
 *   （閾値を「普段なら 1% しか出ない値」と確率で説明できる。Issue #9 の完了の条件）
 * - 外れた値は、すぐには覚えず、30秒遅らせて覚える（短い出来事は「普段」にならず、続けば新しい「普段」になる。#91）
 * - z スコアで、どの特徴量がずれたかが分かる
 * - 上側だけを見る特徴量は、普段より小さいずれを異常としない（#56）
 * - 覚えるかどうか（learn）を呼ぶ側が決められ、キャリブレーションは覚えた件数で終わる（#56）
 *
 * 単体テスト：正規乱数のように答えの分かっている入力で、部品の振る舞いを確かめる。
 * 「普通に歩く」「走り出す＋叫び声」で異常スコアがどう動くかは、結合テスト
 * tests/integration/anomaly-score.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AnomalyScorer } from '../../src/core/anomaly.ts'
import { createGaussian, createRng } from '../../src/core/random.ts'
import { chiSquareQuantile } from '../../src/core/stats.ts'

/**
 * 相関のある4次元の正規乱数。x0 と x1 は相関 0.8、x2 は x0 と少し相関、x3 は独立。
 * 単位もばらばらにする（x2 は 100 倍、x3 は 0.01 倍）。マハラノビス距離は単位によらないことも確かめるため
 */
function createSampler(seed: number): () => number[] {
  const gaussian = createGaussian(createRng(seed))
  return () => {
    const a = gaussian()
    const b = gaussian()
    const c = gaussian()
    return [a, 0.8 * a + 0.6 * b, 100 * (0.3 * a + Math.sqrt(1 - 0.09) * c), 0.01 * gaussian()]
  }
}

const FLOOR = [1e-6, 1e-6, 1e-2, 1e-10]

describe('AnomalyScorer：キャリブレーション', () => {
  it('最初の 60秒は、普段の状態を覚えるだけ（d² は 0、上側確率は 1）。60秒からスコアを出す', () => {
    const sample = createSampler(1)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR })
    const results = Array.from({ length: 200 }, (_, i) => scorer.push(i * 0.5, sample()))
    for (const r of results.filter((r) => r.t < 60)) {
      assert.equal(r.calibrating, true)
      assert.equal(r.d2, 0)
      assert.equal(r.pValue, 1)
    }
    assert.ok(results.filter((r) => r.t >= 60).every((r) => !r.calibrating))
  })

  it('特徴量の数と、分散の下限の数が違えば Error', () => {
    assert.throws(() => new AnomalyScorer(4, { varianceFloor: [1, 1] }))
  })
})

describe('AnomalyScorer：d² は χ² 分布に従う', () => {
  it('正規乱数なら、99% 点を超える割合は約 1%（0.7〜1.4%）、99.9% 点は約 0.1%（0.03〜0.2%）', () => {
    // 普段の状態を十分に覚えるため、キャリブレーションを長く（1000件）とる。
    // shrinkage は 0 にする（相関を縮めると、d² の分布が χ² からずれる。docs/05-math.md の 3）
    const sample = createSampler(2)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR, calibrationSec: 500, shrinkage: 0, thresholdP: 0.99, maxCount: Infinity })
    for (let i = 0; i < 1000; i++) scorer.push(i * 0.5, sample())

    const n = 20000
    const d2 = Array.from({ length: n }, (_, i) => scorer.push(500 + i * 0.5, sample()).d2)
    const over99 = d2.filter((v) => v > chiSquareQuantile(0.99, 4)).length / n
    const over999 = d2.filter((v) => v > chiSquareQuantile(0.999, 4)).length / n
    assert.ok(over99 > 0.007 && over99 < 0.014, `99% 点を超えた割合 ${over99}`)
    assert.ok(over999 > 0.0003 && over999 < 0.002, `99.9% 点を超えた割合 ${over999}`)
  })
})

describe('AnomalyScorer：ベースラインを汚さない', () => {
  /**
   * #91 より前は「外れた値は覚えない」だった。そのため、場所・持ち方が変わって「普段」そのものが変わると、
   * いつまでも追いつけなかった（実機 2026-12-23）。今は 30秒遅らせて覚える。
   * 30秒より短い出来事（つかまれる・叫ぶ）は覚える前に警戒レベルが上がり、30秒を超えて続けば新しい「普段」になることを担保する
   */
  it('外れた値が続くと、30秒までは覚えずスコアは高いまま。30秒を過ぎると覚え始め、スコアが下がっていく', () => {
    const sample = createSampler(3)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR })
    for (let i = 0; i < 120; i++) scorer.push(i * 0.5, sample())

    // x0 だけ +6（標準偏差の 6倍）ずれた状態が 90秒続く（60〜149.5秒）
    const shifted = Array.from({ length: 180 }, (_, i) => {
      const x = sample()
      x[0] += 6
      return scorer.push(60 + i * 0.5, x)
    })
    // 遅らせている 30秒（60〜89.5秒）は、すぐにも遅らせても覚えない。スコアは高いまま
    const waiting = shifted.filter((r) => r.t < 90)
    assert.ok(waiting.every((r) => r.d2 > r.threshold && !r.baselineUpdated && r.lateLearned === 0))
    // 90秒に、60秒の値を覚える（30秒遅れ）。そのあとは 0.5秒ごとに1件ずつ
    assert.equal(shifted.find((r) => r.lateLearned > 0)!.t, 90)
    // 覚えるにつれて、スコアは下がっていく（最初の 4分の1 より小さい）
    assert.ok(shifted.at(-1)!.d2 < 0.25 * shifted[0].d2, `${shifted[0].d2} → ${shifted.at(-1)!.d2}`)
  })

  it('learnDelaySec を Infinity にすると、外れた値は覚えない（#91 より前の決まり）', () => {
    const sample = createSampler(3)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR, learnDelaySec: Infinity })
    for (let i = 0; i < 120; i++) scorer.push(i * 0.5, sample())
    const shifted = Array.from({ length: 180 }, (_, i) => {
      const x = sample()
      x[0] += 6
      return scorer.push(60 + i * 0.5, x)
    })
    assert.ok(shifted.every((r) => r.d2 > r.threshold && !r.baselineUpdated && r.lateLearned === 0))
    assert.ok(shifted.at(-1)!.d2 > 0.5 * shifted[0].d2, `${shifted[0].d2} → ${shifted.at(-1)!.d2}`)
  })

  it('learn が false（歩いていない）間の外れた値は、遅らせても覚えない（立ち止まってからのもみ合いを「普段」にしない）', () => {
    const sample = createSampler(3)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR })
    for (let i = 0; i < 120; i++) scorer.push(i * 0.5, sample())
    const shifted = Array.from({ length: 180 }, (_, i) => {
      const x = sample()
      x[0] += 6
      return scorer.push(60 + i * 0.5, x, false)
    })
    assert.ok(shifted.every((r) => r.lateLearned === 0))
    assert.ok(shifted.at(-1)!.d2 > 0.5 * shifted[0].d2)
  })

  it('普段どおりの値なら、更新を続ける', () => {
    const sample = createSampler(4)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR })
    const results = Array.from({ length: 400 }, (_, i) => scorer.push(i * 0.5, sample())).filter((r) => !r.calibrating)
    const updatedRatio = results.filter((r) => r.baselineUpdated).length / results.length
    assert.ok(updatedRatio > 0.98, `${updatedRatio}`)
  })
})

describe('AnomalyScorer：どの特徴量がずれたか', () => {
  it('x3（単位が 0.01 倍の特徴量）だけをずらすと、z スコアは x3 が最も大きい', () => {
    const sample = createSampler(5)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR })
    for (let i = 0; i < 120; i++) scorer.push(i * 0.5, sample())
    const x = sample()
    x[3] += 0.05 // 標準偏差 0.01 の 5倍
    const r = scorer.push(60, x)
    const largest = r.z.map(Math.abs).indexOf(Math.max(...r.z.map(Math.abs)))
    assert.equal(largest, 3, JSON.stringify(r.z))
    assert.ok(r.d2 > r.threshold, `${r.d2}`)
  })
})

describe('AnomalyScorer：まとまり（音・動き）ごとの d²', () => {
  it('x3 だけをずらすと、x3 を含むまとまりだけが閾値を超える。もう一方は普段どおり', () => {
    // 警戒レベルで「音と動きの両方が変わったか」を見るための値。片方の変化が、もう片方に漏れないことを確かめる
    const sample = createSampler(6)
    const groups = [
      { name: 'first', indices: [0, 1, 2] },
      { name: 'last', indices: [3] },
    ]
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR, groups })
    for (let i = 0; i < 120; i++) scorer.push(i * 0.5, sample())
    const x = sample()
    x[3] += 0.08 // 標準偏差 0.01 の 8倍
    const [first, last] = scorer.push(60, x).groups
    assert.equal(last.name, 'last')
    assert.ok(last.d2 > last.threshold, `last: ${last.d2} / ${last.threshold}`)
    assert.ok(first.d2 < first.threshold, `first: ${first.d2} / ${first.threshold}`)
    // 閾値は、まとまりの特徴量の数を自由度とする χ² 分布の 99.9% 点
    assert.ok(Math.abs(first.threshold - chiSquareQuantile(0.999, 3)) < 1e-9)
  })
})

describe('AnomalyScorer：上側だけを見る（#56）', () => {
  it('上側だけを見る特徴量は、普段より小さくずれても d² は 0（立ち止まる・静かになるのは異常としない）', () => {
    // 普段より大きくなる向きだけが危険のしるしの特徴量（大声・急な揺れ）で、
    // 「止まった」「静かになった」を異常にしないための仕組み
    const sample = createSampler(7)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR, upperOnly: [true, true, true, true] })
    for (let i = 0; i < 120; i++) scorer.push(i * 0.5, sample())
    const below = scorer.push(60, [-10, -10, -1000, -0.1]) // すべて標準偏差の 10倍、小さい
    assert.equal(below.d2, 0)
    // z スコアは切り詰める前の値（解析ビューで、どちらにずれたかを見るため）
    assert.ok(below.z.every((z) => z < -5), JSON.stringify(below.z))
  })

  it('同じ大きさで上にずれれば、閾値を超える', () => {
    const sample = createSampler(7)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR, upperOnly: [true, true, true, true] })
    for (let i = 0; i < 120; i++) scorer.push(i * 0.5, sample())
    const above = scorer.push(60, [10, 10, 1000, 0.1])
    assert.ok(above.d2 > above.threshold, `${above.d2}`)
  })

  it('upperOnly の数が特徴量の数と違えば Error', () => {
    assert.throws(() => new AnomalyScorer(4, { varianceFloor: FLOOR, upperOnly: [true] }))
  })
})

describe('AnomalyScorer：覚えるかどうかを呼ぶ側が決める（#56）', () => {
  it('learn が false の値は覚えない。キャリブレーションは「覚えた件数」で数えるので、その分延びる', () => {
    // パイプラインは、歩いている間だけ覚える。止まっている間を「普段」に混ぜないため
    const sample = createSampler(8)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR })
    // 最初の 50件（25秒）は覚えない → そのあと 120件で終わる。時刻ではなく件数なので、85秒まで続く
    const skipped = Array.from({ length: 50 }, (_, i) => scorer.push(i * 0.5, sample(), false))
    assert.ok(skipped.every((r) => r.calibrating && !r.baselineUpdated))
    const learned = Array.from({ length: 121 }, (_, i) => scorer.push(25 + i * 0.5, sample()))
    assert.equal(learned.findIndex((r) => !r.calibrating), 120)
  })

  it('キャリブレーションの残り秒数は、覚えた分だけ減り、覚えない間は減らない（#15）', () => {
    // 見守り画面に「残り約 n秒」と出す値。立ち止まっている間（learn が false）に減ると、残りの表示がうそになる。
    // 担保すること：60秒（120件）から 0.5秒ずつ減り、覚えない間は止まり、終わったら 0
    const sample = createSampler(10)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR })
    assert.equal(scorer.push(0, sample()).calibrationLeftSec, 59.5)
    assert.equal(scorer.push(0.5, sample(), false).calibrationLeftSec, 59.5)
    const rest = Array.from({ length: 120 }, (_, i) => scorer.push(1 + i * 0.5, sample()))
    assert.equal(rest.at(-2)?.calibrationLeftSec, 0)
    assert.equal(rest.at(-2)?.calibrating, true)
    assert.equal(rest.at(-1)?.calibrationLeftSec, 0)
    assert.equal(rest.at(-1)?.calibrating, false)
  })

  it('キャリブレーションのあと、learn が false なら普段どおりの値でも更新しない', () => {
    const sample = createSampler(9)
    const scorer = new AnomalyScorer(4, { varianceFloor: FLOOR })
    for (let i = 0; i < 120; i++) scorer.push(i * 0.5, sample())
    const results = Array.from({ length: 50 }, (_, i) => scorer.push(60 + i * 0.5, sample(), false))
    assert.ok(results.every((r) => !r.calibrating && !r.baselineUpdated))
  })
})
