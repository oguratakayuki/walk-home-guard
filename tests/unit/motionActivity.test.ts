/**
 * 体の動きの見分け（src/core/motionActivity.ts）のテスト。ADR-006 の ①。
 *
 * [このファイルが担保すること]（Issue #56・#83）
 * - 0.5秒ぶんの動きの特徴量から、歩く・走る・揺れない・小さな揺れ・大きな揺れ、を見分ける
 * - 歩く・走るのあと 1.5秒は、リズムを取りこぼしても同じ動きのまま。立ち止まってからのもみ合いは遅らせない
 *
 * 単体テスト：動きの特徴量を手で作って渡し、見分け方だけを確かめる。移動手段は tests/unit/transport.test.ts、
 * 上げてよいかは tests/unit/risePolicy.test.ts。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type Activity, classifyActivity, MotionActivityTracker } from '../../src/core/motionActivity.ts'
import type { MotionFeatures } from '../../src/core/motionFeatures.ts'

/** 合成データでの典型的な値（docs/05-math.md の 4 の表） */
const TYPICAL: Record<Activity, Omit<MotionFeatures, 't'>> = {
  walk: { accelMean: 9.8, accelStd: 1.4, jerkMax: 28, stepHz: 1.8, stepStrength: 0.97, gyroMean: 10, pitchChangeDeg: 0.3, gyroRepeat: 0.3 },
  run: { accelMean: 9.8, accelStd: 4.9, jerkMax: 130, stepHz: 2.8, stepStrength: 0.97, gyroMean: 35, pitchChangeDeg: 1, gyroRepeat: 0.5 },
  still: { accelMean: 9.8, accelStd: 0.04, jerkMax: 2, stepHz: 0, stepStrength: 0.2, gyroMean: 0.7, pitchChangeDeg: 0.05, gyroRepeat: 0.1 },
  smallShake: { accelMean: 9.8, accelStd: 0.25, jerkMax: 13, stepHz: 0, stepStrength: 0.2, gyroMean: 7, pitchChangeDeg: 0.3, gyroRepeat: 0.3 },
  largeShake: { accelMean: 11, accelStd: 4.7, jerkMax: 250, stepHz: 0, stepStrength: 0.26, gyroMean: 185, pitchChangeDeg: 12, gyroRepeat: 0.35 },
}

const features = (t: number, activity: Activity): MotionFeatures => ({ t, ...TYPICAL[activity] })

/** [秒数, 動き] の並びを 0.5秒ごとに流し、{ t, 今の動き } の並びを返す */
function run(tracker: MotionActivityTracker, plan: [number, Activity][]) {
  const states: { t: number; activity: Activity }[] = []
  let t = 0
  for (const [sec, activity] of plan) {
    for (let i = 0; i < sec * 2; i++, t += 0.5) states.push({ t, activity: tracker.push(features(t, activity)) })
  }
  return states
}

describe('classifyActivity：動きを1つに決める', () => {
  it('典型的な値なら、それぞれの動きになる', () => {
    for (const activity of Object.keys(TYPICAL) as Activity[]) {
      assert.equal(classifyActivity(features(0, activity)), activity)
    }
  })

  it('歩行のリズムが 2.4Hz を境に、歩く／走る が分かれる', () => {
    assert.equal(classifyActivity({ ...features(0, 'walk'), stepHz: 2.39 }), 'walk')
    assert.equal(classifyActivity({ ...features(0, 'walk'), stepHz: 2.4 }), 'run')
  })

  it('リズムがなく、回転だけが大きい（振り回される）ときも、大きな揺れ', () => {
    assert.equal(classifyActivity({ ...features(0, 'smallShake'), gyroMean: 80 }), 'largeShake')
  })
})

/**
 * [リズムの取りこぼしを保つ]（#83）
 * 実機では、歩いている途中の 0.5秒が、ときどきリズムなしになり、揺れが大きいので「もみ合い」に見えた。
 * 歩く・走るのあと 1.5秒は、同じ動きのまま保つ。立ち止まってからのもみ合いは、遅らせずに見つける。
 */
describe('MotionActivityTracker：リズムの取りこぼし（#83）', () => {
  it('歩いている途中に 1.5秒までリズムがなくても（揺れが大きくても）、「歩く」のまま', () => {
    const states = run(new MotionActivityTracker(), [
      [10, 'walk'],
      [1.5, 'largeShake'],
      [10, 'walk'],
    ])
    assert.ok(states.every((s) => s.activity === 'walk'))
  })

  it('リズムのない状態が 1.5秒を超えたら、もみ合いになる（歩いている最中につかまれた場面）', () => {
    const states = run(new MotionActivityTracker(), [
      [10, 'walk'],
      [5, 'largeShake'],
    ])
    assert.equal(states.find((s) => s.t === 11)!.activity, 'walk') // 最後に歩いた 9.5秒から 1.5秒
    assert.equal(states.find((s) => s.t === 11.5)!.activity, 'largeShake')
  })

  it('立ち止まってから（2秒以上リズムがない）つかまれたら、すぐにもみ合いになる', () => {
    const states = run(new MotionActivityTracker(), [
      [10, 'walk'],
      [20, 'still'],
      [5, 'largeShake'],
    ])
    assert.equal(states.find((s) => s.t === 30)!.activity, 'largeShake')
  })
})
