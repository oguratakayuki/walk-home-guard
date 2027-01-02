/**
 * 机などに置いたスマホを見分ける（#147）。①（体の動き）・②（移動手段）とは別の判定。
 *
 * 置いたスマホは、揺れも回転もほぼ 0 になる。そのままでも、歩行のリズムの探し方が雑音を拾い、
 * 0.5秒だけ「歩く」と出ることがある（12/23 19:53 の記録。揺れ 0.01 m/s² 前後で、71分のうち約 19分）。
 * その「歩く」で普段の状態を覚え（キャリブレーションも終わり）、直近 2分に歩いたことにもなるので、
 * 置いたスマホに物が当たると、机の上の「いつも」から大きく外れて Lv.2 になった（2回・44.5秒）。
 *
 * | 状態 | 入る | 出る |
 * |------|------|------|
 * | 置いてある | 揺れ 0.03 m/s² 未満・回転 0.5度/秒 未満が 30秒続く | 揺れか回転が、それを超えたまま exitSec 秒続く |
 *
 * 出るのに少し続くのを待つのは、置いたスマホに物が当たった 2〜3秒で、置いてある状態を抜けないため。
 * 抜けても、置いてある間の「歩く」は数えていないので、直近 2分に歩いていなければ上がらない（pipeline.ts・risePolicy.ts）。
 * 手に取って持ち歩けば、揺れは続くので出る。
 * 数字の根拠は docs/05-math.md の 4「机に置いたスマホ」。
 */
import type { MotionFeatures } from './motionFeatures.ts'

export interface PlacementOptions {
  /** 置いてあるとみなす揺れ（加速度の標準偏差、m/s²）の上限。既定 0.03 */
  maxAccelStd?: number
  /** 置いてあるとみなす回転（度/秒）の上限。既定 0.5 */
  maxGyro?: number
  /** 静かなまま、これだけ続いたら置いてあるとみなす（秒）。既定 30 */
  enterSec?: number
  /** 置いてある状態から、動いたままこれだけ続いたら出る（秒）。既定 5 */
  exitSec?: number
}

export class PlacementTracker {
  private readonly maxAccelStd: number
  private readonly maxGyro: number
  private readonly enterSec: number
  private readonly exitSec: number
  /** 静かな時間の始まり。動いていれば null */
  private quietSince: number | null = null
  /** 動いている時間の始まり。静かなら null */
  private movingSince: number | null = null
  private placed = false

  constructor(options: PlacementOptions = {}) {
    this.maxAccelStd = options.maxAccelStd ?? 0.03
    this.maxGyro = options.maxGyro ?? 0.5
    this.enterSec = options.enterSec ?? 30
    this.exitSec = options.exitSec ?? 5
  }

  /** 0.5秒ごとの動きの特徴量を渡し、今、置いてあるかを返す */
  push(m: MotionFeatures): boolean {
    const quiet = m.accelStd < this.maxAccelStd && m.gyroMean < this.maxGyro
    if (quiet) {
      // ??= は「null なら入れる」。Ruby の ||= に近い（0 を上書きしない点だけ違う）
      this.quietSince ??= m.t
      this.movingSince = null
      if (m.t - this.quietSince >= this.enterSec) this.placed = true
    } else {
      this.quietSince = null
      this.movingSince ??= m.t
      if (m.t - this.movingSince >= this.exitSec) this.placed = false
    }
    return this.placed
  }
}
