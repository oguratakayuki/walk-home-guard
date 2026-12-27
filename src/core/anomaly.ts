/**
 * 異常スコア。0.5秒ごとの特徴ベクトルが、「普段の状態」からどれだけ外れているかを1つの数値にする。
 *
 * 流れ：
 * 1. 最初の 60秒（キャリブレーション）は、普段の状態として平均と共分散を覚えるだけ
 * 2. そのあとは、マハラノビス距離の2乗 d² を求め、χ² 分布の上側確率（普段ならどれくらい珍しいか）を出す
 * 3. d² が閾値より低い（普段どおり）ときは、すぐに普段の状態を少しずつ更新する。
 *    高い値は、すぐには覚えず、learnDelaySec 秒（既定 30秒）遅らせてから覚える（#91）
 *
 * #56 で足したこと：
 * - 覚えるかどうかを、呼ぶ側が決められる（push の learn）。パイプラインは、歩いている間だけ覚える。
 *   キャリブレーションも「覚えた件数」で数えるので、立ち止まっている間は延びる
 * - 「上側だけ」を異常とみなせる（options.upperOnly）。普段より小さい値は、平均に切り詰めてから d² を求める。
 *   立ち止まる・静かになるのは危険の向きではないため
 *
 * #91 で足したこと：外れた値も、遅らせて覚える
 * - それまでは、外れた値は覚えない決まりだった。そのため、バスを降りて新しい場所を歩く・スマホをポケットに入れるなど、
 *   「普段」そのものが変わると、いつまでも追いつけなかった（実機の記録 2026-12-23 で、降りて歩いた 110秒のうち
 *   覚え直せたのは 19.5秒だけ。Lv.2 が 111秒続いた）
 * - 遅らせる間（30秒）に、つかまれる・叫ぶなどの短い出来事は警戒レベルが先に上がる。
 *   30秒を超えて同じ状態が続けば、それが新しい「普段」になる（PM の案、2026-12-23）
 * - 覚えるのは、歩いている間（learn が true）の値だけなのは今までどおり。立ち止まってからのもみ合いは覚えない
 *
 * 式と、パラメータを選んだ理由は docs/05-math.md の 3。
 */
import { chiSquareQuantile, chiSquareSurvival, mahalanobisSquared, RunningStats, shrinkCovariance, zScores } from './stats.ts'

export interface AnomalyOptions {
  /** キャリブレーションの長さ（秒）。既定 60 */
  calibrationSec?: number
  /**
   * 「普段ならめったに出ない」とみなす下側確率。既定 0.999（普段なら 0.1% しか出ない値）。
   * この p 点を超えている間は、普段の状態を更新しない
   */
  thresholdP?: number
  /** 相関を縮める割合（shrinkage）。既定 0.05 */
  shrinkage?: number
  /**
   * 特徴量のまとまり（例：音・動き）。まとまりごとにも d² を出す（警戒レベルで「音と動きの両方」を見るため）。
   * 既定はなし
   */
  groups?: readonly FeatureGroup[]
  /** 特徴量ごとの分散の下限。ずっと同じ値の特徴量で、分散が 0 になって割り算が壊れるのを防ぐ */
  varianceFloor: ArrayLike<number>
  /**
   * 特徴量ごとに、上側（普段より大きい）だけを異常とみなすか。true の特徴量は、普段より小さければ
   * 平均と同じとみなす。既定はすべて false（両側）
   */
  upperOnly?: ArrayLike<boolean>
  /** push を呼ぶ間隔（秒）。キャリブレーションの件数（calibrationSec ÷ この値）を決める。既定 0.5 */
  tickSec?: number
  /**
   * 普段の状態を覚える件数の上限。既定 600（0.5秒ごとなら 5分）。
   * これを超えると古い値を少しずつ忘れ、歩く場所や時間で「普段」が変わっても追いつく
   */
  maxCount?: number
  /**
   * 閾値を超えた値を、何秒遅らせて普段の状態に入れるか。既定 30（#91）。
   * Infinity にすると、外れた値は覚えない（#91 より前の決まり）
   */
  learnDelaySec?: number
}

