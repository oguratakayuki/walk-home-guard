/**
 * 2点の間の距離（src/core/geo.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #118）
 * - 答えが分かっている距離（赤道の上の緯度 1度・緯度 60度での経度 1度）を、0.1% 以内で返す
 * - 経度の 1度の長さが、緯度で変わる（緯度 60度では赤道の半分）ことを考えている。
 *   緯度経度の差をそのまま m に直す書き方だと、ここで落ちる
 * - 同じ点なら 0。向き（a→b と b→a）で値が変わらない
 *
 * 地下鉄の駅と駅の間（約 1km）を、位置の精度（100m 前後）より十分大きく動いたと見分けるのに使う。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { distanceM } from '../../src/core/geo.ts'

/** 地球の半径 6,371km の円周の 360分の1 */
const ONE_DEGREE_M = (2 * Math.PI * 6_371_000) / 360

describe('distanceM：2点の間の距離', () => {
  it('赤道の上で、緯度が 1度違えば約 111.2km', () => {
    const d = distanceM({ latitude: 0, longitude: 0 }, { latitude: 1, longitude: 0 })
    assert.ok(Math.abs(d - ONE_DEGREE_M) / ONE_DEGREE_M < 0.001, `${d}`)
  })

  it('緯度 60度では、経度の 1度は赤道の約半分（約 55.6km）', () => {
    const d = distanceM({ latitude: 60, longitude: 0 }, { latitude: 60, longitude: 1 })
    assert.ok(Math.abs(d - ONE_DEGREE_M / 2) / (ONE_DEGREE_M / 2) < 0.001, `${d}`)
  })

  it('同じ点なら 0。a→b と b→a は同じ', () => {
    const a = { latitude: 10, longitude: 20 }
    const b = { latitude: 10.01, longitude: 20.01 }
    assert.equal(distanceM(a, a), 0)
    assert.equal(distanceM(a, b), distanceM(b, a))
  })
})
