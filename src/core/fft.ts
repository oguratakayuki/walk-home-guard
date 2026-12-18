/**
 * 窓関数と FFT（高速フーリエ変換）。
 *
 * 音の波形（時間ごとの値）を、周波数ごとの強さ（スペクトル）に変換する。
 * 「高い音が多い」「急に音色が変わった」を数値にするための土台。
 *
 * ライブラリを使わず自作するのは、使う形が「長さ 2048 の実数の波形を1つ変換する」だけで、
 * 50行ほどで書けるため（依存を増やさない。docs/04-libraries.md）。
 * 計算の中身は docs/05-math.md の 1。
 */

/**
 * Hann 窓（周期版）：w[n] = 0.5 × (1 − cos(2πn / N))。
 *
 * 波形を窓の長さで切り出すと、両端で信号が急に切れて、本当はない周波数が現れる（スペクトル漏れ）。
 * 両端を 0 に近づける重みをかけて、それを抑える。
 * 窓をずらしながら重ねて使う（STFT）ので、対称版（N−1 で割る）ではなく周期版にする。
 * 周期版は、半分ずつ重ねて足すとちょうど一定（1）になる。
 */
export function hannWindow(size: number): Float64Array {
  const hann = new Float64Array(size)
  for (let n = 0; n < size; n++) hann[n] = 0.5 * (1 - Math.cos((2 * Math.PI * n) / size))
  return hann
}

/** 長さ n の FFT で使う回転因子（cos・sin の表）。同じ n で何度も使うので、作ったものを覚えておく */
const twiddleCache = new Map<number, { cos: Float64Array; sin: Float64Array }>()

function twiddles(n: number): { cos: Float64Array; sin: Float64Array } {
  // Ruby の @cache[n] ||= ... と同じ形。Map#get が undefined なら作って登録する
  let table = twiddleCache.get(n)
  if (!table) {
    const cos = new Float64Array(n / 2)
    const sin = new Float64Array(n / 2)
    for (let k = 0; k < n / 2; k++) {
      cos[k] = Math.cos((2 * Math.PI * k) / n)
      sin[k] = -Math.sin((2 * Math.PI * k) / n)
    }
    table = { cos, sin }
    twiddleCache.set(n, table)
  }
  return table
}

/**
 * FFT（radix-2、Cooley–Tukey）。複素数の列 (re, im) を、その場で周波数の列に置き換える。
 *
 * X[k] = Σ x[n] · e^(−2πi·kn/N)。そのまま計算すると N² 回の掛け算が要るが、
 * 偶数番目と奇数番目に分けることを繰り返して、N·log₂N 回に減らす。N = 2048 なら約 186 倍速い。
 *
 * 長さは 2 のべき乗に限る（音の窓の長さは自分で決められるので、困らない）。
 */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length
  if (im.length !== n) throw new Error(`re と im の長さが違う（${n} と ${im.length}）`)
  // 2 のべき乗なら、2進数で 1 が1つだけなので n & (n − 1) が 0 になる
  if (n === 0 || (n & (n - 1)) !== 0) throw new Error(`長さは 2 のべき乗にする（${n}）`)

  // 1. ビット反転の順に並べ替える。分割を繰り返した最後の並び順を、先に作っておく
  // i を 1 ずつ増やすのに合わせて、j には「i のビットを左右反転した数」を持たせる。
  // j を作るには、上の桁から 1 を足す（立っているビットを下ろしながら、最初の 0 のビットを立てる）
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      // i 番目と j 番目を入れ替える（Ruby の a, b = b, a）
      const tRe = re[i]
      re[i] = re[j]
      re[j] = tRe
      const tIm = im[i]
      im[i] = im[j]
      im[j] = tIm
    }
  }

  // 2. バタフライ演算：長さ 2 → 4 → … → n の順に、半分ずつの結果を組み合わせる
  const { cos, sin } = twiddles(n)
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1
    const step = n / size // 回転因子の表を、何個おきに使うか
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < half; k++) {
        const wRe = cos[k * step]
        const wIm = sin[k * step]
        const a = start + k
        const b = a + half
        // 後ろ半分に回転因子 w を掛ける（複素数の掛け算）
        const tRe = re[b] * wRe - im[b] * wIm
        const tIm = re[b] * wIm + im[b] * wRe
        re[b] = re[a] - tRe
        im[b] = im[a] - tIm
        re[a] += tRe
        im[a] += tIm
      }
    }
  }
}

/**
 * 実数の波形 1 窓分に窓関数をかけて FFT し、振幅スペクトルを返す。
 *
 * 返す配列の長さは N/2 + 1（0Hz からサンプリング周波数の半分まで）。実数の波形の FFT は
 * 左右対称になるので、後ろ半分は要らない。k 番目の周波数は k × sampleRate / N（Hz）。
 *
 * 値は「その周波数の正弦波の振幅」になるよう、窓の重みの合計で割って 2 倍している
 * （振幅 0.5 の正弦波なら、その周波数で約 0.5）。音の大きさの単位をそろえるため。
 */
export function magnitudeSpectrum(frame: ArrayLike<number>, weights: Float64Array): Float64Array {
  const n = weights.length
  if (frame.length !== n) throw new Error(`窓の長さ（${n}）と波形の長さ（${frame.length}）が違う`)
  const re = new Float64Array(n)
  const im = new Float64Array(n)
  let weightSum = 0
  for (let i = 0; i < n; i++) {
    re[i] = frame[i] * weights[i]
    weightSum += weights[i]
  }
  fft(re, im)

  const magnitude = new Float64Array(n / 2 + 1)
  for (let k = 0; k <= n / 2; k++) {
    // 0Hz と、ちょうど半分の周波数は、対になる相手がいないので 2 倍しない
    const scale = k === 0 || k === n / 2 ? 1 : 2
    magnitude[k] = (scale * Math.hypot(re[k], im[k])) / weightSum
  }
  return magnitude
}
