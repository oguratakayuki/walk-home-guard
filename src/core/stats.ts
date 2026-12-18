/**
 * 統計の部品：平均・共分散の逐次計算（Welford 法）、連立方程式、マハラノビス距離、χ² 分布。
 *
 * 異常スコア（anomaly.ts）の土台。どれも特徴量の意味を知らない、ただの数の計算にしている。
 * 式は docs/05-math.md の 3。
 *
 * 作り方（#41 の Spike）：関数・クラスの形と説明（JSDoc）、テストは Claude が書いた。
 * 中身はローカル LLM（qwen3.6:27b）が書き、Claude がレビューして直した
 * （χ² 分布の連分数の不具合の修正と、RunningStats の書き直し。docs/pm/spike-41-local-llm.md）。
 */

/**
 * Lanczos 近似による対数ガンマ関数 ln Γ(z)。
 * χ² 分布の正規化定数や不完全ガンマ関数の計算で使う。
 */
function lnGamma(z: number): number {
  // 反射公式 Γ(z)Γ(1-z)=π/sin(πz) を使い、引数を 0.5 以上に持ち上げる（数値安定性のため）
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - lnGamma(1 - z)
  z -= 1
  // Lanczos の係数（g=7）
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7
  ]
  let x = c[0]
  for (let i = 1; i < c.length; i++) {
    x += c[i] / (z + i)
  }
  const t = z + 7.5 // z + g + 0.5
  // Stirling の近似を Lanczos 補正で高精度化
  return 0.5 * Math.log(2 * Math.PI) + (z + 0.5) * Math.log(t) - t + Math.log(x)
}

export class RunningStats {
  readonly dimension: number
  private readonly maxCount: number
  private n = 0
  private readonly mu: number[]
  /** 共分散行列（n で割る版） */
  private readonly s: number[][]

  /**
   * @param dimension ベクトルの長さ（特徴量の数）
   * @param options.maxCount 件数の上限。既定は Infinity（忘れない）
   */
  constructor(dimension: number, options: { maxCount?: number } = {}) {
    this.dimension = dimension
    this.maxCount = options.maxCount ?? Infinity
    this.mu = new Array(dimension).fill(0)
    this.s = Array.from({ length: dimension }, () => new Array(dimension).fill(0))
  }

  /** 足した件数（maxCount で頭打ち） */
  get count(): number {
    return this.n
  }

  /** 1件足す。長さが dimension と違えば Error を投げる */
  push(x: ArrayLike<number>): void {
    if (x.length !== this.dimension) throw new Error(`長さが違う（${x.length}。${this.dimension} のはず）`)
    // n は足したあとの件数。maxCount に達したら増やさない（古い値を少しずつ忘れる）
    const n = Math.min(this.n + 1, this.maxCount)
    // d ← x − μ（更新前の平均との差）
    const d = Array.from({ length: this.dimension }, (_, i) => x[i] - this.mu[i])
    // μ ← μ + d / n
    for (let i = 0; i < this.dimension; i++) this.mu[i] += d[i] / n
    // S ← S + (d·dᵀ·(n − 1)/n − S) / n。差 d どうしの掛け算なので、値が大きくても桁落ちしにくい
    for (let i = 0; i < this.dimension; i++) {
      for (let j = 0; j < this.dimension; j++) {
        this.s[i][j] += ((d[i] * d[j] * (n - 1)) / n - this.s[i][j]) / n
      }
    }
    this.n = n
  }

  /** 平均。0件なら 0 のベクトル。呼び出し側が書き換えても中に影響しないよう、新しい配列で返す */
  mean(): number[] {
    return [...this.mu] // Ruby の dup
  }

  /** 共分散行列（n で割る版）。0件・1件なら 0 の行列。新しい配列で返す */
  covariance(): number[][] {
    return this.s.map((row) => [...row])
  }
}

