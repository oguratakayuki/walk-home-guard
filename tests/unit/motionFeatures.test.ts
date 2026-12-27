/**
 * 動きの特徴量（src/core/motionFeatures.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - 性質が分かっている動き（静止・正弦波の上下の揺れ・一定の回転・傾きの変化・加速度の坂）で、
 *   7つの特徴量が理論どおりの値になる（特徴量の定義と単位が正しい。静止でも NaN にならない）
 * - 歩行のリズムが、ゆっくり歩く 1.2Hz から速く走る 3.3Hz まで、±0.03Hz で求まる
 * - センサーの周波数（50・60・100Hz）や、値が届く間隔の揺らぎによらず、ほぼ同じ結果になる
 *   （機種によって検知の結果が変わらない。リスク R5）
 * - 窓が埋まる 2秒後から、0.5秒ごとに決まった時刻で特徴量が出る
 * - 回転のくり返しの強さが、腕を振る回転で高く、不規則な回転で低い。4秒の窓で見る（#120）
 *
 * 単体テスト：部品（MotionFeatureExtractor）を直接呼び、答えが分かっている入力で振る舞いを確かめる。
 * 「歩く → 走り出す」のような機能として実現したいことは、結合テスト
 * tests/integration/motion-features.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type MotionFeatures, MotionFeatureExtractor } from '../../src/core/motionFeatures.ts'
import { createRng } from '../../src/core/random.ts'
import type { MotionSample, Vec3 } from '../../src/core/signals.ts'
import { synthesizeScenario } from '../../src/sensors/synthetic.ts'

const G = 9.81
const ZERO: Vec3 = { x: 0, y: 0, z: 0 }

/** ピッチ角 deg 度で持ったときの重力（y：画面の上方向、z：画面の手前方向） */
function gravityAt(deg: number): Vec3 {
  const rad = (deg * Math.PI) / 180
  return { x: 0, y: G * Math.sin(rad), z: G * Math.cos(rad) }
}

interface MotionSpec {
  /** 時刻 t の加速度（既定：60° で持って静止） */
  accel?: (t: number) => Vec3
  /** 時刻 t の回転の速さ（既定：0） */
  rotation?: (t: number) => Vec3
  /** センサーの周波数（既定 60Hz） */
  hz?: number
  /** 値が届く時刻の揺らぎ（秒）。±jitter の一様乱数を足す */
  jitter?: number
  /** 最初の値の時刻（既定 0） */
  startSec?: number
}

/** 決まった動きを、決まった周波数で測った値を作る */
function measure(seconds: number, spec: MotionSpec = {}): MotionSample[] {
  const hz = spec.hz ?? 60
  const accel = spec.accel ?? (() => gravityAt(60))
  const rotation = spec.rotation ?? (() => ZERO)
  const rng = createRng(3)
  const samples: MotionSample[] = []
  for (let i = 0; i < seconds * hz; i++) {
    const t = (spec.startSec ?? 0) + i / hz + (spec.jitter ?? 0) * (2 * rng() - 1)
    samples.push({ t, accel: accel(t), rotationRate: rotation(t) })
  }
  return samples
}

/** 値をすべて渡して、出てきた特徴量をすべて返す */
function extractAll(samples: MotionSample[]): MotionFeatures[] {
  const extractor = new MotionFeatureExtractor()
  return samples.flatMap((s) => extractor.push(s)) // flatMap は Ruby の flat_map
}

/** 時刻 t（窓の終わり）の特徴量 */
function at(features: MotionFeatures[], t: number): MotionFeatures {
  const found = features.find((f) => Math.abs(f.t - t) < 1e-9)
  assert.ok(found, `t=${t} の特徴量がない`)
  return found
}

/** 重力の向き（60°）に、振幅 amplitude・周波数 hz の上下の揺れを足した加速度（歩く揺れの単純なモデル） */
function bounce(hz: number, amplitude: number): (t: number) => Vec3 {
  return (t) => {
    const g = gravityAt(60)
    const scale = 1 + (amplitude / G) * Math.sin(2 * Math.PI * hz * t)
    return { x: 0, y: g.y * scale, z: g.z * scale }
  }
}

