/**
 * ① 体の動き（ADR-006）。0.5秒ごとの動きの特徴量から、今の動き（歩く・走る・揺れない・小さな揺れ・
 * 大きな揺れ）を1つに決める（#56）。
 *
 * 名前は、揺れの段階で呼ぶ（#190、PM 2026-12-31）。以前は「止まっている・乗り物らしい・もみ合いらしい」だった。
 * スマホの出し入れも大きな揺れになる（#139 の記録）ので、「もみ合い」と呼ぶと、もみ合いと判定したように読める。
 * 「乗り物」も、移動手段（②、transport.ts）の乗り物と取り違える。危険かどうかは、異常スコアと警戒の方針で決める。
 *
 * | 動き       | 見分け方（0.5秒ごと。上から順に当てはめる）               | 合成データでの値 |
 * |------------|---------------------------------------------------------|------------------|
 * | run        | 歩行のリズムが 2.4Hz 以上                               | 2.8Hz            |
 * | walk       | 歩行のリズムが 1.2〜2.4Hz                               | 1.8Hz            |
 * | still      | リズムがなく、揺れ（加速度の標準偏差）が 0.08 m/s² 未満 | 止まっている 0.04〜0.05 |
 * | largeShake | リズムがなく、揺れが 1.5 m/s² 以上か、回転が 60度/秒 以上 | もみ合い 揺れ 4〜6・回転 160〜200 |
 * | smallShake | それ以外（揺れはあるが、歩行のリズムがない）            | 電車 0.11〜0.14・バス 0.22〜0.78 |
 *
 * MotionActivityTracker では、歩く・走るのあと 1.5秒は、リズムを取りこぼしても同じ動きとみなす（#83）。
 *
 * 使う側：移動手段（transport.ts）は歩く・走るを、警戒の方針（risePolicy.ts）は大きな揺れ（もみ合いかもしれない）を使う。
 * 異常スコア（pipeline.ts）は、歩いている間だけ普段の状態を覚える。
 * 理由と、合成データでの確かめは docs/05-math.md の 4。
 */
import type { MotionFeatures } from './motionFeatures.ts'

/** 動き。still＝揺れない、smallShake＝小さな揺れ、largeShake＝大きな揺れ（どれも歩行のリズムがない） */
export type Activity = 'walk' | 'run' | 'still' | 'smallShake' | 'largeShake'

export interface MotionActivityOptions {
  /** 歩く・走るのあと、リズムを取りこぼしても、その動きのまま保つ時間（秒）。既定 1.5 */
  rhythmHoldSec?: number
}

/** 歩行のリズムの境目（Hz）。これ以上を「走る」とする */
const RUN_STEP_HZ = 2.4
/** 歩行とみなすリズムの下限（Hz）。これより遅いリズムは、歩行として扱わない */
const WALK_MIN_STEP_HZ = 1.2
/** 止まっているとみなす揺れの上限（m/s²） */
const STILL_ACCEL_STD = 0.08
/** 大きな揺れとみなす揺れ（m/s²）と回転（度/秒）の下限 */
const LARGE_SHAKE_ACCEL_STD = 1.5
const LARGE_SHAKE_GYRO = 60

/** 0.5秒ぶんの動きの特徴量から、動きを1つに決める（前後を見ない） */
export function classifyActivity(m: MotionFeatures): Activity {
  if (m.stepHz >= RUN_STEP_HZ) return 'run'
  if (m.stepHz >= WALK_MIN_STEP_HZ) return 'walk'
  if (m.accelStd < STILL_ACCEL_STD) return 'still'
  if (m.accelStd >= LARGE_SHAKE_ACCEL_STD || m.gyroMean >= LARGE_SHAKE_GYRO) return 'largeShake'
  return 'smallShake'
}

/** 歩く・走る（歩行のリズムがある）か */
export function isOnFoot(activity: Activity): boolean {
  return activity === 'walk' || activity === 'run'
}

/** classifyActivity に、直前の動き（リズムの取りこぼし）を加えて、今の動きを決める */
export class MotionActivityTracker {
  private readonly rhythmHoldSec: number
  /** 最後に、リズムのある（歩く・走る）0.5秒だった時刻と、その動き */
  private lastRhythm: { t: number; activity: Activity } | null = null

  constructor(options: MotionActivityOptions = {}) {
    this.rhythmHoldSec = options.rhythmHoldSec ?? 1.5
  }

  /**
   * 0.5秒ごとの動きの特徴量を渡し、今の動きを返す。
   * 歩く・走るのあと rhythmHoldSec 秒は、リズムを取りこぼしても同じ動きとみなす（#83）。
   * 実機では、歩いている途中の 0.5秒が、ときどきリズムなしになり、揺れが大きいので「もみ合い」に見えた。
   * 歩いている最中につかまれた場合は、もみ合いと分かるのが最大 1.5秒遅れる。立ち止まっているところをつかまれる
   * 場面（いちばん多い想定。#56）は、直前にリズムがないので遅れない
   */
  push(m: MotionFeatures): Activity {
    const raw = classifyActivity(m)
    if (isOnFoot(raw)) {
      this.lastRhythm = { t: m.t, activity: raw }
      return raw
    }
    if (this.lastRhythm !== null && m.t - this.lastRhythm.t <= this.rhythmHoldSec) return this.lastRhythm.activity
    return raw
  }
}
