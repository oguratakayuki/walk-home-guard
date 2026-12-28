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
 * - Lv.2 の「動き」には、傾きの変化を入れない（#113）。スマホを手に取る・ポケットから出し入れすると、傾きが 40〜80度変わり、
 *   同時に布や手がマイクにこすれる高い音が出て、それだけで Lv.2 になったため（実機 2026-12-23）。Lv.1（全体のスコア）には残す
 * - Lv.2 の「音」は、音の大きさと急な変化だけで見る（#120）。スマホをポケットから出すと、高い音の割合だけが外れ、
 *   揺れと重なって Lv.2 になったため（実機 2026-12-25 の電車の中・12-27 の歩いている途中）。Lv.1（全体のスコア）には残す
 * - 腕を振って歩いていると見直したら（activityReview.ts）、それまでの「動きが超えた」を Lv.2 に数えない（#102）。
 *   歩き出してスマホを振り始めた直後に大きな音が重なり、Lv.2 が 21秒出たため（実機 2026-12-23）。Lv.1（全体のスコア）には残す
 */
import type { AnomalyResult } from './anomaly.ts'
import { AUDIO_LOUD } from './featureVector.ts'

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
  /**
   * まとまりの名前（featureVector.ts の FEATURE_GROUPS）。既定は 'audioLoud'（音の大きさと急な変化だけ。#120）と
   * 'motionWithoutTilt'（動きから傾きの変化を除いたもの。#113）。
   * 'audio' を渡すと、高い音の割合も Lv.2 の条件に入る（#120 より前）。'motion' を渡すと、傾きの変化も入る（#113 より前）
   */
  audioGroup?: string
  motionGroup?: string
  /**
   * スマホを操作している間に、motionGroup の代わりに見るまとまり。既定 'motionWithoutTilt'（傾きの変化を除く。#103）。
   * #113 で motionGroup の既定も同じにしたので、既定のままなら操作中かどうかで変わらない
   */
  handlingMotionGroup?: string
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
  /**
   * 歩いて移動していないため、上げるのを止めている間か（乗り物の中・長く座っている。#56）。
   * 画面には「乗り物の中なので、警戒を休んでいます」のように出す
   */
  gated: boolean
  /** スマホを操作中とみなして、Lv.2 の「動き」から傾きの変化を外していたか（#103） */
  handling: boolean
}

/**
 * AlertOptions の既定値。各項目の意味は AlertOptions を参照。
 * 解析ビュー（#12）も、Lv.1・Lv.2・下げる閾値の線を引くのにこの値を使う（同じ数値を2か所に書かない）。
 * `Required<AlertOptions>` は「AlertOptions のすべての項目を省略不可にした型」。既定値の書き忘れを型で防ぐ
 */
export const ALERT_DEFAULTS: Readonly<Required<AlertOptions>> = {
  alpha: 0.3,
  riseCount: 3,
  fallCount: 6,
  lv1Ratio: 1,
  lv2Ratio: 3,
  downRatio: 0.5,
  bothWindowSec: 3,
  cooldownSec: 30,
  audioGroup: AUDIO_LOUD,
  motionGroup: 'motionWithoutTilt',
  handlingMotionGroup: 'motionWithoutTilt',
}

/**
 * log10(d² / 閾値) の上限。閾値の 100倍より大きな値は、100倍として扱う。
 * これがないと、閾値の 1000倍の物音が 0.5秒あっただけで、ならした値が閾値を超えてしまう
 */
export const MAX_LOG_RATIO = 2
/**
 * log10(d² / 閾値) の下限。閾値の 1/10 より小さな値は、1/10 として扱う（どれも「普段どおり」）。
 * d² が 0（キャリブレーション直後・上側だけを見る特徴量がすべて普段より小さい）でも −∞ にしない。
 * また、下限が深いと、静かな時間が長いほどならした値が深く沈み、危ないときに上がるのが遅れる。
 * 上側だけを見るようにしたら（#56）d² が 0 近くになることが増え、−3 では クラクション 2秒で Lv.1 に届かなくなった
 */