describe('MotionFeatureExtractor：性質が分かっている動き', () => {
  it('静止：重力だけなので、平均は 9.81・ほかは 0。どの特徴量も NaN・∞ にならない', () => {
    const f = at(extractAll(measure(5)), 3)
    assert.ok(Math.abs(f.accelMean - G) < 1e-9, `${f.accelMean}`)
    assert.ok(f.accelStd < 1e-9, `${f.accelStd}`)
    assert.ok(f.jerkMax < 1e-9, `${f.jerkMax}`)
    assert.equal(f.stepHz, 0)
    assert.equal(f.stepStrength, 0)
    assert.equal(f.gyroMean, 0)
    assert.ok(f.pitchChangeDeg < 1e-9, `${f.pitchChangeDeg}`)
    for (const value of Object.values(f)) assert.ok(Number.isFinite(value), JSON.stringify(f))
  })

  it('振幅 2 の上下の揺れ：平均は 9.81、標準偏差は 振幅/√2（約 1.41）', () => {
    // 2.5Hz にして、2秒の窓にちょうど 5 周期が収まるようにする（半端な周期が残ると、平均がずれる）
    const f = at(extractAll(measure(5, { accel: bounce(2.5, 2) })), 4)
    assert.ok(Math.abs(f.accelMean - G) < 0.01, `${f.accelMean}`)
    assert.ok(Math.abs(f.accelStd - 2 / Math.SQRT2) < 0.01, `${f.accelStd}`)
  })

  it('一定の回転 (30, 40, 0) 度/秒：回転の速さは √(30² + 40²) = 50', () => {
    const f = at(extractAll(measure(5, { rotation: () => ({ x: 30, y: 40, z: 0 }) })), 3)
    assert.ok(Math.abs(f.gyroMean - 50) < 1e-9, `${f.gyroMean}`)
  })

  it('加速度が 1秒あたり 50 m/s² の割合で変わる坂：ジャークの最大値は 50', () => {
    // 3.0〜3.4秒の間だけ、x 方向の加速度が一定の割合で増える（坂）。前後は一定
    const ramp = (t: number) => ({ ...gravityAt(60), x: 50 * Math.min(0.4, Math.max(0, t - 3)) })
    const features = extractAll(measure(6, { accel: ramp }))
    assert.ok(Math.abs(at(features, 4).jerkMax - 50) < 0.5, `${at(features, 4).jerkMax}`)
    // 坂が窓に入る前は 0
    assert.ok(at(features, 3).jerkMax < 1e-9, `${at(features, 3).jerkMax}`)
  })

  it('傾きの変化：5〜6秒に 60° → 30° と寝かせると、6.5秒の窓でピッチ角の変化が 30°。変化する前の窓では 0°', () => {
    const tilt = (t: number) => gravityAt(60 - 30 * Math.min(1, Math.max(0, t - 5)))
    const features = extractAll(measure(8, { accel: tilt }))
    // 6.5秒の窓は [4.5, 6.5)。最初の 0.5秒は 60°、最後の 0.5秒は 30°
    assert.ok(Math.abs(at(features, 6.5).pitchChangeDeg - 30) < 0.5, `${at(features, 6.5).pitchChangeDeg}`)
    assert.ok(at(features, 4.5).pitchChangeDeg < 1e-9, `${at(features, 4.5).pitchChangeDeg}`)
  })
})

/**
 * [回転のくり返しの強さ]（Issue #120）
 * 手に持って腕を振ると、回転が 2歩ごと（約 0.9Hz）に同じ形をくり返す。もみ合いは不規則。
 * 0.9Hz は 2秒の窓に 2回分もないので、くり返しだけは 4秒の窓で見る。その窓の長さも確かめる
 */
