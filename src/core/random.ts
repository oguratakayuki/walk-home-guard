/**
 * 種（seed）を固定できる乱数。
 *
 * 合成データは、テストで毎回同じ結果になってほしい。Math.random() は種を指定できないので、
 * 小さな疑似乱数生成器（mulberry32）を自前で持つ。
 * Ruby でいえば Random.new(seed) にあたる。
 */

/** 0 以上 1 未満の一様乱数を返す関数 */
export type Rng = () => number

/**
 * mulberry32：32ビットの状態を1つだけ持つ、短くて速い疑似乱数生成器。
 * 暗号用には使えないが、合成データのばらつきには十分。
 *
 * `>>> 0` や `Math.imul` は、JavaScript の数値（64ビット浮動小数点）を
 * 32ビットの整数として計算させるための書き方。
 */
export function createRng(seed: number): Rng {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * 平均 0・標準偏差 1 の正規乱数を返す関数を作る（Box–Muller 法）。
 *
 * 一様乱数 u1, u2 から、√(-2 ln u1) · cos(2π u2) を計算すると、正規分布に従う値になる。
 * センサーの雑音は、正規分布で近似するのが一般的なので、これを使う。
 */
export function createGaussian(rng: Rng): () => number {
  return () => {
    // u1 が 0 だと log(0) = -∞ になるので、0 を避ける
    const u1 = 1 - rng()
    const u2 = rng()
    return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2)
  }
}
