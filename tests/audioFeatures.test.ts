/**
 * 音の特徴量（src/core/audioFeatures.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - 性質が分かっている音（無音・正弦波・白色雑音）で、5つの特徴量が理論どおりの値になる
 *   （特徴量の定義と単位が正しい。無音でも NaN にならず、後の異常スコアの計算を壊さない）
 * - マイクから届くかたまりの長さが変わっても、結果がまったく同じ
 *   （機種やブラウザによって検知の結果が変わらない）
 * - 0.5秒ごとに、決まった時刻で特徴量が出る
 * - 合成データ（#7）で、異常の区間に想定どおりの向きに変わる：
 *   叫び声は大きく・高く、出だしでフラックスが跳ね、クラクションは大きいが低い
 *   （ここが崩れると、異常スコア #9・警戒レベル #10 のテストが意味を失う）
 * - 周りが騒がしい場所に移ると、SNR が約 10秒で 0 付近に戻る（騒がしさそのものを異常と見なし続けない）
 *
 * RSpec でいえば、前半が単体の仕様、後半の合成データのものが「シナリオを通した」結合寄りの仕様。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type AudioFeatures, AudioFeatureExtractor, toDb } from '../src/core/audioFeatures.ts'
import { createGaussian, createRng } from '../src/core/random.ts'
import { PlaybackSource } from '../src/sensors/PlaybackSource.ts'
import { synthesize, synthesizeScenario } from '../src/sensors/synthetic.ts'
import type { Recording } from '../src/sensors/SensorSource.ts'

const SAMPLE_RATE = 48000

/** 波形を一度に渡して、出てきた特徴量をすべて返す */
function extractAll(audio: Float32Array, sampleRate = SAMPLE_RATE): AudioFeatures[] {
  return new AudioFeatureExtractor(sampleRate).push(audio)
}

function sine(hz: number, amplitude: number, seconds: number): Float32Array {
  return Float32Array.from({ length: seconds * SAMPLE_RATE }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE))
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

describe('toDb', () => {
  it('振幅 1 は 0dB、半分は約 −6dB、0 は −∞ ではなく下限の −120dB', () => {
    assert.equal(toDb(1), 0)
    assert.ok(Math.abs(toDb(0.5) - -6.0206) < 1e-4)
    assert.equal(toDb(0), -120)
  })
})

describe('AudioFeatureExtractor：性質が分かっている音', () => {
  it('無音でも、どの特徴量も NaN・∞ にならない（大きさは下限、高さは 0）', () => {
    const [f] = extractAll(new Float32Array(SAMPLE_RATE))
    assert.equal(f.rmsDb, -120)
    assert.equal(f.centroidHz, 0)
    assert.equal(f.highRatio, 0)
    for (const value of Object.values(f)) assert.ok(Number.isFinite(value), JSON.stringify(f))
  })

  it('1000Hz の正弦波：大きさは 振幅/√2 の dB、重心は 1000Hz、2kHz より上はほぼない', () => {
    const f = extractAll(sine(1000, 0.5, 1))[1]
    assert.ok(Math.abs(f.rmsDb - toDb(0.5 / Math.SQRT2)) < 0.01, `${f.rmsDb}`)
    assert.ok(Math.abs(f.centroidHz - 1000) < 30, `${f.centroidHz}`)
    assert.ok(f.highRatio < 0.01, `${f.highRatio}`)
  })

  it('4000Hz の正弦波：重心は 4000Hz、エネルギーのほぼすべてが 2kHz より上', () => {
    const f = extractAll(sine(4000, 0.5, 1))[1]
    assert.ok(Math.abs(f.centroidHz - 4000) < 30, `${f.centroidHz}`)
    assert.ok(f.highRatio > 0.99, `${f.highRatio}`)
  })

  it('白色雑音（全周波数が同じ強さ）：重心は上限 24kHz の半分の約 12kHz、2kHz より上は約 22/24', () => {
    const gaussian = createGaussian(createRng(7))
    const noise = Float32Array.from({ length: SAMPLE_RATE }, () => 0.1 * gaussian())
    const f = extractAll(noise)[1]
    assert.ok(Math.abs(f.centroidHz - 12000) < 300, `${f.centroidHz}`)
    assert.ok(Math.abs(f.highRatio - 22 / 24) < 0.02, `${f.highRatio}`)
  })

  it('同じ大きさが続く音では、出だしの後はフラックスが小さい（0dB 前後かそれ以下）', () => {
    const features = extractAll(sine(1000, 0.5, 2))
    for (const f of features.slice(1)) assert.ok(f.fluxDb < 0, `${f.t}: ${f.fluxDb}`)
  })
})