export interface FeatureGroup {
  name: string
  /** 特徴ベクトルの中の位置 */
  indices: readonly number[]
}

export interface GroupScore {
  name: string
  /** このまとまりの特徴量だけで求めたマハラノビス距離の2乗 */
  d2: number
  /** このまとまりの閾値（自由度 = まとまりの特徴量の数の χ² 分布の thresholdP 点） */
  threshold: number
}

export interface AnomalyResult {
  /** 特徴ベクトルの時刻（秒） */
  t: number
  /** キャリブレーション中か。中なら d² は 0、上側確率は 1 */
  calibrating: boolean
  /**
   * キャリブレーションの残り（秒）。終わっていれば 0。覚えるのは learn が true の間（パイプラインでは歩いている間）だけなので、
   * 立ち止まっている間は減らない。見守り画面（#15）に「残り約 n秒」と出す
   */
  calibrationLeftSec: number
  /** マハラノビス距離の2乗 */
  d2: number
  /** 普段の状態なら、これ以上の d² が出る確率（χ² 分布の上側確率）。小さいほど珍しい */
  pValue: number
  /** 閾値（χ² 分布の thresholdP 点） */
  threshold: number
  /** 特徴量ごとの z スコア（相関を考えない比較用。どの特徴量がずれたかを見るのにも使う） */
  z: number[]
  /**
   * この値で、すぐに普段の状態を更新したか（閾値を超えている間と、learn が false のときは false）。
   * 閾値を超えた値は、learnDelaySec 秒あとに覚える（その分は lateLearned に出る）
   */
  baselineUpdated: boolean
  /** この呼び出しで、遅らせていた外れた値を何件覚えたか（#91） */
  lateLearned: number
  /** まとまりごとの d²（options.groups の順）。キャリブレーション中は d² が 0 */
  groups: GroupScore[]
}

export class AnomalyScorer {
  private readonly dimension: number
  /** キャリブレーションで覚える件数 */
  private readonly calibrationCount: number
  /** push を呼ぶ間隔（秒）。キャリブレーションの残りを秒にするのに使う */
  private readonly tickSec: number
  private readonly upperOnly: boolean[]
  private readonly shrinkage: number
  private readonly varianceFloor: number[]
  private readonly threshold: number
  private readonly baseline: RunningStats
  private readonly groups: readonly FeatureGroup[]
  private readonly groupThresholds: number[]
  /** これまでに覚えた件数（上限で頭打ちにならない。キャリブレーションの終わりを決めるのに使う） */
  private learnedCount = 0
  private readonly learnDelaySec: number
  /** 覚えるのを遅らせている、外れた値（古い順）。Ruby なら Array を shift で使うキュー */
  private readonly delayed: { t: number; x: number[] }[] = []

  constructor(dimension: number, options: AnomalyOptions) {
    if (options.varianceFloor.length !== dimension) throw new Error(`分散の下限の数（${options.varianceFloor.length}）が特徴量の数（${dimension}）と違う`)
    this.dimension = dimension
    this.tickSec = options.tickSec ?? 0.5
    this.calibrationCount = Math.round((options.calibrationSec ?? 60) / this.tickSec)
    this.upperOnly = options.upperOnly ? Array.from(options.upperOnly) : new Array(dimension).fill(false)
    if (this.upperOnly.length !== dimension) throw new Error(`upperOnly の数（${this.upperOnly.length}）が特徴量の数（${dimension}）と違う`)
    this.shrinkage = options.shrinkage ?? 0.05
    this.varianceFloor = Array.from(options.varianceFloor)
    // 自由度は特徴量の数。特徴量が正規分布に近ければ、d² は自由度 k の χ² 分布に従う
    const thresholdP = options.thresholdP ?? 0.999
    this.threshold = chiSquareQuantile(thresholdP, dimension)
    this.groups = options.groups ?? []
    this.groupThresholds = this.groups.map((g) => chiSquareQuantile(thresholdP, g.indices.length))
    this.learnDelaySec = options.learnDelaySec ?? 30
    this.baseline = new RunningStats(dimension, { maxCount: options.maxCount ?? 600 })
  }