/**
 * 連立方程式 A·x = b を解く（部分ピボット選択つきのガウスの消去法）。
 *
 * 逆行列を作らずに、マハラノビス距離の Σ⁻¹(x − μ) を求めるのに使う。
 * 各列で、残りの行のうち絶対値が最大の値を軸（ピボット）に選んでから消去する（0 や小さな値で割るのを避ける）。
 * 軸の絶対値が 1e-12 × （A の要素の絶対値の最大値）以下なら、解けない（特異）とみなして Error を投げる。
 * A と b は書き換えない。
 */
export function solveLinear(a: ArrayLike<ArrayLike<number>>, b: ArrayLike<number>): number[] {
  const n = a.length
  // 元の行列・ベクトルを書き換えないようコピーする
  const A = Array.from({ length: n }, (_, i) => Array.from(a[i]))
  const B = Array.from(b)

  // 特異判定の閾値計算用：A の要素の絶対値の最大値
  let maxAbs = 0
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const v = Math.abs(A[i][j])
      if (v > maxAbs) maxAbs = v
    }
  }
  const threshold = 1e-12 * maxAbs

  // 前進消去（部分ピボット選択）
  for (let j = 0; j < n; j++) {
    // ピボット探索：j 列のうち j 行以下の絶対値が最大の行を探す
    let pivotRow = j
    let maxVal = Math.abs(A[j][j])
    for (let i = j + 1; i < n; i++) {
      const v = Math.abs(A[i][j])
      if (v > maxVal) {
        maxVal = v
        pivotRow = i
      }
    }
    // 行交換（ピボットを対角線上に持ってくる）
    if (pivotRow !== j) {
      for (let k = 0; k < n; k++) {
        const tmp = A[j][k]; A[j][k] = A[pivotRow][k]; A[pivotRow][k] = tmp
      }
      const tmpB = B[j]; B[j] = B[pivotRow]; B[pivotRow] = tmpB
    }

    // 特異判定：軸が閾値以下なら解けないとみなす
    if (Math.abs(A[j][j]) <= threshold) {
      throw new Error('行列が特異です')
    }

    // 消去：j 行以下の j 列の要素を 0 にする
    for (let i = j + 1; i < n; i++) {
      const factor = A[i][j] / A[j][j]
      for (let k = j; k < n; k++) {
        A[i][k] -= factor * A[j][k]
      }
      B[i] -= factor * B[j]
    }
  }

  // 後退代入：上三角行列から x を求める
  const x = new Array(n)
  for (let i = n - 1; i >= 0; i--) {
    let sum = B[i]
    for (let j = i + 1; j < n; j++) {
      sum -= A[i][j] * x[j]
    }
    x[i] = sum / A[i][i]
  }
  return x
}

/**
 * 共分散行列を、逆行列が安定する形に直す（shrinkage）。
 *
 * - 対角以外（特徴量どうしの相関）を (1 − lambda) 倍に縮める
 * - 対角（分散）は、varianceFloor[i] を下回らないようにする（ずっと同じ値の特徴量で、分散が 0 になるのを防ぐ）
 * 新しい行列を返し、引数は書き換えない。
 */
export function shrinkCovariance(cov: ArrayLike<ArrayLike<number>>, lambda: number, varianceFloor: ArrayLike<number>): number[][] {
  const n = cov.length
  const result = Array.from({ length: n }, () => new Array(n).fill(0))
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      if (i === j) {
        // 対角要素（分散）は下限値でクリップする
        result[i][j] = Math.max(cov[i][j], varianceFloor[i])
      } else {
        // 非対角要素（共分散）を縮小する
        result[i][j] = cov[i][j] * (1 - lambda)
      }
    }
  }
  return result
}

/** マハラノビス距離の2乗：(x − μ)ᵀ Σ⁻¹ (x − μ)。Σ⁻¹ は作らず、solveLinear で Σ·y = x − μ を解いて求める */
export function mahalanobisSquared(x: ArrayLike<number>, mean: ArrayLike<number>, cov: ArrayLike<ArrayLike<number>>): number {
  // 平均からのずれベクトルを計算
  const diff = Array.from({ length: x.length }, (_, i) => x[i] - mean[i])
  // 連立方程式 Σ·y = diff を解くことで、Σ⁻¹·diff に相当する y を得る
  const y = solveLinear(cov, diff)
  // (x − μ)ᵀ y の内積がマハラノビス距離の2乗になる
  let sum = 0
  for (let i = 0; i < diff.length; i++) {
    sum += diff[i] * y[i]
  }
  return sum
}

