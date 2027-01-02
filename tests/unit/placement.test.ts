/**
 * 机などに置いたスマホを見分ける（src/core/placement.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #147）
 * - 揺れも回転もほぼ 0 のまま 30秒続くと「置いてある」になる。それより短い静けさ（信号待ちで手に持つ）ではならない
 * - 置いたスマホに物が当たった 2〜3秒の揺れでは、置いてある状態を抜けない（ここで抜けると、当たった揺れで上がる）
 * - 手に取って動かし続ければ（5秒）、置いてある状態を抜ける（持ち歩きに戻ったら、すぐ元の判定に戻す）
 * - 揺れと回転の両方が小さいときだけ、静かとみなす
 *
 * 単体テスト：動きの特徴量のうち、使う 2つ（揺れ・回転）だけを手で作って渡す。
 * RSpec でいえば、入力を let で組み立てて、状態の移り変わりだけを expect する形。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { MotionFeatures } from '../../src/core/motionFeatures.ts'
import { PlacementTracker } from '../../src/core/placement.ts'

/** 机の上（実機 12/23 19:53 の値に近い） */
const DESK = { accelStd: 0.01, gyroMean: 0.05 }
/** 物が当たった・手に取った（実機の値に近い） */
const BUMP = { accelStd: 0.65, gyroMean: 4.3 }

/** [秒数, 揺れと回転] の並びを 0.5秒ごとに流し、置いてあるかが変わった時刻を「時刻:状態」で返す */
function changes(plan: [number, { accelStd: number; gyroMean: number }][]): string[] {
  const tracker = new PlacementTracker()
  const out: string[] = []
  let t = 0
  let before = false
  for (const [sec, m] of plan) {
    for (let i = 0; i < sec * 2; i++, t += 0.5) {
      // 使わない特徴量は、`as` で型に合わせる
      const placed = tracker.push({ t, ...m } as MotionFeatures)
      if (placed !== before) out.push(`${t}:${placed ? '置いた' : '持った'}`)
      before = placed
    }
  }
  return out
}

describe('PlacementTracker：机などに置いたスマホを見分ける（#147）', () => {
  it('揺れも回転もほぼ 0 が 30秒続くと、置いてある', () => {
    assert.deepEqual(changes([[60, DESK]]), ['30:置いた'])
  })

  it('静かなのが 30秒に届かなければ、置いてあるとみなさない（信号待ちなど）', () => {
    assert.deepEqual(changes([[29, DESK], [5, BUMP], [29, DESK]]), [])
  })

  it('置いてある間に物が当たっても（3秒の揺れ）、置いてあるまま', () => {
    assert.deepEqual(changes([[40, DESK], [3, BUMP], [20, DESK]]), ['30:置いた'])
  })

  it('手に取って動かし続けると、5秒で置いてある状態を抜ける', () => {
    assert.deepEqual(changes([[40, DESK], [20, BUMP]]), ['30:置いた', '45:持った'])
  })

  it('揺れだけ・回転だけが小さくても、静かとはみなさない（手に持って立つ：揺れ 0.1〜0.3）', () => {
    assert.deepEqual(changes([[60, { accelStd: 0.01, gyroMean: 2 }]]), [])
    assert.deepEqual(changes([[60, { accelStd: 0.12, gyroMean: 0.05 }]]), [])
  })
})
