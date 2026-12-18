/**
 * 警戒レベルの状態機械。0.5秒ごとの異常スコアから、Lv.0〜2 を決める。
 *
 * | レベル | 画面で起きること（機能7・8） | 上がる条件 |
 * |--------|------------------------------|------------|
 * | Lv.0   | 見守り中                     | —          |
 * | Lv.1   | 控えめな通知音とバイブ       | ならしたスコアが閾値を 1.5秒続けて超えた |
 * | Lv.2   | 通話風の音声と、画面の点滅   | さらに閾値の 3倍を 1.5秒続けて超え、直近 3秒に音と動きの両方が閾値を超えた |
 *
 * 誤検知を抑える工夫（docs/05-math.md の 4）：
 * - スコアを対数にしてから、指数移動平均でならす（単発の物音で上げない。巨大な値に引っ張られて下がらない、を防ぐ）
 * - 続けて超えたときだけ上げる（持続時間）
 * - 上げる閾値と下げる閾値を分ける（ヒステリシス。境目で行き来しない）
 * - 「誤検知なので解除」のあとは、その出来事が収まるか 30秒たつまで上げない（クールダウン）
 * - Lv.2 は音と動きの両方を条件にする（急に走っただけ・大きな音だけで、周りに聞こえる演出をしない）
 */
import type { AnomalyResult } from './anomaly.ts'

export type AlertLevel = 0 | 1 | 2

export interface AlertOptions {
  /** 指数移動平均の重み。既定 0.3（0.5秒ごとなら時定数 約1.4秒） */
  alpha?: number
  /** 上げるのに、続けて条件を満たす回数。既定 3（1.5秒） */
  riseCount?: number
  /** 下げるのに、続けて下回る回数。既定 6（3秒） */
  fallCount?: number
  /** Lv.1 に上げる、閾値に対する倍率。既定 1（閾値ちょうど） */
  lv1Ratio?: number
  /** Lv.2 に上げる、閾値に対する倍率。既定 3 */
  lv2Ratio?: number
  /** 下げる、閾値に対する倍率。既定 0.5（上げる倍率より低くして、行き来を防ぐ） */
  downRatio?: number
  /** 音と動きが「両方」超えたとみなす時間の幅（秒）。既定 3 */
  bothWindowSec?: number
  /** 解除のあと、上げない時間の上限（秒）。既定 30 */
  cooldownSec?: number
  /** まとまりの名前。既定 'audio' と 'motion'（featureVector.ts の FEATURE_GROUPS） */
  audioGroup?: string
  motionGroup?: string
}

export interface AlertState {
  t: number
  /** キャリブレーション中は null（画面には「周りの状態を覚えています」を出す） */
  level: AlertLevel | null
  /** 前の値からレベルが変わったか（画面・音の演出は、変わったときだけ動かす） */
  changed: boolean
  /** ならしたスコア：log10(d² / 閾値) の指数移動平均。0 が閾値ちょうど、1 が閾値の 10倍 */
  smoothed: number
  /** 直近 bothWindowSec 秒に、音・動きが、それぞれの閾値を超えたか */
  audioRecent: boolean
  motionRecent: boolean
  /** 解除のあとで、上げるのを止めている間か */
  suppressed: boolean
}

/**
 * log10(d² / 閾値) の上限。閾値の 100倍より大きな値は、100倍として扱う。
 * これがないと、閾値の 1000倍の物音が 0.5秒あっただけで、ならした値が閾値を超えてしまう
 */
const MAX_LOG_RATIO = 2
/** log10(d² / 閾値) の下限。d² が 0（キャリブレーション直後など）でも −∞ にしない */
const MIN_LOG_RATIO = -3

export class AlertLevelMachine {
  private readonly alpha: number
  private readonly riseCount: number
  private readonly fallCount: number
  private readonly lv1Log: number
  private readonly lv2Log: number
  private readonly downLog: number
  private readonly bothWindowSec: number
  private readonly cooldownSec: number
  private readonly audioGroup: string
  private readonly motionGroup: string

  private level: AlertLevel | null = null
  private smoothed: number | null = null
  // 条件を続けて満たした回数
  private lv1Streak = 0
  private lv2Streak = 0
  private fallStreak = 0
  // 音・動きが最後に閾値を超えた時刻
  private lastAudioOver = -Infinity
  private lastMotionOver = -Infinity
  /** 解除のあと、上げるのを止めている期限（この時刻まで）。収まれば期限より前に解ける */
  private suppressedUntil = -Infinity

