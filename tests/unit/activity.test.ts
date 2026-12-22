/**
 * 今の動きの見分け（src/core/activity.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #56）
 * - 0.5秒ぶんの動きの特徴量から、歩く・走る・止まっている・乗り物らしい・もみ合いらしい、を見分ける
 * - 直近 2分以内に歩いていなければ、レベルを上げない（長く座っている間）
 * - 乗り物の中（直近 10秒の 6割以上が乗り物らしい）は上げない。5秒続けて歩くまで、乗り物の中のまま
 * - 速さが分かるとき（#82）は速さで入り、遅いまま 15秒の 7割以上が歩く・走る・もみ合いなら出る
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
    // 最後に歩いた 29.5秒のあと、リズムの取りこぼしとして 1.5秒（31秒まで）は「歩く」のまま（#83）。そこから 120秒
    assert.equal(states.find((s) => s.t === 151)!.riseAllowed, true)
    assert.equal(states.find((s) => s.t === 151.5)!.riseAllowed, false)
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
    // 乗った直後の 1.5秒（30〜31秒）は、リズムの取りこぼしとして「歩く」のまま保つ（#83）
    const riding = states.filter((s) => s.t >= 31.5)
    assert.ok(riding.every((s) => !s.riseAllowed))
    assert.equal(states.find((s) => s.t === 36.5)!.inVehicle, false)
    assert.equal(states.find((s) => s.t === 37)!.inVehicle, true) // 直近 10秒（20件）のうち 12件（6割）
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

/**
 * [速さが分かるとき]（Issue #82、ADR-003 の ①）
 * 実機で、バス待ち（スマホを手に持って立つ）の揺れが、バスの中と同じ範囲になり、「乗り物の中」と誤った。
 * 速さ（GPS が直接はかった値）が分かる間は、速さで乗り物の中かどうかを決める。
 *
 * 計画は [秒数, 動き, 速さ(km/h)]。速さは 1秒ごとに渡す。null は「位置は届いたが速さがない」、
 * undefined は「位置が届かない」（地下・許可がない）。
 */
type SpeedPlan = [number, Activity, number | null | undefined][]

function runWithSpeed(tracker: ActivityTracker, plan: SpeedPlan) {
  const states = []
  let t = 0
  for (const [sec, activity, kmh] of plan) {
    for (let i = 0; i < sec * 2; i++, t += 0.5) {
      // 1秒ごと（t が整数のとき）に速さを渡す
      if (Number.isInteger(t) && kmh !== undefined) tracker.pushSpeed({ t, speedMps: kmh === null ? null : kmh / 3.6 })
      states.push(tracker.push(features(t, activity)))
    }
  }
  return states
}