describe('MotionFeatureExtractor：回転のくり返しの強さ（#120）', () => {
  /** 1つの軸の回転を、正弦波で振る（腕の振り） */
  const swing = (hz: number, amplitude: number) => (t: number) => ({ x: amplitude * Math.sin(2 * Math.PI * hz * t), y: 0, z: 0 })

  it('0.9Hz で腕を振る回転は、くり返しの強さが 0.9 以上', () => {
    const f = at(extractAll(measure(8, { rotation: swing(0.9, 150) })), 6)
    assert.ok(f.gyroRepeat >= 0.9, `${f.gyroRepeat}`)
  })

  it('探す範囲（0.5〜3Hz）の外の、ゆっくりした回転（0.2Hz）は低い', () => {
    const f = at(extractAll(measure(8, { rotation: swing(0.2, 150) })), 6)
    assert.ok(f.gyroRepeat < 0.5, `${f.gyroRepeat}`)
  })

  it('不規則な回転（値ごとに乱数）は低い', () => {
    const rng = createRng(7)
    const noise = () => ({ x: 150 * (2 * rng() - 1), y: 150 * (2 * rng() - 1), z: 150 * (2 * rng() - 1) })
    const f = at(extractAll(measure(8, { rotation: noise })), 6)
    assert.ok(f.gyroRepeat < 0.3, `${f.gyroRepeat}`)
  })

  it('4秒の窓で見る：腕を振り始めて 1秒では低く、4秒たつと高い（2秒の窓なら、1.5秒でもう高くなる）', () => {
    // 4秒までは静かに持ち、4秒から振る
    const rotation = (t: number) => (t < 4 ? ZERO : swing(0.9, 150)(t))
    const features = extractAll(measure(10, { rotation }))
    assert.ok(at(features, 5).gyroRepeat < 0.6, `${at(features, 5).gyroRepeat}`)
    assert.ok(at(features, 8).gyroRepeat >= 0.9, `${at(features, 8).gyroRepeat}`)
  })

  it('合成の「もみ合い」は低く、「手に持って腕を振って歩く」は高い', () => {
    const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
    const struggle = extractAll(synthesizeScenario('silentStruggle').motion).filter((f) => f.t >= 89 && f.t < 95)
    assert.ok(median(struggle.map((f) => f.gyroRepeat)) < 0.5, 'もみ合い')
    const swingWalk = extractAll(synthesizeScenario('swingWalk').motion).filter((f) => f.t >= 80)
    assert.ok(median(swingWalk.map((f) => f.gyroRepeat)) >= 0.9, '腕を振って歩く')
  })
})

describe('MotionFeatureExtractor：歩行のリズム', () => {
  for (const hz of [1.2, 1.8, 2.8, 3.3]) {
    it(`${hz}Hz で揺れると、リズムは ${hz}Hz（±0.03）、はっきりさは 0.9 超`, () => {
      const f = at(extractAll(measure(5, { accel: bounce(hz, 2) })), 4)
      assert.ok(Math.abs(f.stepHz - hz) < 0.03, `${f.stepHz}`)
      assert.ok(f.stepStrength > 0.9, `${f.stepStrength}`)
    })
  }

  it('2倍の周期の山（2歩ずらしても同じ形）を選ばず、1歩の周期を選ぶ', () => {
    // 2.8Hz なら、1歩は 0.36秒、2歩は 0.71秒。どちらも探す範囲（0.29〜1秒）に入る
    const features = extractAll(measure(20, { accel: bounce(2.8, 2) }))
    for (const f of features) assert.ok(Math.abs(f.stepHz - 2.8) < 0.03, `${f.t}: ${f.stepHz}`)
  })

  /**
   * [ポケット・バッグの中で歩く]（#83）
   * 左右の足で揺れ方が違うと、1歩ぶんの山が低くなり、2歩ぶんの山のほうが高くなる。
   * 実機（2026-12-22）では、歩いている間のリズムが半分（約1歩/秒）や 0 に見え、「もみ合い」と判定された。
   * 1歩の揺れ（1.8Hz）に、2歩ぶんの揺れ（0.9Hz）を 7割の大きさで足した波で、1歩のリズムが求まることを担保する。
   */
  it('左右の足で揺れが違っても（2歩ぶんの山のほうが高い）、1歩のリズム（1.8Hz）を選ぶ', () => {
    const limp = (t: number) => {
      const g = gravityAt(60)
      const up = 2 * (Math.sin(2 * Math.PI * 1.8 * t) + 0.7 * Math.sin(Math.PI * 1.8 * t))
      return { x: g.x, y: g.y * (1 + up / G), z: g.z * (1 + up / G) }
    }
    const features = extractAll(measure(10, { accel: limp }))
    // 半分の位置の山は、2歩ぶんの揺れが重なって左右が非対称になるので、位置の求め方の誤差が少し大きい（最大 約0.06Hz）。
    // 歩く（1.2〜2.4Hz）か走る（2.4Hz 以上）かを分けるには十分
    for (const f of features) assert.ok(Math.abs(f.stepHz - 1.8) < 0.1, `${f.t}: ${f.stepHz}`)
  })

  it('1Hz より遅い揺れだけ（電車の横揺れ 約0.8Hz など）は、半分の位置に山がないので、歩行のリズムにしない', () => {
    const features = extractAll(measure(10, { accel: bounce(0.85, 1) }))
    for (const f of features) assert.equal(f.stepHz, 0, `${f.t}: ${f.stepHz}`)
  })
})