  constructor(options: AlertOptions = {}) {
    this.alpha = options.alpha ?? 0.3
    this.riseCount = options.riseCount ?? 3
    this.fallCount = options.fallCount ?? 6
    // 比較は対数のまま行う（ならした値が対数なので）
    this.lv1Log = Math.log10(options.lv1Ratio ?? 1)
    this.lv2Log = Math.log10(options.lv2Ratio ?? 3)
    this.downLog = Math.log10(options.downRatio ?? 0.5)
    this.bothWindowSec = options.bothWindowSec ?? 3
    this.cooldownSec = options.cooldownSec ?? 30
    this.audioGroup = options.audioGroup ?? 'audio'
    this.motionGroup = options.motionGroup ?? 'motion'
  }

  /** 0.5秒ごとの異常スコアを渡し、警戒レベルを返す */
  push(result: AnomalyResult): AlertState {
    const t = result.t
    const previous = this.level
    if (result.calibrating) return this.state(t, previous, false, false, false)

    // 1. スコアを対数にして、指数移動平均でならす。最初の1回は、その値から始める
    const logRatio = Math.min(MAX_LOG_RATIO, Math.max(MIN_LOG_RATIO, Math.log10(result.d2 / result.threshold)))
    this.smoothed = this.smoothed === null ? logRatio : this.smoothed + this.alpha * (logRatio - this.smoothed)

    // 2. 音・動きが、それぞれの閾値を超えた時刻を覚える
    // find は Ruby の find / detect。見つからなければ undefined
    const audio = result.groups.find((g) => g.name === this.audioGroup)
    const motion = result.groups.find((g) => g.name === this.motionGroup)
    if (audio && audio.d2 > audio.threshold) this.lastAudioOver = t
    if (motion && motion.d2 > motion.threshold) this.lastMotionOver = t
    const audioRecent = t - this.lastAudioOver <= this.bothWindowSec
    const motionRecent = t - this.lastMotionOver <= this.bothWindowSec

    // 3. 条件を続けて満たした回数を数える（満たさなければ 0 に戻す）
    this.lv1Streak = this.smoothed >= this.lv1Log ? this.lv1Streak + 1 : 0
    this.lv2Streak = this.smoothed >= this.lv2Log && audioRecent && motionRecent ? this.lv2Streak + 1 : 0
    this.fallStreak = this.smoothed < this.downLog ? this.fallStreak + 1 : 0

    // 4. 解除のあとの抑止：出来事が収まった（下げる条件を満たした）か、期限が来たら解く
    if (this.fallStreak >= this.fallCount || t >= this.suppressedUntil) this.suppressedUntil = -Infinity
    const suppressed = t < this.suppressedUntil

    // 5. レベルを決める。上げる（2 → 1 の順に見る）か、下げる（1段ずつ）か、そのまま
    let level: AlertLevel = previous ?? 0
    if (!suppressed && this.lv2Streak >= this.riseCount) {
      level = 2
    } else if (!suppressed && level === 0 && this.lv1Streak >= this.riseCount) {
      level = 1
    } else if (level > 0 && this.fallStreak >= this.fallCount) {
      // 1段下げたら数え直す（Lv.2 → Lv.0 まで、3秒ずつかけて下げる）
      level = level === 2 ? 1 : 0
      this.fallStreak = 0
    }
    this.level = level
    return this.state(t, level, level !== previous, audioRecent, motionRecent)
  }

  /**
   * 「誤検知なので解除」を押した。Lv.0 に戻し、今の出来事が収まるか cooldownSec 秒たつまで上げない。
   * 収まったあとの新しい出来事では、30秒以内でも上がる（解除のあとに本当の危険が来たときに、見逃さないため）
   */
  dismiss(t: number): AlertState {
    const previous = this.level
    if (previous === null) return this.state(t, null, false, false, false)
    this.level = 0
    this.lv1Streak = 0
    this.lv2Streak = 0
    this.fallStreak = 0
    this.suppressedUntil = t + this.cooldownSec
    return this.state(t, 0, previous !== 0, t - this.lastAudioOver <= this.bothWindowSec, t - this.lastMotionOver <= this.bothWindowSec)
  }

  private state(t: number, level: AlertLevel | null, changed: boolean, audioRecent: boolean, motionRecent: boolean): AlertState {
    return {
      t,
      level,
      changed,
      smoothed: this.smoothed ?? MIN_LOG_RATIO,
      audioRecent,
      motionRecent,
      suppressed: t < this.suppressedUntil,
    }
  }
}
