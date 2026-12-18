/**
 * 統計の部品（src/core/stats.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - Welford 法の平均・共分散が、全部の値をまとめて計算したものと一致する（逐次で計算しても答えが変わらない）
 * - 値が 1,000,000 前後でも、小さなばらつき（分散）を正しく求められる（桁落ちしない。Welford 法を使う理由）
 * - 件数の上限を決めると、古い値を忘れ、新しい「普段」に追いつく（キャリブレーション後の更新）
 * - 連立方程式・マハラノビス距離・z スコアが、手で計算できる例で正しい値になる
 * - χ² 分布の上側確率と p 点が、統計の数表の値と一致する（閾値を「普段なら 0.1% しか出ない値」と説明できる）
 *
 * 単体テスト：答えが分かっている入力で、部品の振る舞いを確かめる。
 * 異常スコアとして機能するか（普段は低く、走り出す＋叫び声で高い）は、結合テスト
 * tests/integration/anomaly-score.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createGaussian, createRng } from '../../src/core/random.ts'
import {
  chiSquareQuantile,
  chiSquareSurvival,
  mahalanobisSquared,
  RunningStats,
  shrinkCovariance,
  solveLinear,
  zScores,
} from '../../src/core/stats.ts'

/** 2つの数が、相対誤差 relative 以内（0 に近いときは絶対誤差 relative 以内）で等しいか */
function assertClose(actual: number, expected: number, relative: number, message = '') {
  const scale = Math.max(1, Math.abs(expected))
  assert.ok(Math.abs(actual - expected) <= relative * scale, `${message} actual=${actual} expected=${expected}`)
}

/** まとめて計算した平均と共分散（n で割る版）。答え合わせ用 */
function batchStats(rows: number[][]): { mean: number[]; cov: number[][] } {
  const n = rows.length
  const k = rows[0].length
  const mean = Array.from({ length: k }, (_, i) => rows.reduce((sum, r) => sum + r[i], 0) / n)
  const cov = Array.from({ length: k }, (_, i) =>
    Array.from({ length: k }, (_, j) => rows.reduce((sum, r) => sum + (r[i] - mean[i]) * (r[j] - mean[j]), 0) / n),
  )
  return { mean, cov }
}

/** 相関のある3次元の乱数（x0 と x1 が似た動きをする） */
function correlatedRows(count: number, offset = 0): number[][] {
  const gaussian = createGaussian(createRng(11))
  return Array.from({ length: count }, () => {
    const a = gaussian()
    const b = gaussian()
    return [offset + 2 * a, offset + 1.5 * a + 0.5 * b, offset - 3 + 0.2 * gaussian()]
  })
}

describe('RunningStats：Welford 法', () => {
  it('1件ずつ足した平均・共分散が、まとめて計算したものと一致する（1e-9 以内）', () => {
    const rows = correlatedRows(500)
    const stats = new RunningStats(3)
    for (const r of rows) stats.push(r)
    const expected = batchStats(rows)
    assert.equal(stats.count, 500)
    stats.mean().forEach((m, i) => assertClose(m, expected.mean[i], 1e-9, `mean[${i}]`))
    stats.covariance().forEach((row, i) => row.forEach((c, j) => assertClose(c, expected.cov[i][j], 1e-9, `cov[${i}][${j}]`)))
  })

  it('値が 1,000,000 前後でも、小さなばらつきを正しく求める（桁落ちしない）', () => {
    // 「2乗の平均 − 平均の2乗」で計算すると、1e12 どうしの引き算になり、分散 4 が消えてしまう
    const rows = correlatedRows(500, 1_000_000)
    const stats = new RunningStats(3)
    for (const r of rows) stats.push(r)
    const expected = batchStats(rows)
    stats.covariance().forEach((row, i) => row.forEach((c, j) => assertClose(c, expected.cov[i][j], 1e-6, `cov[${i}][${j}]`)))
  })

  it('0件・1件では、平均・共分散が 0（NaN にならない）', () => {
    const stats = new RunningStats(2)
    assert.deepEqual(stats.mean(), [0, 0])
    assert.deepEqual(stats.covariance(), [
      [0, 0],
      [0, 0],
    ])
    stats.push([3, 4])
    assert.deepEqual(stats.mean(), [3, 4])
    assert.deepEqual(stats.covariance(), [
      [0, 0],
      [0, 0],
    ])
  })

  it('長さの違うベクトルを足すと Error。返した配列を書き換えても、中には影響しない', () => {
    const stats = new RunningStats(2)
    assert.throws(() => stats.push([1, 2, 3]))
    stats.push([1, 2])
    stats.mean()[0] = 99
    stats.covariance()[0][0] = 99
    assert.deepEqual(stats.mean(), [1, 2])
    assert.equal(stats.covariance()[0][0], 0)
  })

  it('件数の上限（maxCount）を決めると、古い値を忘れて、新しい「普段」に追いつく', () => {
    // 0 を 1000件 → 10 を 1000件。上限なしなら平均 5、上限 100 なら新しい値 10 にほぼ追いつく
    const forgetting = new RunningStats(1, { maxCount: 100 })
    const remembering = new RunningStats(1)
    for (const value of [...Array(1000).fill(0), ...Array(1000).fill(10)]) {
      forgetting.push([value])
      remembering.push([value])
    }
    assert.equal(forgetting.count, 100)
    assertClose(forgetting.mean()[0], 10, 1e-3, '上限 100')
    assertClose(remembering.mean()[0], 5, 1e-9, '上限なし')
  })
})