/** 特徴量ごとの z スコア：(x_i − μ_i) / √Σ_ii。相関を考えない比較用 */
export function zScores(x: ArrayLike<number>, mean: ArrayLike<number>, cov: ArrayLike<ArrayLike<number>>): number[] {
  const n = x.length
  const result = new Array(n)
  for (let i = 0; i < n; i++) {
    // 対角要素が分散なので、平方根を取って標準偏差とする
    const std = Math.sqrt(cov[i][i])
    // 分散が 0 の場合は z スコアを 0 とする（実用上の安全策）
    result[i] = std === 0 ? 0 : (x[i] - mean[i]) / std
  }
  return result
}

/**
 * 自由度 k の χ² 分布の上側確率 P(X > x)。
 *
 * 正則化された上側不完全ガンマ関数 Q(k/2, x/2) で求める。
 * x < a + 1（a = k/2）なら下側の級数で P を求めて 1 − P、そうでなければ連分数で Q を直接求める
 * （どちらも収束が速い側を使う。Numerical Recipes の gammq と同じ考え方）。ln Γ は Lanczos の近似で求める。
 * x ≤ 0 なら 1 を返す。相対誤差 1e-10 程度まで計算する。
 */
export function chiSquareSurvival(x: number, k: number): number {
  if (x <= 0) return 1
  const a = k / 2
  const xx = x / 2

  // x < a + 1 の場合：下側不完全ガンマ関数 P(a, xx) を級数展開で計算し、1 - P で上側確率を得る
  if (xx < a + 1) {
    let sum = 1 / a
    let term = 1 / a
    // 級数の収束が十分になるまで項を足していく
    for (let n = 1; n < 300; n++) {
      term *= xx / (a + n)
      sum += term
      if (Math.abs(term) < Math.abs(sum) * 1e-12) break
    }
    // P(a, xx) = exp(-xx + a*ln(xx) - lnΓ(a)) * sum
    const p = Math.exp(-xx + a * Math.log(xx) - lnGamma(a)) * sum
    return 1 - p
  } else {
    // x >= a + 1 の場合：上側不完全ガンマ関数 Q(a, xx) を連分数展開で直接計算する（収束が速い）
    let b = xx + 1 - a
    let c = 1e30
    let d = 1 / b
    let h = d
    for (let i = 1; i < 300; i++) {
      const an = -i * (i - a)
      b += 2
      d = an * d + b
      if (Math.abs(d) < 1e-30) d = 1e-30
      d = 1 / d
      c = b + an / c
      if (Math.abs(c) < 1e-30) c = 1e-30
      const delta = d * c
      h *= delta
      if (Math.abs(delta - 1) < 1e-12) break
    }
    return Math.exp(-xx + a * Math.log(xx) - lnGamma(a)) * h
  }
}

/**
 * 自由度 k の χ² 分布で、下側確率が p になる値（p 点）。chiSquareSurvival(x, k) = 1 − p となる x。
 * 0 < p < 1 以外なら Error を投げる。二分法で、x の誤差 1e-9 以下まで求める。
 */
export function chiSquareQuantile(p: number, k: number): number {
  if (p <= 0 || p >= 1) throw new Error('p は 0 より大きく 1 より小さくなければなりません')
  const target = 1 - p // 上側確率の目標値

  let low = 0
  let high = 1
  // 二分法の上限を動的に探す（χ² 分布は右裾が長いので、survival(high) <= target になるまで拡大）
  while (chiSquareSurvival(high, k) > target) {
    high *= 2
    if (high > 1e7) break // 安全策：無限ループ防止
  }

  // 二分法で解を絞り込む
  while (high - low > 1e-9) {
    const mid = (low + high) / 2
    if (chiSquareSurvival(mid, k) > target) {
      low = mid // 上側確率が大きい → x が小さいので右に移動
    } else {
      high = mid // 上側確率が小さい → x が大きいので左に移動
    }
  }
  return (low + high) / 2
}
