/**
 * 窓関数と FFT（src/core/fft.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - 自作の FFT が、定義どおりの離散フーリエ変換（DFT）と同じ結果を出す
 *   （高速化の工夫＝ビット反転の並べ替えとバタフライ演算に、間違いがない）
 * - 周波数が分かっている正弦波を入れると、その周波数に山が立ち、山の高さが振幅になる
 *   （音の特徴量の「どの周波数に・どれだけ」の単位が正しい）
 * - Hann 窓が、両端 0・中央 1・半分ずつ重ねると一定、という性質を持つ
 *   （窓をずらしながら使っても、場所によって音を大きく・小さく数えない）
 * - 2 のべき乗でない長さは、黙って間違った結果を返さず、エラーにする
 *
 * FFT の間違いは「それらしい数値が出るが、少しずれている」形で現れやすく、画面を見ても気づけない。
 * そのため、遅いが確実な定義どおりの計算と、1つずつ比べる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { fft, hannWindow, magnitudeSpectrum } from '../../src/core/fft.ts'
import { createGaussian, createRng } from '../../src/core/random.ts'

/** 定義どおりの DFT：X[k] = Σ x[n]·e^(−2πi·kn/N)。N² 回の計算をするので遅いが、間違えようがない */
function naiveDft(re: Float64Array, im: Float64Array): { re: Float64Array; im: Float64Array } {
  const n = re.length
  const outRe = new Float64Array(n)
  const outIm = new Float64Array(n)
  for (let k = 0; k < n; k++) {
    for (let t = 0; t < n; t++) {
      const angle = (-2 * Math.PI * k * t) / n
      outRe[k] += re[t] * Math.cos(angle) - im[t] * Math.sin(angle)
      outIm[k] += re[t] * Math.sin(angle) + im[t] * Math.cos(angle)
    }
  }
  return { re: outRe, im: outIm }
}

/** 振幅 amplitude・周波数 hz の正弦波を、n サンプル作る */
function sine(hz: number, amplitude: number, sampleRate: number, n: number): Float64Array {
  return Float64Array.from({ length: n }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / sampleRate))
}

/** 配列の中で、いちばん大きい値の位置。Ruby の each_with_index.max_by { |v, _| v }.last */
function argmax(values: Float64Array): number {
  let best = 0
  for (let i = 1; i < values.length; i++) if (values[i] > values[best]) best = i
  return best
}

describe('hannWindow', () => {
  const n = 2048
  const w = hannWindow(n)

  it('両端（先頭）は 0、中央は 1、左右対称', () => {
    assert.equal(w[0], 0)
    assert.ok(Math.abs(w[n / 2] - 1) < 1e-12)
    for (let i = 1; i < n / 2; i++) assert.ok(Math.abs(w[i] - w[n - i]) < 1e-12)
  })

  it('半分ずつずらして重ねると、どの位置でも合計がちょうど 1 になる（音を場所によって偏って数えない）', () => {
    for (let i = 0; i < n / 2; i++) assert.ok(Math.abs(w[i] + w[i + n / 2] - 1) < 1e-12)
  })
})

describe('fft', () => {
  it('乱数の複素数列で、定義どおりの DFT と一致する（長さ 1〜256）', () => {
    const gaussian = createGaussian(createRng(3))
    for (const n of [1, 2, 4, 8, 64, 256]) {
      const re = Float64Array.from({ length: n }, gaussian)
      const im = Float64Array.from({ length: n }, gaussian)
      const expected = naiveDft(re, im)
      fft(re, im)
      for (let k = 0; k < n; k++) {
        assert.ok(Math.abs(re[k] - expected.re[k]) < 1e-9, `n=${n} k=${k}`)
        assert.ok(Math.abs(im[k] - expected.im[k]) < 1e-9, `n=${n} k=${k}`)
      }
    }
  })

  it('2 のべき乗でない長さ・re と im の長さの違いは、エラーにする', () => {
    for (const n of [0, 3, 6, 1000]) {
      assert.throws(() => fft(new Float64Array(n), new Float64Array(n)), /2 のべき乗/)
    }
    assert.throws(() => fft(new Float64Array(4), new Float64Array(8)), /長さが違う/)
  })
})

describe('magnitudeSpectrum', () => {
  const sampleRate = 48000
  const n = 2048
  const hann = hannWindow(n)
  /** k 番目の値が表す周波数の間隔（Hz）。48000 / 2048 ≈ 23.4Hz */
  const binHz = sampleRate / n

  it('ちょうど k 番目の周波数の正弦波なら、k 番目に、振幅と同じ高さの山が立つ', () => {
    const k = 100 // 約 2344Hz
    const spectrum = magnitudeSpectrum(sine(k * binHz, 0.5, sampleRate, n), hann)
    assert.equal(spectrum.length, n / 2 + 1)
    assert.equal(argmax(spectrum), k)
    assert.ok(Math.abs(spectrum[k] - 0.5) < 1e-9, `${spectrum[k]}`)
  })

  it('間の周波数（1000Hz は 42.7 番目）でも、いちばん近い番号に山が立ち、高さは振幅の 8 割以上', () => {
    // Hann 窓では、周波数が番号のちょうど中間にあると、山の高さが最大で約 15% 下がる（スカロップ損失）
    const spectrum = magnitudeSpectrum(sine(1000, 0.5, sampleRate, n), hann)
    assert.equal(argmax(spectrum), Math.round(1000 / binHz))
    assert.ok(spectrum[argmax(spectrum)] > 0.4)
  })

  it('一定の値（直流）は、0 番目（0Hz）にその値が出る', () => {
    const spectrum = magnitudeSpectrum(new Float64Array(n).fill(0.3), hann)
    assert.ok(Math.abs(spectrum[0] - 0.3) < 1e-9)
    assert.ok(spectrum.slice(2).every((v) => v < 1e-9))
  })
})