describe('AudioFeatureExtractor：区切りと時刻', () => {
  // 8kHz・3秒の街の雑音。窓 2048 サンプルは 8kHz だと 0.256秒になるが、区切りの確認には十分
  const recording = synthesize([{ durationSec: 3, gait: 'still', sound: 'street' }], { sampleRate: 8000 })

  it('0.5秒ごとに、終わりの時刻 0.5, 1.0, …, 3.0 で出る', () => {
    const features = extractAll(recording.audio, 8000)
    assert.deepEqual(
      features.map((f) => f.t),
      [0.5, 1, 1.5, 2, 2.5, 3],
    )
  })

  it('かたまりの長さを変えて渡しても、一度に渡したときとまったく同じ結果になる', () => {
    const expected = extractAll(recording.audio, 8000)
    for (const sizes of [[1024], [100, 333, 4096], [7]]) {
      const extractor = new AudioFeatureExtractor(8000)
      const actual: AudioFeatures[] = []
      let i = 0
      for (let c = 0; i < recording.audio.length; c++) {
        const size = sizes[c % sizes.length]
        actual.push(...extractor.push(recording.audio.subarray(i, i + size)))
        i += size
      }
      assert.deepEqual(actual, expected, `かたまりの長さ ${sizes}`)
    }
  })

  it('0.5秒に満たない最後の端は、まだ出さない', () => {
    const features = extractAll(recording.audio.subarray(0, 8000 * 1.2), 8000)
    assert.deepEqual(
      features.map((f) => f.t),
      [0.5, 1],
    )
  })
})

describe('AudioFeatureExtractor：合成データのシナリオ', () => {
  /** PlaybackSource で流して特徴量を出す（実機・リプレイと同じ経路で、かたまりごとに渡す） */
  async function extractFromPlayback(recording: Recording): Promise<AudioFeatures[]> {
    const extractor = new AudioFeatureExtractor(recording.sampleRate)
    const features: AudioFeatures[] = []
    await new PlaybackSource('test', recording, { speed: Infinity }).start((e) => {
      if (e.kind === 'audio') features.push(...extractor.push(e.samples))
    })
    return features
  }

  // 叫び声は 70〜74秒、クラクションは 70〜72秒。48kHz で作る（叫び声の倍音 4.5kHz まで表すため）
  const scream = extractFromPlayback(synthesizeScenario('suddenRunAndScream'))
  const horn = extractFromPlayback(synthesizeScenario('hornWhileWalking'))

  it('街の雑音だけの間は、SNR が 3dB 未満・フラックスが 8dB 未満で落ち着いている', async () => {
    // 実際の値は SNR が最大 0.8dB、フラックスが最大 5.6dB（雑音のばらつき）。叫び声の出だしの 17.5dB とは十分離れている
    for (const f of between(await scream, 20, 70)) {
      assert.ok(Math.abs(f.snrDb) < 3, `${f.t}: snr ${f.snrDb}`)
      assert.ok(f.fluxDb < 8, `${f.t}: flux ${f.fluxDb}`)
    }
  })

  it('叫び声の出だし：大きさが 20dB 以上上がり、SNR が 20dB を超え、フラックスが 10dB を超える', async () => {
    const features = await scream
    const street = mean(between(features, 60, 70).map((f) => f.rmsDb))
    const onset = at(features, 70.5)
    assert.ok(onset.rmsDb > street + 20, `${onset.rmsDb} / ${street}`)
    assert.ok(onset.snrDb > 20, `${onset.snrDb}`)
    assert.ok(onset.fluxDb > 10, `${onset.fluxDb}`)
  })

  it('叫び声は街の雑音より「高い」：重心と 2kHz より上の割合が上がる', async () => {
    const features = await scream
    const street = between(features, 60, 70)
    const voice = between(features, 71, 73.5)
    assert.ok(mean(voice.map((f) => f.centroidHz)) > mean(street.map((f) => f.centroidHz)) + 200)
    assert.ok(mean(voice.map((f) => f.highRatio)) > mean(street.map((f) => f.highRatio)) + 0.03)
  })

  it('クラクションは叫び声と同じくらい大きいが、低い：重心は叫び声の半分未満、2kHz より上はほぼない', async () => {
    const hornVoice = between(await horn, 71, 72)
    const screamVoice = between(await scream, 71, 73.5)
    assert.ok(mean(hornVoice.map((f) => f.rmsDb)) > mean(screamVoice.map((f) => f.rmsDb)) - 3)
    assert.ok(mean(hornVoice.map((f) => f.centroidHz)) < 0.5 * mean(screamVoice.map((f) => f.centroidHz)))
    assert.ok(mean(hornVoice.map((f) => f.highRatio)) < 0.02)
  })

  it('叫び声が止むと、1秒以内に SNR が 3dB 未満に戻る', async () => {
    for (const f of between(await scream, 75, 90)) assert.ok(Math.abs(f.snrDb) < 3, `${f.t}: ${f.snrDb}`)
  })

  it('騒がしい場所に移ると、SNR は最初は高いが、約10秒で 0 付近に戻る（騒がしさに慣れる）', () => {
    // 静か（マイクの雑音だけ、約 −54dB）→ 街の雑音（約 −34dB）。8kHz で十分
    const recording = synthesize(
      [
        { durationSec: 12, gait: 'still', sound: 'quiet' },
        { durationSec: 15, gait: 'still', sound: 'street' },
      ],
      { sampleRate: 8000 },
    )
    const features = extractAll(recording.audio, 8000)
    assert.ok(at(features, 12.5).snrDb > 15, `${at(features, 12.5).snrDb}`)
    assert.ok(Math.abs(at(features, 27).snrDb) < 3, `${at(features, 27).snrDb}`)
  })
})
