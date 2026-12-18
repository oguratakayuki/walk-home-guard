/**
 * 【結合テスト】機能5：動きの特徴量（docs/01-features.md）
 *
 * [実現したい機能]
 * 揺れの大きさ・急な加速・歩くリズムを、0.5秒ごとに数値にする。その数値で、
 * - 普通に歩いている間は、歩くリズム（1秒に約1.8歩）が安定して取れ、急な加速は出ない
 * - 急に走り出すと、0.5秒後には揺れと急な加速が跳ね上がり、2秒後にはリズムが走るリズム（約2.8歩）に変わる
 * - 立ち止まると、2秒以内にリズムが 0（歩いていない）になる
 * - スマホの機種によってセンサーの周波数（50・60・100Hz）が違っても、ほぼ同じ数値になる（リスク R5）
 *
 * [このファイルが担保すること]
 * 合成シナリオ（#7）を、実機・リプレイと同じ経路（PlaybackSource → MotionFeatureExtractor）で
 * 流したときに、上の4つが成り立つ。
 * ここが崩れると、異常スコア（#9）と警戒レベル（#10）の結合テストが意味を失う。
 * 「歩いている」の判定（stepHz > 0）は、深夜に見守りを提案する機能（#35）でも使う。
 *
 * 個々の部品の振る舞い（正弦波でのリズム、坂でのジャークなど）は、単体テスト
 * tests/unit/motionFeatures.test.ts で確かめる。RSpec でいえば feature spec にあたる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type MotionFeatures, MotionFeatureExtractor } from '../../src/core/motionFeatures.ts'
import { PlaybackSource } from '../../src/sensors/PlaybackSource.ts'
import type { Recording } from '../../src/sensors/SensorSource.ts'
import { type SyntheticOptions, synthesize, synthesizeScenario } from '../../src/sensors/synthetic.ts'

/** PlaybackSource で流して特徴量を出す（実機・リプレイと同じ経路で、1件ずつ渡す） */
async function extractFromPlayback(recording: Recording): Promise<MotionFeatures[]> {
  const extractor = new MotionFeatureExtractor()
  const features: MotionFeatures[] = []
  await new PlaybackSource('test', recording, { speed: Infinity }).start((e) => {
    if (e.kind === 'motion') features.push(...extractor.push(e))
  })
  return features
}

/** 時刻 t（窓の終わり）の特徴量 */
function at(features: MotionFeatures[], t: number): MotionFeatures {
  const found = features.find((f) => Math.abs(f.t - t) < 1e-9)
  assert.ok(found, `t=${t} の特徴量がない`)
  return found
}

/** 時刻が [from, to] の範囲の特徴量 */
function between(features: MotionFeatures[], from: number, to: number): MotionFeatures[] {
  return features.filter((f) => f.t >= from && f.t <= to)
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

// 動きだけを見るので、音は 8kHz で軽く作る。走り出すのは 70秒
const options: SyntheticOptions = { sampleRate: 8000 }
const runScenario = extractFromPlayback(synthesizeScenario('suddenRunAndScream', options))

describe('機能5：動きの特徴量 — 普通に歩いている間', () => {
  it('リズムは 1.8Hz（±0.05）で安定し、はっきりさは 0.9 超。ジャークは 40 m/s³ 未満', async () => {
    // 実際の値は、リズム 1.78〜1.83Hz、はっきりさ 0.94 以上、ジャーク最大 33.5
    for (const f of between(await runScenario, 20, 70)) {
      assert.ok(Math.abs(f.stepHz - 1.8) < 0.05, `${f.t}: ${f.stepHz}`)
      assert.ok(f.stepStrength > 0.9, `${f.t}: ${f.stepStrength}`)
      assert.ok(f.jerkMax < 40, `${f.t}: ${f.jerkMax}`)
    }
  })
})

describe('機能5：動きの特徴量 — 急に走り出す', () => {
  it('0.5秒後：ジャークが歩くときの 3倍、揺れ（標準偏差）が 1.5倍を超える', async () => {
    const features = await runScenario
    const walk = between(features, 20, 70)
    const onset = at(features, 70.5)
    assert.ok(onset.jerkMax > 3 * Math.max(...walk.map((f) => f.jerkMax)), `${onset.jerkMax}`)
    assert.ok(onset.accelStd > 1.5 * mean(walk.map((f) => f.accelStd)), `${onset.accelStd}`)
  })

  it('2秒後（窓がすべて走る区間になる）：リズムが 2.8Hz（±0.05）に変わる', async () => {
    const f = at(await runScenario, 72)
    assert.ok(Math.abs(f.stepHz - 2.8) < 0.05, `${f.stepHz}`)
  })

  it('走っている間：揺れと回転の速さが、歩くときの 3倍を超える', async () => {
    const features = await runScenario
    const walk = between(features, 20, 70)
    const run = between(features, 72, 90)
    for (const key of ['accelStd', 'gyroMean'] as const) {
      const ratio = mean(run.map((f) => f[key])) / mean(walk.map((f) => f[key]))
      assert.ok(ratio > 3, `${key}: ${ratio}`)
    }
    for (const f of run) assert.ok(Math.abs(f.stepHz - 2.8) < 0.05, `${f.t}: ${f.stepHz}`)
  })
})

describe('機能5：動きの特徴量 — 立ち止まる', () => {
  it('30秒歩いて止まると、2秒以内にリズムが 0（歩いていない）になり、揺れも消える', async () => {
    const recording = synthesize(
      [
        { durationSec: 30, gait: 'walk', sound: 'street' },
        { durationSec: 10, gait: 'still', sound: 'quiet' },
      ],
      options,
    )
    for (const f of between(await extractFromPlayback(recording), 32, 40)) {
      assert.equal(f.stepHz, 0, `${f.t}`)
      assert.ok(f.accelStd < 0.1, `${f.t}: ${f.accelStd}`)
    }
  })
})

describe('機能5：動きの特徴量 — センサーの周波数が機種で違っても、同じ数値になる（リスク R5）', () => {
  for (const hz of [50, 100]) {
    it(`${hz}Hz でも、歩く・走る区間の平均が 60Hz と 10% 以内、リズムは 0.03Hz 以内`, async () => {
      const reference = await runScenario
      const features = await extractFromPlayback(synthesizeScenario('suddenRunAndScream', { ...options, motionRateHz: hz }))
      for (const [from, to] of [
        [20, 70],
        [72, 90],
      ]) {
        // ピッチ角の変化は、どちらの区間も 1〜2° の小さな揺らぎなので、割合では比べない
        for (const key of ['accelMean', 'accelStd', 'jerkMax', 'gyroMean'] as const) {
          const expected = mean(between(reference, from, to).map((f) => f[key]))
          const actual = mean(between(features, from, to).map((f) => f[key]))
          assert.ok(Math.abs(actual / expected - 1) < 0.1, `${from}〜${to}秒 ${key}: ${actual} / ${expected}`)
        }
        const expectedStep = mean(between(reference, from, to).map((f) => f.stepHz))
        const actualStep = mean(between(features, from, to).map((f) => f.stepHz))
        assert.ok(Math.abs(actualStep - expectedStep) < 0.03, `${from}〜${to}秒 stepHz: ${actualStep} / ${expectedStep}`)
      }
    })
  }
})
