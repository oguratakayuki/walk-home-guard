/**
 * 今の動き（歩く・走る・止まっている・乗り物らしい・もみ合いらしい）を、動きの特徴量から見分け（#56）、
 * 移動手段（歩き・乗り物・分からない）を決める。ADR-006 の ①体の動き と ②歩きか乗り物か。
 *
 * ここでは「警戒レベルを上げてよいか」は決めない。それは警戒の方針なので risePolicy.ts が決める（ADR-006・#93）。
 * 移動手段の中身を、のちに普段の行動（#57）やユーザーの修正に差し替えても、警戒の側を触らずに済むようにするため。
 *
 * | 動き       | 見分け方（0.5秒ごと）                                   | 合成データでの値 |
 * |------------|---------------------------------------------------------|------------------|
 * | walk       | 歩行のリズムが 1.2〜2.4Hz                               | 1.8Hz            |
 * | run        | 歩行のリズムが 2.4Hz 以上                               | 2.8Hz            |
 * | still      | リズムがなく、揺れ（加速度の標準偏差）が 0.08 m/s² 未満 | 0.04〜0.05       |
 * | struggle   | リズムがなく、揺れが 1.5 m/s² 以上か、回転が 60度/秒 以上 | 揺れ 4〜6・回転 160〜200 |
 * | vehicle    | それ以外（揺れはあるが、歩行のリズムがない）            | 電車 0.11〜0.14・バス 0.22〜0.78 |
 *
 * ActivityTracker では、歩く・走るのあと 1.5秒は、リズムを取りこぼしても同じ動きとみなす（#83。holdRhythm）。
 *
 * 移動手段（transport）は、移動の速さ（GPS。#82・ADR-003）が分かっていれば速さで、分からなければ動きで決める。
 *
 * | 速さ | 乗り物に入る | 乗り物から出る（歩きに戻る） |
 * |------|------|------|
 * | 分かる（直近 10秒以内に届いた） | 時速 20km 以上が 10秒続き、今の 0.5秒が歩く・走るでない | 歩く速さ（時速 2km 以上 9km 未満）が 15秒続く。または、遅い（9km 未満）が 15秒続き、その 7割以上が歩く・走る。または、遅いまま 2分 |
 * | 分からない（許可がない・地下・電車の中） | 直近 10秒の 6割以上が「乗り物らしい」 | 5秒続けて歩く・走る |
 *
 * 速さが分からず、動きの窓（最初の 10秒）もまだ埋まっていない間は「分からない」（unknown）とする。
 *
 * 速さを主にするのは、実機で「バス待ち（手持ちで立つ）」と「バスの中」の揺れが重なり、動きでは区別できなかったため。
 * 速さが分かる間は、動きだけで乗り物の中とはみなさない。出るのに 15秒の 7割を求めるのは、バスの振動から
 * 歩行のリズムが数秒出ることがあるため（実機。動きだけのときは、それで「降りた」と誤った）。
 * 「続けて」ではなく「7割」なのは、実機（2026-12-22）で、降りて歩いている間も 10秒に 2〜4回、歩くリズムが
 * 取れない 0.5秒があり、続けて 15秒歩いたことにならず、出るのが 2分の待ちまで遅れたため（#82・#83）。
 * 歩く速さの帯で出るのは、歩きながらスマホを操作すると、体の動きは「もみ合い」に見える（実機 2026-12-22。#91）が、
 * 速さは歩く速さのままだから。移動手段は、基本は位置の速さで決める（PM、ADR-006）。もみ合いは危険の手がかりなので、
 * 移動手段の判定には使わない。渋滞でバスが歩く速さで 15秒進むと「降りた」とみなすおそれがあり、#90 の記録で確かめる。
 * 遅いまま 2分で出るのは、降りたあとバッグの中で歩行のリズムが取れなくても、乗り物の中のままにしないため
 * （乗り物の中ではレベルを上げないので、出られないほうが危ない）。
 *
 * 今、乗り物で動いているようか（movingByVehicle）も返す。速さが分かれば「時速 20km 以上か」、分からなければ
 * 「今の 0.5秒が乗り物らしいか」。乗った直後、「乗り物」と決まるまでの 10秒に使う（risePolicy.ts）。
 *
 * 理由と、合成データでの確かめは docs/05-math.md の 4。
 */