describe('solveLinear：連立方程式', () => {
  it('2x + y − z = 8、−3x − y + 2z = −11、−2x + y + 2z = −3 の答えは (2, 3, −1)', () => {
    const x = solveLinear(
      [
        [2, 1, -1],
        [-3, -1, 2],
        [-2, 1, 2],
      ],
      [8, -11, -3],
    )
    ;[2, 3, -1].forEach((expected, i) => assertClose(x[i], expected, 1e-12, `x[${i}]`))
  })

  it('左上が 0 でも、行を入れ替えて解ける（ピボット選択）', () => {
    const x = solveLinear(
      [
        [0, 1],
        [1, 0],
      ],
      [5, 7],
    )
    assertClose(x[0], 7, 1e-12)
    assertClose(x[1], 5, 1e-12)
  })

  it('乱数の 6×6 でも、A·x が b に戻る。A と b は書き換えない', () => {
    const rng = createRng(5)
    const a = Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => rng() - 0.5))
    const b = Array.from({ length: 6 }, () => rng())
    const aCopy = a.map((row) => [...row])
    const bCopy = [...b]
    const x = solveLinear(a, b)
    a.forEach((row, i) => assertClose(row.reduce((sum, v, j) => sum + v * x[j], 0), b[i], 1e-10, `row ${i}`))
    assert.deepEqual(a, aCopy)
    assert.deepEqual(b, bCopy)
  })

  it('解けない（特異な）行列では Error を投げる', () => {
    assert.throws(() =>
      solveLinear(
        [
          [1, 2],
          [2, 4],
        ],
        [1, 2],
      ),
    )
  })
})

describe('shrinkCovariance：逆行列を安定させる', () => {
  it('相関を (1 − λ) 倍に縮め、分散は下限を下回らないようにする。引数は書き換えない', () => {
    const cov = [
      [4, 2],
      [2, 0],
    ]
    const shrunk = shrinkCovariance(cov, 0.1, [0.5, 0.5])
    assert.deepEqual(shrunk, [
      [4, 1.8],
      [1.8, 0.5],
    ])
    assert.deepEqual(cov, [
      [4, 2],
      [2, 0],
    ])
  })
})

describe('mahalanobisSquared・zScores：普段からの外れ具合', () => {
  it('共分散が単位行列なら、ふつうの距離の2乗', () => {
    const identity = [
      [1, 0],
      [0, 1],
    ]
    assertClose(mahalanobisSquared([4, 6], [1, 2], identity), 9 + 16, 1e-12)
  })

  it('相関を考える：x0 と x1 が一緒に動くのが普段なら、(1, 1) は近く、(1, −1) は遠い', () => {
    // 相関 0.8。どちらも各特徴量が 1 ずつずれているので、z スコアでは区別できない
    const cov = [
      [1, 0.8],
      [0.8, 1],
    ]
    assertClose(mahalanobisSquared([1, 1], [0, 0], cov), 2 / 1.8, 1e-12, '一緒に動く')
    assertClose(mahalanobisSquared([1, -1], [0, 0], cov), 2 / 0.2, 1e-12, '逆に動く')
    assert.deepEqual(zScores([1, 1], [0, 0], cov), [1, 1])
    assert.deepEqual(zScores([1, -1], [0, 0], cov), [1, -1])
  })

  it('z スコアは、各特徴量のずれを標準偏差で割ったもの', () => {
    const cov = [
      [4, 0],
      [0, 25],
    ]
    assert.deepEqual(zScores([5, 0], [1, 10], cov), [2, -2])
  })
})

describe('χ² 分布：閾値を確率で決める', () => {
  it('上側確率が、数表の値と一致する', () => {
    // [x, 自由度, 上側確率]。数表（NIST/SEMATECH e-Handbook）の値
    const table: [number, number, number][] = [
      [3.841459, 1, 0.05],
      [6.634897, 1, 0.01],
      [11.070498, 5, 0.05],
      [32.909490, 12, 0.001],
      [34.528179, 13, 0.001],
    ]
    for (const [x, k, expected] of table) assertClose(chiSquareSurvival(x, k), expected, 1e-6, `x=${x} k=${k}`)
  })

  it('自由度 2 では、上側確率は exp(−x/2) そのもの', () => {
    for (const x of [0.1, 1, 5, 20, 60]) {
      const expected = Math.exp(-x / 2)
      assert.ok(Math.abs(chiSquareSurvival(x, 2) - expected) <= 1e-10 * Math.max(expected, 1e-300), `x=${x}`)
    }
  })

  it('x ≤ 0 は 1。とても大きな x でも 0 以上で、NaN にならない', () => {
    assert.equal(chiSquareSurvival(0, 5), 1)
    assert.equal(chiSquareSurvival(-1, 5), 1)
    const tail = chiSquareSurvival(1000, 13)
    assert.ok(tail >= 0 && tail < 1e-100, `${tail}`)
  })

  it('p 点が、数表の値と一致する（99% 点・99.9% 点）', () => {
    assertClose(chiSquareQuantile(0.99, 1), 6.634897, 1e-6)
    assertClose(chiSquareQuantile(0.99, 2), 9.210340, 1e-6)
    assertClose(chiSquareQuantile(0.999, 12), 32.909490, 1e-6)
    assertClose(chiSquareQuantile(0.999, 13), 34.528179, 1e-6)
  })

  it('p 点の上側確率は 1 − p に戻る。0 < p < 1 の外は Error', () => {
    for (const k of [1, 3, 7, 13]) {
      for (const p of [0.5, 0.9, 0.999]) assertClose(chiSquareSurvival(chiSquareQuantile(p, k), k), 1 - p, 1e-8, `k=${k} p=${p}`)
    }
    assert.throws(() => chiSquareQuantile(0, 3))
    assert.throws(() => chiSquareQuantile(1, 3))
  })
})