describe('ActivityTracker：速さが分かるとき（#82）', () => {
  it('バス待ち：揺れが乗り物らしくても、遅ければ乗り物の中にならず、上げてよいまま', () => {
    const states = runWithSpeed(new ActivityTracker(), [
      [30, 'walk', 4],
      [100, 'vehicle', 0], // 手に持って立つ（実機の揺れ 0.10〜0.32 は、合成の「乗り物らしい」と同じ範囲）
    ])
    const waiting = states.filter((s) => s.t >= 30)
    assert.ok(waiting.every((s) => !s.inVehicle))
    // 歩いてから 2分（猶予）の間は上げてよい
    assert.ok(waiting.filter((s) => s.t <= 150).every((s) => s.riseAllowed))
    assert.equal(states.at(-1)!.speedMps, 0)
  })

  it('時速 20km 以上が 10秒続くと乗り物の中。その前でも、速い間は上げない', () => {
    const states = runWithSpeed(new ActivityTracker(), [
      [30, 'walk', 4],
      [30, 'vehicle', 30],
    ])
    const riding = states.filter((s) => s.t >= 30)
    assert.ok(riding.every((s) => !s.riseAllowed))
    assert.equal(states.find((s) => s.t === 39.5)!.inVehicle, false)
    assert.equal(states.find((s) => s.t === 40)!.inVehicle, true) // 30秒から 40秒まで、速さが 11回
  })

  it('バスの中：停車して遅くなり、振動で歩行のリズムが数秒出ても、乗り物の中のまま', () => {
    // 実機では、動きだけの判定が、バスの振動から出た歩行のリズムで「降りた」と誤った
    const states = runWithSpeed(new ActivityTracker(), [
      [30, 'walk', 4],
      [30, 'vehicle', 30],
      [30, 'still', 0], // 停留所
      [8, 'walk', 0], // 振動で歩行のリズムが 8秒
      [30, 'vehicle', 30],
    ])
    assert.ok(states.filter((s) => s.t >= 40).every((s) => s.inVehicle))
  })

  it('降りて、遅いまま 15秒歩くと、乗り物の中から出る', () => {
    const states = runWithSpeed(new ActivityTracker(), [
      [30, 'walk', 4],
      [60, 'vehicle', 30],
      [20, 'walk', 4],
    ])
    assert.equal(states.find((s) => s.t === 104)!.inVehicle, true) // 歩いて 14.5秒
    assert.equal(states.find((s) => s.t === 104.5)!.inVehicle, false) // 歩いて 15秒
    assert.equal(states.at(-1)!.riseAllowed, true)
  })

  it('降りて歩く間に「もみ合い」が混じっても（実機 2026-12-22）、15秒の 7割で乗り物の中から出る', () => {
    // 実機では、降りて歩いている間も 10秒に 2〜4回「もみ合い」と見分けられた（#83）。
    // 「続けて 15秒歩く」だと数え直しになり、出るのが「遅いまま 2分」まで遅れた。それを繰り返さないことを担保する
    const walkWithStruggle: SpeedPlan = Array.from({ length: 10 }, () => [
      [1.5, 'walk', 5],
      [0.5, 'struggle', 5],
    ]).flat() as SpeedPlan
    const states = runWithSpeed(new ActivityTracker(), [[30, 'walk', 4], [60, 'vehicle', 30], ...walkWithStruggle])
    assert.equal(states.find((s) => s.t === 104)!.inVehicle, true) // 遅くなって 14.5秒
    assert.equal(states.find((s) => s.t === 104.5)!.inVehicle, false) // 15秒。歩く 7.5割・もみ合い 2.5割
  })

  it('停車中に「もみ合い」や歩行のリズムが半分ほど出ても（立って乗っている・揺れ）、7割に届かなければ乗り物の中のまま', () => {
    const states = runWithSpeed(new ActivityTracker(), [
      [30, 'walk', 4],
      [30, 'vehicle', 30],
      [4, 'walk', 0],
      [4, 'struggle', 0],
      [7, 'vehicle', 0], // 15秒のうち 8秒（約 5割）
      [10, 'vehicle', 30],
    ])
    assert.ok(states.filter((s) => s.t >= 40).every((s) => s.inVehicle))
  })

  it('降りたあと歩行のリズムが取れなくても（バッグの中）、遅いまま 2分で乗り物の中から出る', () => {
    const states = runWithSpeed(new ActivityTracker(), [
      [30, 'walk', 4],
      [60, 'vehicle', 30],
      [130, 'vehicle', 3],
    ])
    assert.equal(states.find((s) => s.t === 209.5)!.inVehicle, true)
    assert.equal(states.find((s) => s.t === 210)!.inVehicle, false) // 遅くなった 90秒から 2分
  })

  it('速く走っても（時速 20km 以上）、走っている間は乗り物の中にならない', () => {
    const states = runWithSpeed(new ActivityTracker(), [
      [30, 'walk', 4],
      [20, 'run', 22],
    ])
    assert.ok(states.every((s) => !s.inVehicle))
  })

  it('地下で位置が届かなくなったら、10秒後から動きで判定する。乗り物の中は、そのまま続く', () => {
    const states = runWithSpeed(new ActivityTracker(), [
      [30, 'walk', 4],
      [30, 'vehicle', 40],
      [60, 'vehicle', undefined], // 地下に入った
    ])
    const underground = states.filter((s) => s.t >= 60)
    assert.ok(underground.every((s) => s.inVehicle))
    assert.equal(states.find((s) => s.t === 69)!.speedMps, 40 / 3.6) // 最後の速さ（59秒）から 10秒以内
    assert.equal(states.find((s) => s.t === 69.5)!.speedMps, null)
  })

  it('速さの付いていない位置（null）は、「分からない」として扱い、前の速さを消さない', () => {
    const tracker = new ActivityTracker()
    tracker.pushSpeed({ t: 0, speedMps: 1 })
    tracker.pushSpeed({ t: 1, speedMps: null })
    assert.equal(tracker.push(features(1, 'still')).speedMps, 1)
  })
})

/**
 * [リズムの取りこぼしを保つ]（#83）
 * 実機では、歩いている途中の 0.5秒が、ときどきリズムなしになり、揺れが大きいので「もみ合い」に見えた。
 * 歩く・走るのあと 1.5秒は、同じ動きのまま保つ。立ち止まってからのもみ合いは、遅らせずに見つける。
 */
describe('ActivityTracker：リズムの取りこぼし（#83）', () => {
  it('歩いている途中に 1.5秒までリズムがなくても（揺れが大きくても）、「歩く」のまま', () => {
    const states = run(new ActivityTracker(), [
      [10, 'walk'],
      [1.5, 'struggle'],
      [10, 'walk'],
    ])
    assert.ok(states.every((s) => s.activity === 'walk'))
  })

  it('リズムのない状態が 1.5秒を超えたら、もみ合いになる（歩いている最中につかまれた場面）', () => {
    const states = run(new ActivityTracker(), [
      [10, 'walk'],
      [5, 'struggle'],
    ])
    assert.equal(states.find((s) => s.t === 11)!.activity, 'walk') // 最後に歩いた 9.5秒から 1.5秒
    assert.equal(states.find((s) => s.t === 11.5)!.activity, 'struggle')
  })

  it('立ち止まってから（2秒以上リズムがない）つかまれたら、すぐにもみ合いになる', () => {
    const states = run(new ActivityTracker(), [
      [10, 'walk'],
      [20, 'still'],
      [5, 'struggle'],
    ])
    assert.equal(states.find((s) => s.t === 30)!.activity, 'struggle')
    assert.equal(states.find((s) => s.t === 30)!.riseAllowed, true)
  })
})