import type { MotionFeatures } from './motionFeatures.ts'
import type { SpeedSample } from './signals.ts'

export type Activity = 'walk' | 'run' | 'still' | 'vehicle' | 'struggle'

/** 移動手段。'unknown' は、速さが分からず、動きの窓もまだ埋まっていない間（見守りを始めた直後） */
export type Transport = 'foot' | 'vehicle' | 'unknown'

export interface ActivityOptions {
  /** 歩く・走るのあと、リズムを取りこぼしても、その動きのまま保つ時間（秒）。既定 1.5 */
  rhythmHoldSec?: number
  /** 「乗り物の中」とみなすのに見る時間（秒）。既定 10 */
  vehicleWindowSec?: number
  /** その時間のうち、「乗り物らしい」が占める割合がこれ以上なら、乗り物の中とみなす。既定 0.6 */
  vehicleFraction?: number
  /** 乗り物の中から出たとみなすのに、続けて歩く・走る時間（秒）。速さが分からないとき。既定 5 */
  exitWalkSec?: number
  /** 乗り物で動いているとみなす速さ（m/s）。既定 20km/h */
  vehicleSpeedMps?: number
  /** その速さが、これだけ続いたら乗り物の中とみなす（秒）。既定 10 */
  vehicleSpeedSec?: number
  /** 歩いているとみなせる速さの上限（m/s）。これ未満を「遅い」とする。既定 9km/h（早足の上限くらい） */
  slowSpeedMps?: number
  /** 歩く速さの帯の下限（m/s）。これ以上 slowSpeedMps 未満を「歩く速さ」とする。既定 2km/h */
  walkPaceMinMps?: number
  /** 速さが分かるとき、乗り物の中から出たかを見る時間（秒）。歩く速さ・遅いがこれだけ続いたら見る。既定 15 */
  speedExitWalkSec?: number
  /** 遅い間のその時間のうち、歩く・走るが占める割合がこれ以上なら、出たとみなす。既定 0.7 */
  speedExitWalkFraction?: number
  /** 速さが分かるとき、遅いままこれだけ続いたら、歩いていなくても乗り物の中から出たとみなす（秒）。既定 120 */
  exitSlowSec?: number
  /** 速さがこれより古ければ「分からない」とする（秒）。既定 10 */
  speedStaleSec?: number
}

export interface ActivityState {
  t: number
  /** この 0.5秒の動き */
  activity: Activity
  /** 移動手段。乗り物に入ってから、出たとみなすまでが 'vehicle' */
  transport: Transport
  /** 移動手段を何で決めたか。速さが分かれば 'speed'、分からなければ 'motion' */
  transportBy: 'speed' | 'motion'
  /** 今、乗り物で動いているようか（速さが分かれば時速 20km 以上、分からなければ今の 0.5秒が乗り物らしい） */
  movingByVehicle: boolean
  /** 直近 speedStaleSec 秒以内に届いた速さ（m/s）。分からなければ null */
  speedMps: number | null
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
  private readonly rhythmHoldSec: number
  private readonly vehicleWindowSec: number
  private readonly vehicleFraction: number
  private readonly exitWalkSec: number
  private readonly vehicleSpeedMps: number
  private readonly vehicleSpeedSec: number
  private readonly slowSpeedMps: number
  private readonly walkPaceMinMps: number
  private readonly speedExitWalkSec: number
  private readonly speedExitWalkFraction: number
  private readonly exitSlowSec: number
  private readonly speedStaleSec: number
  /** 乗り物の中とみなしているか */
  private inVehicle = false
  /** 続けて歩く・走っている時間の始まり（歩いていなければ null） */
  private walkingSince: number | null = null
  /** 最後に、リズムのある（歩く・走る）0.5秒だった時刻と、その動き */
  private lastRhythm: { t: number; activity: Activity } | null = null
  /** 直近 vehicleWindowSec 秒の、時刻と「乗り物らしい」か */
  private recent: { t: number; vehicle: boolean }[] = []
  /** 直近 speedExitWalkSec 秒の、時刻と「歩く・走る」か（速さが分かるときに、降りたかを見る） */
  private recentOnFoot: { t: number; onFoot: boolean }[] = []
  /** 最後に届いた、値のある速さ（null の速さは数えない） */
  private lastSpeed: { t: number; mps: number } | null = null
  /** 速い（vehicleSpeedMps 以上）が続いている始まり。速くなければ null */
  private fastSince: number | null = null
  /** 遅い（slowSpeedMps 未満）が続いている始まり。遅くなければ null */
  private slowSince: number | null = null
  /** 歩く速さ（walkPaceMinMps 以上 slowSpeedMps 未満）が続いている始まり。その帯になければ null */
  private walkPaceSince: number | null = null

