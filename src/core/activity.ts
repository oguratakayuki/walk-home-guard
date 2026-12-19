/**
 * 今の動き（歩く・走る・止まっている・乗り物らしい・もみ合いらしい）を、動きの特徴量から見分ける（#56）。
 *
 * 警戒レベルを上げるのは「歩いて移動している間」だけにする。電車・バスの中や、座っている間に、
 * 車内放送・段差の揺れ・ブレーキで上がるのを防ぐため。また、「普段の状態」は歩いている間だけ覚える
 * （駅で長く待つと、「普段」が立ち止まりに寄り、歩き出した瞬間に上がってしまうため）。
 *
 * | 動き       | 見分け方（0.5秒ごと）                                   | 合成データでの値 |
 * |------------|---------------------------------------------------------|------------------|
 * | walk       | 歩行のリズムが 1.2〜2.4Hz                               | 1.8Hz            |
 * | run        | 歩行のリズムが 2.4Hz 以上                               | 2.8Hz            |
 * | still      | リズムがなく、揺れ（加速度の標準偏差）が 0.08 m/s² 未満 | 0.04〜0.05       |
 * | struggle   | リズムがなく、揺れが 1.5 m/s² 以上か、回転が 60度/秒 以上 | 揺れ 4〜6・回転 160〜200 |
 * | vehicle    | それ以外（揺れはあるが、歩行のリズムがない）            | 電車 0.11〜0.14・バス 0.22〜0.78 |
 *
 * 乗り物の中（inVehicle）：直近 10秒の 6割以上が「乗り物らしい」になったら入る。
 * 一度入ったら、5秒続けて歩く・走るまで出ない（停車中に止まっている・段差で一瞬「歩く」に見える、で出ないように）。
 *
 * レベルを上げてよい（riseAllowed）のは、次のどちらか：
 * - 今、もみ合いらしい動き（つかまれて振りほどく）。乗り物の中かどうかによらず、すぐに上げてよい
 * - 直近 2分以内に歩いた・走った・もみ合った、かつ、乗り物の中ではなく、今の動きが「乗り物らしい」でもない
 *   （2分の猶予は、信号で立ち止まったところをつかまれる場面を見逃さないため。
 *   今の動きも見るのは、乗った直後、「乗り物の中」と決まるまでの 10秒に、走行音で上がらないようにするため）
 *
 * 理由と、合成データでの確かめは docs/05-math.md の 4。
 */
import type { MotionFeatures } from './motionFeatures.ts'

export type Activity = 'walk' | 'run' | 'still' | 'vehicle' | 'struggle'

export interface ActivityOptions {
  /** 歩いた・走った・もみ合ったあと、レベルを上げてよい時間（秒）。既定 120 */
  onFootGraceSec?: number
  /** 「乗り物の中」とみなすのに見る時間（秒）。既定 10 */
  vehicleWindowSec?: number
  /** その時間のうち、「乗り物らしい」が占める割合がこれ以上なら、乗り物の中とみなす。既定 0.6 */
  vehicleFraction?: number
  /** 乗り物の中から出たとみなすのに、続けて歩く・走る時間（秒）。既定 5 */
  exitWalkSec?: number
}

export interface ActivityState {
  t: number
  /** この 0.5秒の動き */
  activity: Activity
  /** 乗り物の中とみなしているか（直近 vehicleWindowSec 秒の大半が「乗り物らしい」になってから、続けて歩き出すまで） */
  inVehicle: boolean
  /** 警戒レベルを上げてよいか。false の間は、上がらない（下がる・解除はできる） */
  riseAllowed: boolean
}

/** 歩行のリズムの境目（Hz）。これ以上を「走る」とする */
const RUN_STEP_HZ = 2.4
/** 歩行とみなすリズムの下限（Hz）。これより遅いリズムは、歩行として扱わない */
const WALK_MIN_STEP_HZ = 1.2
/** 止まっているとみなす揺れの上限（m/s²） */
const STILL_ACCEL_STD = 0.08
/** もみ合いらしいとみなす揺れ（m/s²）と回転（度/秒）の下限 */
const STRUGGLE_ACCEL_STD = 1.5
const STRUGGLE_GYRO = 60

/** 0.5秒ぶんの動きの特徴量から、動きを1つに決める */
export function classifyActivity(m: MotionFeatures): Activity {
  if (m.stepHz >= RUN_STEP_HZ) return 'run'
  if (m.stepHz >= WALK_MIN_STEP_HZ) return 'walk'
  if (m.accelStd < STILL_ACCEL_STD) return 'still'
  if (m.accelStd >= STRUGGLE_ACCEL_STD || m.gyroMean >= STRUGGLE_GYRO) return 'struggle'
  return 'vehicle'
}

export class ActivityTracker {
  private readonly onFootGraceSec: number
  private readonly vehicleWindowSec: number
  private readonly vehicleFraction: number
  private readonly exitWalkSec: number
  /** 乗り物の中とみなしているか */
  private inVehicle = false
  /** 続けて歩く・走っている時間の始まり（歩いていなければ null） */
  private walkingSince: number | null = null
  /** 最後に歩いた・走った・もみ合った時刻 */
  private lastOnFootT = -Infinity
  /** 直近 vehicleWindowSec 秒の、時刻と「乗り物らしい」か */
  private recent: { t: number; vehicle: boolean }[] = []

  constructor(options: ActivityOptions = {}) {
    this.onFootGraceSec = options.onFootGraceSec ?? 120
    this.vehicleWindowSec = options.vehicleWindowSec ?? 10
    this.vehicleFraction = options.vehicleFraction ?? 0.6
    this.exitWalkSec = options.exitWalkSec ?? 5
  }

  /** 0.5秒ごとの動きの特徴量を渡し、今の動きと、レベルを上げてよいかを返す */
  push(m: MotionFeatures): ActivityState {
    const activity = classifyActivity(m)
    const onFoot = activity === 'walk' || activity === 'run'
    if (onFoot || activity === 'struggle') this.lastOnFootT = m.t
    // ??= は「null なら入れる」。Ruby の ||= と同じ（ただし false・0 は null ではないので入れない）
    if (onFoot) this.walkingSince ??= m.t
    else this.walkingSince = null

    this.recent.push({ t: m.t, vehicle: activity === 'vehicle' })
    // 窓より古いものを捨てる。Ruby の drop_while
    while (this.recent.length > 0 && this.recent[0].t <= m.t - this.vehicleWindowSec) this.recent.shift()
    const vehicleCount = this.recent.filter((r) => r.vehicle).length
    // 窓が埋まるまで（最初の 10秒）は、乗り物とみなさない。数件だけで決めると、ぶれやすい
    const windowFull = this.recent.length >= this.vehicleWindowSec / 0.5
    if (windowFull && vehicleCount / this.recent.length >= this.vehicleFraction) this.inVehicle = true
    // 歩き始めの 1件目の時刻から数えるので、続けて歩いた時間は「今 − 始まり ＋ 0.5秒」
    if (this.walkingSince !== null && m.t - this.walkingSince + 0.5 >= this.exitWalkSec) this.inVehicle = false

    const onFootRecently = m.t - this.lastOnFootT <= this.onFootGraceSec
    const riseAllowed = activity === 'struggle' || (onFootRecently && !this.inVehicle && activity !== 'vehicle')
    return { t: m.t, activity, inVehicle: this.inVehicle, riseAllowed }
  }
}