export const MIN_LOG_RATIO = -1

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
  private readonly handlingMotionGroup: string

  private level: AlertLevel | null = null
  private smoothed: number | null = null
  // 条件を続けて満たした回数
  private lv1Streak = 0
  private lv2Streak = 0
  private fallStreak = 0
  // 音・動きが最後に閾値を超えた時刻
  private lastAudioOver = -Infinity
  private lastMotionOver = -Infinity
  /** 傾きの変化を除いた動きが、最後に閾値を超えた時刻（操作中に使う。#103） */
  private lastMotionWithoutTiltOver = -Infinity
  /** 最後の push で、スマホを操作中とみなしていたか */
  private handling = false
  /** 解除のあと、上げるのを止めている期限（この時刻まで）。収まれば期限より前に解ける */
  private suppressedUntil = -Infinity
  /** 最後の push で、歩いて移動していないため上げるのを止めていたか */
  private gated = false

  constructor(options: AlertOptions = {}) {
    // 渡されなかった項目は既定値を使う。Ruby の DEFAULTS.merge(options)
    const o = { ...ALERT_DEFAULTS, ...options }
    this.alpha = o.alpha
    this.riseCount = o.riseCount
    this.fallCount = o.fallCount
    // 比較は対数のまま行う（ならした値が対数なので）
    this.lv1Log = Math.log10(o.lv1Ratio)
    this.lv2Log = Math.log10(o.lv2Ratio)
    this.downLog = Math.log10(o.downRatio)
    this.bothWindowSec = o.bothWindowSec
    this.cooldownSec = o.cooldownSec
    this.audioGroup = o.audioGroup
    this.motionGroup = o.motionGroup
    this.handlingMotionGroup = o.handlingMotionGroup
  }

  /**
   * 0.5秒ごとの異常スコアを渡し、警戒レベルを返す。
   * riseAllowed が false の間は、上げない（下げる・解除はできる）。歩いて移動していない間に使う（risePolicy.ts）
   * handling が true の間（スマホを操作中。handling.ts）は、Lv.2 の「動きが超えたか」を、傾きの変化を除いたまとまりで見る（#103）。
   * 手に取ると傾きの変化だけが大きく外れ、近くの音と重なって Lv.2 になったため。全体のスコア（Lv.1）は変えない
   *
   * motionExplained が true の間（もみ合いらしい動きを、腕を振って歩いていると見直した。activityReview.ts）は、
   * 動きの外れを腕振りで説明できるので、Lv.2 の「動きが超えた」を数えない（#102）。それまでに覚えた時刻も消す。
   * 見直しに使う回転のくり返しは直近 4秒の回転から求めるので、見直した時点で、その前の数秒も腕振りだったと分かるため。
   * 全体のスコア（Lv.1）は変えない
   */
  push(result: AnomalyResult, riseAllowed = true, handling = false, motionExplained = false): AlertState {
    const t = result.t
    const previous = this.level
    this.gated = !riseAllowed
    this.handling = handling
    if (result.calibrating) return this.state(t, previous, false, false, false)

    // 1. スコアを対数にして、指数移動平均でならす。最初の1回は、その値から始める
    const logRatio = Math.min(MAX_LOG_RATIO, Math.max(MIN_LOG_RATIO, Math.log10(result.d2 / result.threshold)))
    this.smoothed = this.smoothed === null ? logRatio : this.smoothed + this.alpha * (logRatio - this.smoothed)

    // 2. 音・動きが、それぞれの閾値を超えた時刻を覚える。腕振りで説明できる動きは、覚えた時刻ごと消す（#102）
    // find は Ruby の find / detect。見つからなければ undefined
    const audio = result.groups.find((g) => g.name === this.audioGroup)
    const motion = result.groups.find((g) => g.name === this.motionGroup)
    const motionWithoutTilt = result.groups.find((g) => g.name === this.handlingMotionGroup)
    if (audio && audio.d2 > audio.threshold) this.lastAudioOver = t
    if (motionExplained) {
      this.lastMotionOver = -Infinity
      this.lastMotionWithoutTiltOver = -Infinity
    } else {
      if (motion && motion.d2 > motion.threshold) this.lastMotionOver = t
      if (motionWithoutTilt && motionWithoutTilt.d2 > motionWithoutTilt.threshold) this.lastMotionWithoutTiltOver = t
    }
    const audioRecent = t - this.lastAudioOver <= this.bothWindowSec
    const motionRecent = this.motionRecent(t)

    // 3. 条件を続けて満たした回数を数える（満たさなければ 0 に戻す）
    this.lv1Streak = this.smoothed >= this.lv1Log ? this.lv1Streak + 1 : 0
    this.lv2Streak = this.smoothed >= this.lv2Log && audioRecent && motionRecent ? this.lv2Streak + 1 : 0
    this.fallStreak = this.smoothed < this.downLog ? this.fallStreak + 1 : 0

    // 4. 解除のあとの抑止：出来事が収まった（下げる条件を満たした）か、期限が来たら解く
    if (this.fallStreak >= this.fallCount || t >= this.suppressedUntil) this.suppressedUntil = -Infinity
    const suppressed = t < this.suppressedUntil

    // 5. レベルを決める。上げる（2 → 1 の順に見る）か、下げる（1段ずつ）か、そのまま
    let level: AlertLevel = previous ?? 0
    const canRise = !suppressed && riseAllowed
    if (canRise && this.lv2Streak >= this.riseCount) {
      level = 2
    } else if (canRise && level === 0 && this.lv1Streak >= this.riseCount) {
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
    return this.state(t, 0, previous !== 0, t - this.lastAudioOver <= this.bothWindowSec, this.motionRecent(t))
  }

  /**
   * 直近 bothWindowSec 秒に、動きが閾値を超えたか。操作中は、傾きの変化を除いたまとまりで見る。
   * 操作を始める直前に傾きだけで超えた分も数えないよう、時刻はまとまりごとに覚えておく
   */
  private motionRecent(t: number): boolean {
    const last = this.handling ? this.lastMotionWithoutTiltOver : this.lastMotionOver
    return t - last <= this.bothWindowSec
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
      gated: this.gated,
      handling: this.handling,
    }
  }
}