  /**
   * 時刻 t の特徴ベクトル x を渡し、異常スコアを返す。
   * learn が false なら、普段の状態として覚えない（キャリブレーション中なら、その分キャリブレーションが延びる）
   */
  push(t: number, x: ArrayLike<number>, learn = true): AnomalyResult {
    if (this.learnedCount < this.calibrationCount) {
      if (learn) {
        this.baseline.push(x)
        this.learnedCount += 1
      }
      return {
        t,
        calibrating: true,
        calibrationLeftSec: (this.calibrationCount - this.learnedCount) * this.tickSec,
        d2: 0,
        pValue: 1,
        threshold: this.threshold,
        z: new Array(this.dimension).fill(0),
        baselineUpdated: learn,
        lateLearned: 0,
        groups: this.groups.map((g, i) => ({ name: g.name, d2: 0, threshold: this.groupThresholds[i] })),
      }
    }

    const mean = this.baseline.mean()
    const cov = shrinkCovariance(this.baseline.covariance(), this.shrinkage, this.varianceFloor)
    // 上側だけを見る特徴量は、普段より小さければ平均に切り詰める（そのずれを 0 にする）
    const scored = Array.from(x, (v, i) => (this.upperOnly[i] ? Math.max(v, mean[i]) : v))
    const d2 = mahalanobisSquared(scored, mean, cov)
    // 閾値を超えている間は更新しない（ベースラインを汚さない）。覚えるのは、切り詰める前の値
    const baselineUpdated = learn && d2 <= this.threshold
    if (baselineUpdated) {
      this.baseline.push(x)
      this.learnedCount += 1
    } else if (learn && Number.isFinite(this.learnDelaySec)) {
      // 外れた値は、すぐには覚えず、遅らせる（#91）。Array.from で写す（呼んだ側が配列を使い回しても変わらないように）
      this.delayed.push({ t, x: Array.from(x) })
    }
    const lateLearned = this.learnDelayed(t)
    return {
      t,
      calibrating: false,
      calibrationLeftSec: 0,
      d2,
      pValue: chiSquareSurvival(d2, this.dimension),
      threshold: this.threshold,
      // z スコアは、切り詰める前の値で求める（解析ビューで、どの特徴量がどちらにずれたかを見るため）
      z: zScores(x, mean, cov),
      baselineUpdated,
      lateLearned,
      // まとまりごとの d²：平均と共分散から、そのまとまりの行・列だけを取り出して求める。
      // 「音だけを見たら珍しいか」を、動きのばらつきに引っ張られずに測れる
      groups: this.groups.map((g, i) => ({
        name: g.name,
        d2: mahalanobisSquared(
          pick(scored, g.indices),
          pick(mean, g.indices),
          g.indices.map((r) => pick(cov[r], g.indices)),
        ),
        threshold: this.groupThresholds[i],
      })),
    }
  }

  /**
   * 時刻 t から見て learnDelaySec 秒以上前の、遅らせていた外れた値を、普段の状態に入れる。入れた件数を返す。
   * その間に歩くのをやめていても入れる（遅らせる前に、歩いている間の値だと決まっているため）
   */
  private learnDelayed(t: number): number {
    let count = 0
    while (this.delayed.length > 0 && t - this.delayed[0].t >= this.learnDelaySec) {
      this.baseline.push(this.delayed.shift()!.x)
      this.learnedCount += 1
      count += 1
    }
    return count
  }
}

/** 配列から、indices の位置の値だけを取り出す。Ruby の values_at */
function pick(values: ArrayLike<number>, indices: readonly number[]): number[] {
  return indices.map((i) => values[i])
}