  constructor(options: ActivityOptions = {}) {
    this.rhythmHoldSec = options.rhythmHoldSec ?? 1.5
    this.vehicleWindowSec = options.vehicleWindowSec ?? 10
    this.vehicleFraction = options.vehicleFraction ?? 0.6
    this.exitWalkSec = options.exitWalkSec ?? 5
    this.vehicleSpeedMps = options.vehicleSpeedMps ?? 20 / 3.6
    this.vehicleSpeedSec = options.vehicleSpeedSec ?? 10
    this.slowSpeedMps = options.slowSpeedMps ?? 9 / 3.6
    this.walkPaceMinMps = options.walkPaceMinMps ?? 2 / 3.6
    this.speedExitWalkSec = options.speedExitWalkSec ?? 15
    this.speedExitWalkFraction = options.speedExitWalkFraction ?? 0.7
    this.exitSlowSec = options.exitSlowSec ?? 120
    this.speedStaleSec = options.speedStaleSec ?? 10
  }

  /** 移動の速さを渡す（1秒ごとくらい。動きの特徴量とは別に届く） */
  pushSpeed(s: SpeedSample): void {
    // 速さの付いていない位置は、「分からない」のままにする（前の値を消さず、古くなるのを待つ）
    if (s.speedMps === null) return
    this.lastSpeed = { t: s.t, mps: s.speedMps }
    if (s.speedMps >= this.vehicleSpeedMps) this.fastSince ??= s.t
    else this.fastSince = null
    if (s.speedMps < this.slowSpeedMps) this.slowSince ??= s.t
    else this.slowSince = null
    if (s.speedMps >= this.walkPaceMinMps && s.speedMps < this.slowSpeedMps) this.walkPaceSince ??= s.t
    else this.walkPaceSince = null
  }

  /** 0.5秒ごとの動きの特徴量を渡し、今の動きと移動手段を返す */
  push(m: MotionFeatures): ActivityState {
    const activity = this.holdRhythm(m.t, classifyActivity(m))
    const onFoot = activity === 'walk' || activity === 'run'
    // ??= は「null なら入れる」。Ruby の ||= と同じ（ただし false・0 は null ではないので入れない）
    if (onFoot) this.walkingSince ??= m.t
    else this.walkingSince = null
    // 歩き始めの 1件目の時刻から数えるので、続けて歩いた時間は「今 − 始まり ＋ 0.5秒」
    const walkedSec = this.walkingSince === null ? 0 : m.t - this.walkingSince + 0.5

    this.recent.push({ t: m.t, vehicle: activity === 'vehicle' })
    // 窓より古いものを捨てる。Ruby の drop_while
    while (this.recent.length > 0 && this.recent[0].t <= m.t - this.vehicleWindowSec) this.recent.shift()
    this.recentOnFoot.push({ t: m.t, onFoot })
    while (this.recentOnFoot.length > 0 && this.recentOnFoot[0].t <= m.t - this.speedExitWalkSec) this.recentOnFoot.shift()

    const speed = this.freshSpeed(m.t)
    if (speed !== null) this.updateBySpeed(m.t, onFoot)
    else this.updateByMotion(walkedSec)

    const movingByVehicle = speed !== null ? speed >= this.vehicleSpeedMps : activity === 'vehicle'
    // 動きの窓（最初の 10秒）が埋まるまでは、動きでは乗り物かを決められない
    const motionReady = this.recent.length >= this.vehicleWindowSec / 0.5
    const transport: Transport = this.inVehicle ? 'vehicle' : speed !== null || motionReady ? 'foot' : 'unknown'
    return { t: m.t, activity, transport, transportBy: speed !== null ? 'speed' : 'motion', movingByVehicle, speedMps: speed }
  }

