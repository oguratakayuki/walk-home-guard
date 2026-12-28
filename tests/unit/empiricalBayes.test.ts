/**
 * 件数を均す計算（src/core/empiricalBayes.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #149・ADR-008）
 * - 均す前提（ガンマ分布）の平均が、全体の件数 ÷ 機会の量になる
 * - 件数の少ないエリアほど、全体の平均に寄る（たまたま1件の区を「危ない」と決めつけない）
 * - 件数の多いエリアは、自分の記録に近い値になる
 * - エリアごとの差がない・件数が 0 のときも、例外にせず決まった値を返す
 *
 * beginner-drive-route の accident_risk.py と同じ式なので、そちらのテストの考え方（RSpec の shared_examples に近い）をそろえた。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fitGammaPrior, posteriorRate, priorMean } from '../../src/core/empiricalBayes.ts'

describe('empiricalBayes：均す前提', () => {
  it('平均は、件数の合計 ÷ 機会の量の合計', () => {
    const prior = fitGammaPrior([
      { count: 0, exposure: 10 },
      { count: 2, exposure: 10 },
      { count: 40, exposure: 10 },
    ])
    assert.ok(Math.abs(priorMean(prior) - 42 / 30) < 1e-9)
  })

  it('エリアごとの差がポアソンの揺れより小さければ、どこも平均にする', () => {
    const prior = fitGammaPrior([
      { count: 5, exposure: 10 },
      { count: 5, exposure: 10 },
    ])
    assert.ok(Math.abs(posteriorRate(5, 10, prior) - 0.5) < 1e-6)
  })

  it('件数が 0 なら、均した値も 0', () => {
    const prior = fitGammaPrior([{ count: 0, exposure: 8 }])
    assert.equal(posteriorRate(0, 8, prior), 0)
  })
})

describe('empiricalBayes：均した値', () => {
  // 10の区。ほとんどが 0〜3件、1つだけ 60件（人の多い区）
  const items = [0, 1, 0, 2, 3, 1, 0, 2, 1, 60].map((count) => ({ count, exposure: 80 }))
  const prior = fitGammaPrior(items)
  const mean = priorMean(prior)

  it('1件の区は、記録（1/80）より全体の平均の側に寄る', () => {
    const raw = 1 / 80
    const smoothed = posteriorRate(1, 80, prior)
    assert.ok(smoothed > raw && smoothed < mean)
  })

  it('60件の区は、記録（60/80）に近い。全体の平均の何倍にもなる', () => {
    const smoothed = posteriorRate(60, 80, prior)
    assert.ok(Math.abs(smoothed - 60 / 80) / (60 / 80) < 0.1)
    assert.ok(smoothed / mean > 5)
  })
})
