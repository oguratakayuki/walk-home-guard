/**
 * 音の特徴量（src/core/audioFeatures.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - 性質が分かっている音（無音・正弦波・白色雑音）で、5つの特徴量が理論どおりの値になる
 *   （特徴量の定義と単位が正しい。無音でも NaN にならず、後の異常スコアの計算を壊さない）
 * - マイクから届くかたまりの長さが変わっても、結果がまったく同じ
 *   （機種やブラウザによって検知の結果が変わらない）
 * - 0.5秒ごとに、決まった時刻で特徴量が出る
 * - 周りが騒がしい場所に移ると、SNR が約 10秒で 0 付近に戻る（騒がしさそのものを異常と見なし続けない）
 *
 * 単体テスト：部品（AudioFeatureExtractor）を直接呼び、答えが分かっている入力で振る舞いを確かめる。
 * 叫び声・クラクションのような「機能として実現したいこと」は、結合テスト
 * tests/integration/audio-features.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type AudioFeatures, AudioFeatureExtractor, toDb } from '../../src/core/audioFeatures.ts'
import { createGaussian, createRng } from '../../src/core/random.ts'
import { synthesize } from '../../src/sensors/synthetic.ts'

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

describe('AudioFeatureExtractor：雑音の床（SNR の基準）', () => {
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

describe('AudioFeatureExtractor：デジタルの無音（音が途切れた間。#14）', () => {
  /**
   * 実機で AudioContext が止められると、detect が途切れた分を 0 で埋める（src/sensors/audioAlign.ts）。
   * 0 の区間を「とても静かな音」として扱うと、雑音の床が −120dB に下がり、フラックスの比べる相手も 0 になって、
   * 音が戻った瞬間に「急に大きな音がした」とみなしてしまう。0 の区間は「データなし」として扱うことを確かめる
   */
  const street = (seconds: number) =>
    synthesize([{ durationSec: seconds, gait: 'still', sound: 'street' }], { sampleRate: 8000, seed: seconds }).audio

  it('街の雑音 → 4.5秒の途切れ（すべて 0）→ 街の雑音、で、戻った直後も SNR・フラックスが跳ね上がらない', () => {
    const before = street(12)
    const gap = new Float32Array(4.5 * 8000)
    const after = street(6)
    const audio = new Float32Array(before.length + gap.length + after.length)
    audio.set(before)
    audio.set(gap, before.length)
    audio.set(after, before.length + gap.length)
    const features = extractAll(audio, 8000)
    // 戻った直後（17秒・17.5秒）も、途切れる前（11.5秒）と同じくらい
    const reference = at(features, 11.5)
    for (const t of [17, 17.5]) {
      const f = at(features, t)
      assert.ok(Math.abs(f.snrDb - reference.snrDb) < 3, `t=${t} snrDb=${f.snrDb}（前 ${reference.snrDb}）`)
      assert.ok(f.fluxDb < reference.fluxDb + 3, `t=${t} fluxDb=${f.fluxDb}（前 ${reference.fluxDb}）`)
    }
  })

  it('最初から無音でも、SNR は 0dB（床がまだないので、その値を床とする）', () => {
    const [f] = extractAll(new Float32Array(SAMPLE_RATE))
    assert.equal(f.snrDb, 0)
  })
})