  /**
   * 歩く・走るのあと rhythmHoldSec 秒は、リズムを取りこぼしても同じ動きとみなす（#83）。
   * 実機では、歩いている途中の 0.5秒が、ときどきリズムなしになり、揺れが大きいので「もみ合い」に見えた。
   * 歩いている最中につかまれた場合は、もみ合いと分かるのが最大 1.5秒遅れる。立ち止まっているところをつかまれる
   * 場面（いちばん多い想定。#56）は、直前にリズムがないので遅れない
   */
  private holdRhythm(t: number, raw: Activity): Activity {
    if (raw === 'walk' || raw === 'run') {
      this.lastRhythm = { t, activity: raw }
      return raw
    }
    if (this.lastRhythm !== null && t - this.lastRhythm.t <= this.rhythmHoldSec) return this.lastRhythm.activity
    return raw
  }

  /** 直近 speedStaleSec 秒以内の速さ。なければ null */
  private freshSpeed(t: number): number | null {
    if (this.lastSpeed === null || t - this.lastSpeed.t > this.speedStaleSec) return null
    return this.lastSpeed.mps
  }

  /** 速さが分かるとき：速さで入り、歩く速さ・遅い間の歩行・遅いまま 2分のどれかで出る。動きだけでは入らない */
  private updateBySpeed(t: number, onFoot: boolean): void {
    const lastT = this.lastSpeed?.t ?? t
    if (!onFoot && this.fastSince !== null && lastT - this.fastSince >= this.vehicleSpeedSec) this.inVehicle = true
    if (!this.inVehicle || this.slowSince === null) return
    // 遅いのが speedExitWalkSec 続いていれば、窓（直近 speedExitWalkSec）の値は、すべて遅い間のもの
    const slowLongEnough = t - this.slowSince + 0.5 >= this.speedExitWalkSec
    const onFootCount = this.recentOnFoot.filter((r) => r.onFoot).length
    const walkedAway = slowLongEnough && onFootCount / this.recentOnFoot.length >= this.speedExitWalkFraction
    // 歩く速さが続いた：体の動き（スマホの操作・バッグの中）によらず、歩いているとみなす（ADR-006）
    const atWalkPace = this.walkPaceSince !== null && t - this.walkPaceSince + 0.5 >= this.speedExitWalkSec
    if (walkedAway || atWalkPace || lastT - this.slowSince >= this.exitSlowSec) this.inVehicle = false
  }

  /** 速さが分からないとき：直近の大半が「乗り物らしい」で入り、続けて歩くと出る（#56 のまま） */
  private updateByMotion(walkedSec: number): void {
    const vehicleCount = this.recent.filter((r) => r.vehicle).length
    // 窓が埋まるまで（最初の 10秒）は、乗り物とみなさない。数件だけで決めると、ぶれやすい
    const windowFull = this.recent.length >= this.vehicleWindowSec / 0.5
    if (windowFull && vehicleCount / this.recent.length >= this.vehicleFraction) this.inVehicle = true
    if (walkedSec >= this.exitWalkSec) this.inVehicle = false
  }
}
