/**
 * 件数を均す（経験ベイズ推定。ポアソン・ガンマモデル）（#149・ADR-008）。
 *
 * [なぜ均すか]
 * ひったくりは、1つの区で 8年に 0〜数十件。たまたま1件あっただけの区を「危ない」と決めつけないため、
 * 「県全体の傾向」と「その区の記録」を、記録の多さに応じて混ぜ合わせた値を使う。
 * beginner-drive-route の事故の均し方（backend/src/saferoute/core/accident_risk.py）と同じ式。
 *
 * [計算のしかた]
 *   エリア i の件数 n_i は、そのエリアの「起こりやすさ」λ_i に比例して起こる（ポアソン分布）。
 *   λ_i はエリアごとにばらつき、そのばらつきをガンマ分布（形 a、率 b）で表す。
 *     1. 全体の件数の平均と分散から a, b を求める（積率法。fitGammaPrior）
 *     2. エリア i の推定値 = (n_i + a) / (E_i + b)（posteriorRate）
 *        E_i は「機会の量」。ここでは「何年分 × 時間帯の時間数」。
 *        記録が少ないほど、全体の平均 a / b に近づく。
 */

/** 起こりやすさのばらつき（ガンマ分布）。平均は shape / rate */
export interface GammaPrior {
  shape: number
  rate: number
}

export function priorMean(prior: GammaPrior): number {
  return prior.shape / prior.rate
}

/**
 * 全体の件数から、ガンマ分布の形 a と率 b を積率法で求める。
 *   平均 m = Σn / ΣE
 *   ばらつき v = Σ[(n_i − m E_i)² − m E_i] / ΣE_i²（ポアソン分布のぶんの揺れを差し引く）
 *   b = m / v、a = m × b
 * v が 0 以下（エリアごとの差がポアソンの揺れより小さい）なら、差はないとみなし、すべてを平均 m にする。
 * 件数が 0 なら、平均も 0（どこも起きていない）とする
 */
export function fitGammaPrior(items: readonly { count: number; exposure: number }[]): GammaPrior {
  // reduce は、配列を1つの値にたたむ。Ruby の items.sum { |i| i.count }
  const totalCount = items.reduce((sum, i) => sum + i.count, 0)
  const totalExposure = items.reduce((sum, i) => sum + i.exposure, 0)
  if (totalExposure <= 0) throw new Error('機会の量が 0 なので、均す前提を求められない')
  // 件数が 0 なら、均した値はどこも 0 にする（shape 0）。率は大きくして、記録に引っぱられないようにする
  if (totalCount === 0) return { shape: 0, rate: 1e9 }
  const mean = totalCount / totalExposure
  const spread =
    items.reduce((sum, i) => sum + (i.count - mean * i.exposure) ** 2 - mean * i.exposure, 0) /
    items.reduce((sum, i) => sum + i.exposure * i.exposure, 0)
  if (spread <= 0) return { shape: mean * 1e9, rate: 1e9 }
  const rate = mean / spread
  return { shape: mean * rate, rate }
}

/** エリア1つの起こりやすさ（1あたりの機会の量に対する件数）の推定値。記録が少ないほど全体の平均に近づく */
export function posteriorRate(count: number, exposure: number, prior: GammaPrior): number {
  return (count + prior.shape) / (exposure + prior.rate)
}
