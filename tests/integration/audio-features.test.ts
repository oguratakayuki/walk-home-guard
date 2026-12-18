/**
 * 【結合テスト】機能4：音の特徴量（docs/01-features.md）
 *
 * [実現したい機能]
 * 音の大きさ・高さの偏り・急な変化を、0.5秒ごとに数値にする。その数値で、
 * - 叫び声は「急に・大きく・高い」音として、普段の街の雑音と区別できる
 * - クラクションは、叫び声と同じくらい大きくても「低い」音として、叫び声と区別できる
 * - 音が止めば、数値はすぐ普段に戻る（異常を引きずらない）
 *
 * [このファイルが担保すること]
 * 合成シナリオ（#7）を、実機・リプレイと同じ経路（PlaybackSource → AudioFeatureExtractor）で、
 * かたまりごとに流したときに、上の3つが成り立つ。
 * ここが崩れると、異常スコア（#9）と警戒レベル（#10）の結合テストが意味を失う。
 *
 * 個々の部品の振る舞い（FFT の正しさ、正弦波での重心など）は、単体テスト
 * tests/unit/fft.test.ts・tests/unit/audioFeatures.test.ts で確かめる。
 * RSpec でいえば feature spec にあたる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type AudioFeatures, AudioFeatureExtractor } from '../../src/core/audioFeatures.ts'
import { PlaybackSource } from '../../src/sensors/PlaybackSource.ts'
import type { Recording } from '../../src/sensors/SensorSource.ts'
import { synthesizeScenario } from '../../src/sensors/synthetic.ts'

/** PlaybackSource で流して特徴量を出す（実機・リプレイと同じ経路で、かたまりごとに渡す） */
async function extractFromPlayback(recording: Recording): Promise<AudioFeatures[]> {
  const extractor = new AudioFeatureExtractor(recording.sampleRate)
  const features: AudioFeatures[] = []
  await new PlaybackSource('test', recording, { speed: Infinity }).start((e) => {
    if (e.kind === 'audio') features.push(...extractor.push(e.samples))
  })
  return features
}

/** 時刻 t（まとまりの終わり）の特徴量 */
function at(features: AudioFeatures[], t: number): AudioFeatures {
  const found = features.find((f) => Math.abs(f.t - t) < 1e-9)
  assert.ok(found, `t=${t} の特徴量がない`)
  return found
}

/** 時刻が [from, to] の範囲の特徴量 */
function between(features: AudioFeatures[], from: number, to: number): AudioFeatures[] {
  return features.filter((f) => f.t >= from && f.t <= to)
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

// 叫び声は 70〜74秒、クラクションは 70〜72秒。48kHz で作る（叫び声の倍音 4.5kHz まで表すため）
const scream = extractFromPlayback(synthesizeScenario('suddenRunAndScream'))
const horn = extractFromPlayback(synthesizeScenario('hornWhileWalking'))

describe('機能4：音の特徴量 — 普段の街の雑音', () => {
  it('街の雑音だけの間は、SNR が 3dB 未満・フラックスが 8dB 未満で落ち着いている', async () => {
    // 実際の値は SNR が最大 0.8dB、フラックスが最大 5.6dB（雑音のばらつき）。叫び声の出だしの 17.5dB とは十分離れている
    for (const f of between(await scream, 20, 70)) {
      assert.ok(Math.abs(f.snrDb) < 3, `${f.t}: snr ${f.snrDb}`)
      assert.ok(f.fluxDb < 8, `${f.t}: flux ${f.fluxDb}`)
    }
  })
})

describe('機能4：音の特徴量 — 叫び声を「急に・大きく・高い」音として捉える', () => {
  it('出だし：大きさが 20dB 以上上がり、SNR が 20dB を超え、フラックスが 10dB を超える', async () => {
    const features = await scream
    const street = mean(between(features, 60, 70).map((f) => f.rmsDb))
    const onset = at(features, 70.5)
    assert.ok(onset.rmsDb > street + 20, `${onset.rmsDb} / ${street}`)
    assert.ok(onset.snrDb > 20, `${onset.snrDb}`)
    assert.ok(onset.fluxDb > 10, `${onset.fluxDb}`)
  })

  it('街の雑音より「高い」：重心と 2kHz より上の割合が上がる', async () => {
    const features = await scream
    const street = between(features, 60, 70)
    const voice = between(features, 71, 73.5)
    assert.ok(mean(voice.map((f) => f.centroidHz)) > mean(street.map((f) => f.centroidHz)) + 200)
    assert.ok(mean(voice.map((f) => f.highRatio)) > mean(street.map((f) => f.highRatio)) + 0.03)
  })

  it('止むと、1秒以内に SNR が 3dB 未満に戻る', async () => {
    for (const f of between(await scream, 75, 90)) assert.ok(Math.abs(f.snrDb) < 3, `${f.t}: ${f.snrDb}`)
  })
})

describe('機能4：音の特徴量 — クラクションを叫び声と区別する', () => {
  it('叫び声と同じくらい大きいが、低い：重心は叫び声の半分未満、2kHz より上はほぼない', async () => {
    const hornVoice = between(await horn, 71, 72)
    const screamVoice = between(await scream, 71, 73.5)
    assert.ok(mean(hornVoice.map((f) => f.rmsDb)) > mean(screamVoice.map((f) => f.rmsDb)) - 3)
    assert.ok(mean(hornVoice.map((f) => f.centroidHz)) < 0.5 * mean(screamVoice.map((f) => f.centroidHz)))
    assert.ok(mean(hornVoice.map((f) => f.highRatio)) < 0.02)
  })
})
