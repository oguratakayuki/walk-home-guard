/**
 * ①の見直し（src/core/activityReview.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #120、ADR-006 の追記）
 * - 大きな揺れでも、回転がくり返し（腕を振る）、歩く速さで進んでいれば「歩く」になる
 * - 速さが分からない（地下・屋内・始めた直後）・止まっている・速い間は、もみ合いのまま（見逃しを避ける）
 * - 回転が不規則なら、歩く速さでも、もみ合いのまま（歩いている途中につかまれた。GPS の速さは数秒残る）
 * - もみ合い以外の動きは、変えない
 *
 * 単体テスト：①の結果・動きの特徴量・②の結果を手で作って渡す。RSpec なら、表の各行を context にした spec。
 * 合成の「手に持って腕を振って歩く」を流したときの判定とレベルは、tests/integration/alert-level.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { reviewActivity } from '../../src/core/activityReview.ts'
import type { Activity } from '../../src/core/motionActivity.ts'
import type { MotionFeatures } from '../../src/core/motionFeatures.ts'
import type { TransportState } from '../../src/core/transport.ts'

/** 実機の腕を振る歩き（12/27）に近い、大きな揺れ。くり返しの強さだけを変える */
function motion(gyroRepeat: number): MotionFeatures {
  return { t: 100, accelMean: 10, accelStd: 3.5, jerkMax: 80, stepHz: 0, stepStrength: 0.3, gyroMean: 150, pitchChangeDeg: 5, gyroRepeat }
}

/** 速さ（時速 km）。null なら分からない */
function transport(kmh: number | null): TransportState {
  return { t: 100, mode: 'foot', by: kmh === null ? 'motion' : 'speed', movingByVehicle: false, speedMps: kmh === null ? null : kmh / 3.6 }
}

const SWING = 0.98 // 実機の腕振り
const IRREGULAR = 0.35 // 合成のもみ合い

describe('reviewActivity：大きな揺れを、回転のくり返しと速さで見直す', () => {
  it('回転がくり返し、時速 4.5km で進んでいれば「歩く」（手に持って腕を振って歩く）', () => {
    assert.equal(reviewActivity('largeShake', motion(SWING), transport(4.5)), 'walk')
  })

  it('速さが分からなければ、もみ合いのまま（地下・屋内。見逃しを避ける向きに倒す）', () => {
    assert.equal(reviewActivity('largeShake', motion(SWING), transport(null)), 'largeShake')
  })

  it('止まっている・ゆっくり（時速 3km 未満）なら、もみ合いのまま（引っ張り合いは前に進まない）', () => {
    assert.deepEqual([0, 1.5, 2.9].map((kmh) => reviewActivity('largeShake', motion(SWING), transport(kmh))), ['largeShake', 'largeShake', 'largeShake'])
  })

  it('時速 7km より速ければ、もみ合いのまま（歩く速さの帯の外）', () => {
    assert.equal(reviewActivity('largeShake', motion(SWING), transport(9)), 'largeShake')
  })

  it('境目：時速 3km と 7km ちょうどは歩く。くり返しの強さは 0.6 ちょうどから', () => {
    assert.equal(reviewActivity('largeShake', motion(SWING), transport(3)), 'walk')
    assert.equal(reviewActivity('largeShake', motion(SWING), transport(7)), 'walk')
    assert.equal(reviewActivity('largeShake', motion(0.6), transport(4.5)), 'walk')
    assert.equal(reviewActivity('largeShake', motion(0.59), transport(4.5)), 'largeShake')
  })

  it('回転が不規則なら、歩く速さでも、もみ合いのまま（歩いている途中につかまれた。速さは数秒残る）', () => {
    assert.equal(reviewActivity('largeShake', motion(IRREGULAR), transport(4.5)), 'largeShake')
  })

  it('もみ合い以外の動きは、変えない', () => {
    const others: Activity[] = ['walk', 'run', 'still', 'smallShake']
    assert.deepEqual(
      others.map((a) => reviewActivity(a, motion(SWING), transport(4.5))),
      others,
    )
  })

  it('オプションで、くり返しの下限と速さの帯を変えられる', () => {
    assert.equal(reviewActivity('largeShake', motion(SWING), transport(4.5), { minGyroRepeat: 2 }), 'largeShake')
    assert.equal(reviewActivity('largeShake', motion(SWING), transport(9), { walkMaxMps: 10 / 3.6 }), 'walk')
  })
})
