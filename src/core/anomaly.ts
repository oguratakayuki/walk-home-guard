/**
 * 異常スコア。0.5秒ごとの特徴ベクトルが、「普段の状態」からどれだけ外れているかを1つの数値にする。
 *
 * 流れ：
 * 1. 最初の 60秒（キャリブレーション）は、普段の状態として平均と共分散を覚えるだけ
 * 2. そのあとは、マハラノビス距離の2乗 d² を求め、χ² 分布の上側確率（普段ならどれくらい珍しいか）を出す
 * 3. d² が閾値より低い（普段どおり）ときだけ、普段の状態を少しずつ更新する。
 *    高い間は更新を止める（異常な状態を「普段」として覚えてしまわないように）
 *
 * #56 で足したこと：
 * - 覚えるかどうかを、呼ぶ側が決められる（push の learn）。パイプラインは、歩いている間だけ覚える。
 *   キャリブレーションも「覚えた件数」で数えるので、立ち止まっている間は延びる
 * - 「上側だけ」を異常とみなせる（options.upperOnly）。普段より小さい値は、平均に切り詰めてから d² を求める。
 *   立ち止まる・静かになるのは危険の向きではないため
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
  /** マハラノビス距離の2乗 */
  d2: number
  /** 普段の状態なら、これ以上の d² が出る確率（χ² 分布の上側確率）。小さいほど珍しい */
  pValue: number
  /** 閾値（χ² 分布の thresholdP 点） */
  threshold: number
  /** 特徴量ごとの z スコア（相関を考えない比較用。どの特徴量がずれたかを見るのにも使う） */
  z: number[]
  /** この値で、普段の状態を更新したか（閾値を超えている間と、learn が false のときは false） */
  baselineUpdated: boolean
  /** まとまりごとの d²（options.groups の順）。キャリブレーション中は d² が 0 */
  groups: GroupScore[]
}

export class AnomalyScorer {
  private readonly dimension: number
  /** キャリブレーションで覚える件数 */
  private readonly calibrationCount: number
  private readonly upperOnly: boolean[]
  private readonly shrinkage: number
  private readonly varianceFloor: number[]
  private readonly threshold: number
  private readonly baseline: RunningStats
  private readonly groups: readonly FeatureGroup[]
  private readonly groupThresholds: number[]
  /** これまでに覚えた件数（上限で頭打ちにならない。キャリブレーションの終わりを決めるのに使う） */
  private learnedCount = 0

  constructor(dimension: number, options: AnomalyOptions) {
    if (options.varianceFloor.length !== dimension) throw new Error(`分散の下限の数（${options.varianceFloor.length}）が特徴量の数（${dimension}）と違う`)
    this.dimension = dimension
    this.calibrationCount = Math.round((options.calibrationSec ?? 60) / (options.tickSec ?? 0.5))
    this.upperOnly = options.upperOnly ? Array.from(options.upperOnly) : new Array(dimension).fill(false)
    if (this.upperOnly.length !== dimension) throw new Error(`upperOnly の数（${this.upperOnly.length}）が特徴量の数（${dimension}）と違う`)
    this.shrinkage = options.shrinkage ?? 0.05
    this.varianceFloor = Array.from(options.varianceFloor)
    // 自由度は特徴量の数。特徴量が正規分布に近ければ、d² は自由度 k の χ² 分布に従う
    const thresholdP = options.thresholdP ?? 0.999
    this.threshold = chiSquareQuantile(thresholdP, dimension)
    this.groups = options.groups ?? []
    this.groupThresholds = this.groups.map((g) => chiSquareQuantile(thresholdP, g.indices.length))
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
        d2: 0,
        pValue: 1,
        threshold: this.threshold,
        z: new Array(this.dimension).fill(0),
        baselineUpdated: learn,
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
    }
    return {
      t,
      calibrating: false,
      d2,
      pValue: chiSquareSurvival(d2, this.dimension),
      threshold: this.threshold,
      // z スコアは、切り詰める前の値で求める（解析ビューで、どの特徴量がどちらにずれたかを見るため）
      z: zScores(x, mean, cov),
      baselineUpdated,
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
}

/** 配列から、indices の位置の値だけを取り出す。Ruby の values_at */
function pick(values: ArrayLike<number>, indices: readonly number[]): number[] {
  return indices.map((i) => values[i])
}