describe('MotionFeatureExtractor：センサーの周波数・届く間隔によらない（リスク R5）', () => {
  const walk = { accel: bounce(1.8, 2), rotation: (t: number) => ({ x: 0, y: 0, z: 15 * Math.sin(Math.PI * 1.8 * t) }) }
  const reference = at(extractAll(measure(6, { ...walk, hz: 60 })), 5)

  for (const spec of [{ hz: 50 }, { hz: 100 }, { hz: 60, jitter: 0.004 }]) {
    const label = spec.jitter ? `${spec.hz}Hz で、届く時刻が ±${spec.jitter * 1000}ms 揺らぐ` : `${spec.hz}Hz`
    it(`${label}でも、60Hz とほぼ同じ（リズム ±0.03Hz、ほかは ±3%）`, () => {
      const f = at(extractAll(measure(6, { ...walk, ...spec })), 5)
      assert.ok(Math.abs(f.stepHz - reference.stepHz) < 0.03, `${f.stepHz} / ${reference.stepHz}`)
      for (const key of ['accelMean', 'accelStd', 'jerkMax', 'gyroMean'] as const) {
        assert.ok(Math.abs(f[key] / reference[key] - 1) < 0.03, `${key}: ${f[key]} / ${reference[key]}`)
      }
    })
  }
})

describe('MotionFeatureExtractor：区切りと時刻', () => {
  it('窓が埋まる 2秒後から、0.5秒ごとに出る（2.0, 2.5, …）', () => {
    const features = extractAll(measure(4.01))
    assert.deepEqual(
      features.map((f) => f.t),
      [2, 2.5, 3, 3.5, 4],
    )
  })

  it('最初の値が 0.3秒なら、窓が埋まる 2.3秒より後の 0.5秒の倍数（2.5秒）から出る', () => {
    const features = extractAll(measure(3, { startSec: 0.3 }))
    assert.deepEqual(
      features.map((f) => f.t),
      [2.5, 3],
    )
  })

  it('時刻 T の窓は、T 以降の値が届くまで締めない（最後の値が 2.98秒なら 3.0秒の窓はまだ出さない）', () => {
    const features = extractAll(measure(3)) // 60Hz・3秒の最後の値は 179/60 = 2.983秒
    assert.deepEqual(
      features.map((f) => f.t),
      [2, 2.5],
    )
  })
})

describe('MotionFeatureExtractor：どんな動きでも NaN にならない', () => {
  it('止まっている状態から、急に不規則な大きな動き（もみ合い）になる窓でも、7つの特徴量がすべて有限の値', () => {
    // 自己相関の山がすべて負になる窓で、歩行のリズムが NaN になっていた（#56 で見つかった）。
    // NaN が1つ入ると、異常スコアと警戒レベルの計算が、そのあと全部壊れる
    // 合成シナリオ silentStruggle（85秒まで立ち止まり、そこからもみ合う）の 82〜90秒。85.5秒の窓で NaN になっていた
    const motion = synthesizeScenario('silentStruggle').motion.filter((m) => m.t >= 82 && m.t < 90)
    const features = extractAll(motion)
    assert.ok(features.some((f) => f.t === 85.5))
    for (const f of features) {
      const values = [f.accelMean, f.accelStd, f.jerkMax, f.stepHz, f.stepStrength, f.gyroMean, f.pitchChangeDeg]
      assert.ok(values.every(Number.isFinite), `t=${f.t}: ${JSON.stringify(f)}`)
    }
  })
})
