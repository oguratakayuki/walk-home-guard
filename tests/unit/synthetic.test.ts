/**
 * 合成データ（src/sensors/synthetic.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - 同じ種なら、まったく同じデータになる（検知のテストが毎回同じ結果になる前提）
 * - 音のサンプル数・動きのサンプル数・時刻が、指定した長さと周波数のとおりになる
 *   （サンプリング周波数を変えてもよい。機種によって加速度センサーの周波数が違うため。リスク R5）
 * - 異常の区間の正解ラベルが、区間の並びのとおりに付く（反応の速さの評価に使う）
 * - 区間の種類によって、信号が想定どおりの向きに変わる
 *   （叫び声・クラクションは街の雑音より大きい、叫び声は高い音が多い、走ると揺れが大きい）。
 *   ここが崩れると、後の特徴量・異常スコアのテストが、合成データのせいで意味を失う
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { MotionSample } from '../../src/core/signals.ts'
import { type Segment, synthesize, synthesizeScenario } from '../../src/sensors/synthetic.ts'

// テストを速くするため、音は 8kHz にする（叫び声の倍音は最大 4.5kHz なので、8kHz だと一部が表せない。
// 高い音の割合を見るテストだけは 48kHz で作る）
const FAST = { sampleRate: 8000 }

/** 音の区間 [startSec, endSec) の RMS（音の大きさ） */
function rms(audio: Float32Array, sampleRate: number, startSec: number, endSec: number): number {
  const part = audio.subarray(Math.round(startSec * sampleRate), Math.round(endSec * sampleRate))
  return Math.sqrt(part.reduce((sum, v) => sum + v * v, 0) / part.length)
}

/** 動きの区間 [startSec, endSec) の、加速度の大きさ（ノルム）の標準偏差 */
function accelNormStd(motion: MotionSample[], startSec: number, endSec: number): number {
  const norms = motion
    .filter((s) => s.t >= startSec && s.t < endSec)
    .map(({ accel: a }) => Math.hypot(a.x, a.y, a.z))
  const mean = norms.reduce((a, b) => a + b, 0) / norms.length
  return Math.sqrt(norms.reduce((sum, v) => sum + (v - mean) ** 2, 0) / norms.length)
}

/**
 * ゼロ交差率：隣り合うサンプルで符号が変わった割合。高い音ほど波の上下が速いので大きくなる。
 * 周波数の特徴量（スペクトル重心）は #6 で作るので、ここでは FFT を使わない簡単な目安で確かめる
 */
function zeroCrossingRate(audio: Float32Array, sampleRate: number, startSec: number, endSec: number): number {
  const part = audio.subarray(Math.round(startSec * sampleRate), Math.round(endSec * sampleRate))
  let crossings = 0
  for (let i = 1; i < part.length; i++) if (part[i - 1] * part[i] < 0) crossings += 1
  return crossings / part.length
}

describe('synthesize：形と再現性', () => {
  const segments: Segment[] = [
    { durationSec: 2, gait: 'walk', sound: 'street' },
    { durationSec: 1, gait: 'run', sound: 'scream', label: 'x' },
  ]

  it('同じ種なら同じデータ、違う種なら違うデータになる', () => {
    const a = synthesize(segments, { ...FAST, seed: 5 })
    const b = synthesize(segments, { ...FAST, seed: 5 })
    const c = synthesize(segments, { ...FAST, seed: 6 })
    assert.deepEqual(a, b)
    assert.notDeepEqual(a.audio, c.audio)
  })

  it('音のサンプル数は 長さ × サンプリング周波数、値は -1〜1 に収まる', () => {
    const r = synthesize(segments, FAST)
    assert.equal(r.durationSec, 3)
    assert.equal(r.audio.length, 3 * 8000)
    assert.ok(r.audio.every((v) => v >= -1 && v <= 1))
  })

  for (const rate of [50, 60, 100]) {
    it(`加速度センサーが ${rate}Hz なら、${rate}件/秒の等間隔で、時刻は 0 から始まる`, () => {
      const { motion } = synthesize(segments, { ...FAST, motionRateHz: rate })
      assert.equal(motion.length, 3 * rate)
      assert.equal(motion[0].t, 0)
      for (let i = 1; i < motion.length; i++) {
        assert.ok(Math.abs(motion[i].t - motion[i - 1].t - 1 / rate) < 1e-9)
      }
    })
  }
})

describe('synthesize：正解ラベル', () => {
  it('同じ名前が続く区間は1つのラベルにまとめる', () => {
    const { labels } = synthesizeScenario('suddenRunAndScream', FAST)
    assert.deepEqual(labels, [{ name: 'runAndScream', startSec: 70, endSec: 90 }])
  })

  it('異常のないシナリオにはラベルが付かない', () => {
    for (const name of ['normalWalk', 'hornWhileWalking', 'quietRun'] as const) {
      assert.deepEqual(synthesizeScenario(name, FAST).labels, [], name)
    }
  })

  it('名前が同じでも、間に別の区間があれば別のラベルにする', () => {
    const { labels } = synthesize(
      [
        { durationSec: 1, gait: 'walk', sound: 'street', label: 'a' },
        { durationSec: 1, gait: 'walk', sound: 'street' },
        { durationSec: 1, gait: 'walk', sound: 'street', label: 'a' },
      ],
      FAST,
    )
    assert.deepEqual(labels, [
      { name: 'a', startSec: 0, endSec: 1 },
      { name: 'a', startSec: 2, endSec: 3 },
    ])
  })
})

describe('synthesize：区間の種類による信号の変化', () => {
  const r = synthesizeScenario('suddenRunAndScream', FAST)
  const horn = synthesizeScenario('hornWhileWalking', FAST)

  it('叫び声とクラクションは、街の雑音より 10 倍以上（20dB 以上）大きい', () => {
    const street = rms(r.audio, r.sampleRate, 60, 70)
    assert.ok(rms(r.audio, r.sampleRate, 70.1, 73.9) > 10 * street)
    assert.ok(rms(horn.audio, horn.sampleRate, 70.1, 71.9) > 10 * street)
  })

  it('叫び声は、クラクションより高い音が多い（ゼロ交差率が高い）', () => {
    // 倍音（最大 4.5kHz）を表せるよう、この比較だけは 48kHz で作る
    const scream = synthesize([{ durationSec: 1, gait: 'walk', sound: 'scream' }])
    const hornOnly = synthesize([{ durationSec: 1, gait: 'walk', sound: 'horn' }])
    assert.ok(zeroCrossingRate(scream.audio, 48000, 0.1, 0.9) > 1.5 * zeroCrossingRate(hornOnly.audio, 48000, 0.1, 0.9))
  })

  it('走ると、歩くときより加速度の揺れ（ノルムの標準偏差）が 2 倍以上大きい', () => {
    assert.ok(accelNormStd(r.motion, 75, 90) > 2 * accelNormStd(r.motion, 50, 70))
  })

  it('止まっているときは、加速度のノルムがほぼ重力（9.81 m/s²）で、揺れが小さい', () => {
    const { motion } = synthesize([{ durationSec: 5, gait: 'still', sound: 'quiet' }], FAST)
    const norms = motion.map(({ accel: a }) => Math.hypot(a.x, a.y, a.z))
    const mean = norms.reduce((a, b) => a + b, 0) / norms.length
    assert.ok(Math.abs(mean - 9.81) < 0.05, `平均 ${mean}`)
    assert.ok(accelNormStd(motion, 0, 5) < 0.1)
  })
})
