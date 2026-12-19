/**
 * 今の動きの見分け（src/core/activity.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #56）
 * - 0.5秒ぶんの動きの特徴量から、歩く・走る・止まっている・乗り物らしい・もみ合いらしい、を見分ける
 * - 直近 2分以内に歩いていなければ、レベルを上げない（長く座っている間）
 * - 乗り物の中（直近 10秒の 6割以上が乗り物らしい）は上げない。5秒続けて歩くまで、乗り物の中のまま
 * - もみ合いらしい動きなら、乗り物の中でも、すぐに上げてよい（見逃さないことを優先）
 *
 * 単体テスト：動きの特徴量を手で作って渡し、見分け方と「上げてよいか」の移り方だけを確かめる。
 * 合成シナリオ（電車・バス・信号で立ち止まる）でのレベルの動きは、結合テスト
 * tests/integration/alert-level.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type Activity, ActivityTracker, classifyActivity } from '../../src/core/activity.ts'
import type { MotionFeatures } from '../../src/core/motionFeatures.ts'

/** 合成データでの典型的な値（docs/05-math.md の 4 の表） */
const TYPICAL: Record<Activity, Omit<MotionFeatures, 't'>> = {
  walk: { accelMean: 9.8, accelStd: 1.4, jerkMax: 28, stepHz: 1.8, stepStrength: 0.97, gyroMean: 10, pitchChangeDeg: 0.3 },
  run: { accelMean: 9.8, accelStd: 4.9, jerkMax: 130, stepHz: 2.8, stepStrength: 0.97, gyroMean: 35, pitchChangeDeg: 1 },
  still: { accelMean: 9.8, accelStd: 0.04, jerkMax: 2, stepHz: 0, stepStrength: 0.2, gyroMean: 0.7, pitchChangeDeg: 0.05 },
  vehicle: { accelMean: 9.8, accelStd: 0.25, jerkMax: 13, stepHz: 0, stepStrength: 0.2, gyroMean: 7, pitchChangeDeg: 0.3 },
  struggle: { accelMean: 11, accelStd: 4.7, jerkMax: 250, stepHz: 0, stepStrength: 0.26, gyroMean: 185, pitchChangeDeg: 12 },
}

const features = (t: number, activity: Activity): MotionFeatures => ({ t, ...TYPICAL[activity] })

/** [秒数, 動き] の並びを 0.5秒ごとに流し、状態の並びを返す */
function run(tracker: ActivityTracker, plan: [number, Activity][]) {
  const states = []
  let t = 0
  for (const [sec, activity] of plan) {
    for (let i = 0; i < sec * 2; i++, t += 0.5) states.push(tracker.push(features(t, activity)))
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

  it('リズムがなく、回転だけが大きい（振り回される）ときも、もみ合いらしい', () => {
    assert.equal(classifyActivity({ ...features(0, 'vehicle'), gyroMean: 80 }), 'struggle')
  })
})

describe('ActivityTracker：歩いたあとの猶予（2分）', () => {
  it('歩いたあと 2分までは、立ち止まっていても上げてよい（信号で立ち止まったところをつかまれる場面）', () => {
    const states = run(new ActivityTracker(), [
      [30, 'walk'],
      [120, 'still'],
    ])
    assert.ok(states.every((s) => s.riseAllowed))
  })

  it('2分を過ぎて止まったままなら、上げない（長く座っている）。歩き出せば、すぐにまた上げてよい', () => {
    const states = run(new ActivityTracker(), [
      [30, 'walk'],
      [150, 'still'],
      [1, 'walk'],
    ])
    assert.equal(states.find((s) => s.t === 149.5)!.riseAllowed, true) // 最後に歩いた 29.5秒から 120秒
    assert.equal(states.find((s) => s.t === 150)!.riseAllowed, false)
    assert.equal(states.at(-1)!.riseAllowed, true)
  })

  it('一度も歩いていなければ、上げない（座ったまま見守りを始めた）', () => {
    const states = run(new ActivityTracker(), [[30, 'still']])
    assert.ok(states.every((s) => !s.riseAllowed))
  })
})

describe('ActivityTracker：乗り物の中', () => {
  it('乗り物らしい動きが 10秒続くと、乗り物の中になる。その前でも、乗り物らしい 0.5秒は上げない', () => {
    // 乗った直後、「乗り物の中」と決まるまでの 10秒に、走行音で上がらないようにする
    const states = run(new ActivityTracker(), [
      [30, 'walk'],
      [20, 'vehicle'],
    ])
    const riding = states.filter((s) => s.t >= 30)
    assert.ok(riding.every((s) => !s.riseAllowed))
    assert.equal(states.find((s) => s.t === 34.5)!.inVehicle, false)
    assert.equal(states.find((s) => s.t === 36)!.inVehicle, true) // 直近 10秒（20件）のうち 12件（6割）
  })

  it('乗り物の中で停車して止まっても、段差で一瞬「歩く」に見えても、乗り物の中のまま', () => {
    const states = run(new ActivityTracker(), [
      [30, 'walk'],
      [20, 'vehicle'],
      [20, 'still'],
      [2, 'walk'],
      [20, 'vehicle'],
    ])
    assert.ok(states.filter((s) => s.t >= 40).every((s) => s.inVehicle && !s.riseAllowed))
  })

  it('降りて 5秒続けて歩くと、乗り物の中から出て、上げてよくなる', () => {
    const states = run(new ActivityTracker(), [
      [30, 'walk'],
      [30, 'vehicle'],
      [10, 'walk'],
    ])
    assert.equal(states.find((s) => s.t === 64)!.inVehicle, true) // 歩いて 4.5秒
    assert.equal(states.find((s) => s.t === 64.5)!.inVehicle, false) // 歩いて 5秒
    assert.equal(states.at(-1)!.riseAllowed, true)
  })

  it('もみ合いらしい動きなら、乗り物の中でも上げてよい（車内でつかまれる場面を見逃さない）', () => {
    const states = run(new ActivityTracker(), [
      [30, 'walk'],
      [30, 'vehicle'],
      [2, 'struggle'],
    ])
    const struggling = states.filter((s) => s.activity === 'struggle')
    assert.ok(struggling.every((s) => s.inVehicle && s.riseAllowed))
  })
})
