/**
 * 種を固定できる乱数（src/core/random.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - 同じ種なら同じ乱数の列になる（合成データ・テストが毎回同じ結果になる前提）
 * - 一様乱数が 0 以上 1 未満に収まり、偏りがない
 * - 正規乱数の平均が 0、標準偏差が 1 に近い（雑音の大きさを標準偏差で指定できる前提）
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createGaussian, createRng } from '../../src/core/random.ts'

/** 関数を n 回呼んだ結果の配列。Ruby の Array.new(n) { f.call } */
const take = (f: () => number, n: number) => Array.from({ length: n }, f)

describe('createRng', () => {
  it('同じ種なら、同じ列になる。違う種なら、違う列になる', () => {
    assert.deepEqual(take(createRng(42), 5), take(createRng(42), 5))
    assert.notDeepEqual(take(createRng(42), 5), take(createRng(43), 5))
  })

  it('0 以上 1 未満に収まり、10 等分した区間にほぼ均等に入る', () => {
    const values = take(createRng(1), 100_000)
    assert.ok(values.every((v) => v >= 0 && v < 1))
    const counts = new Array(10).fill(0)
    for (const v of values) counts[Math.floor(v * 10)] += 1
    // 期待は各 10,000 件。標準偏差は約 95 件なので、±500 件に収まらなければ偏っている
    for (const count of counts) assert.ok(Math.abs(count - 10_000) < 500, `区間の件数 ${count}`)
  })
})

describe('createGaussian', () => {
  it('平均がほぼ 0、標準偏差がほぼ 1 になる', () => {
    const values = take(createGaussian(createRng(7)), 100_000)
    const mean = values.reduce((a, b) => a + b, 0) / values.length
    const variance = values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / values.length
    assert.ok(Math.abs(mean) < 0.02, `平均 ${mean}`)
    assert.ok(Math.abs(Math.sqrt(variance) - 1) < 0.02, `標準偏差 ${Math.sqrt(variance)}`)
  })
})
