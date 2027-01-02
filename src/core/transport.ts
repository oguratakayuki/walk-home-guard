/**
 * ② 移動手段（歩きか乗り物か。ADR-006）。体の動き（motionActivity.ts）と、移動の速さ（GPS。#82・ADR-003）から決める。
 *
 * ここでは「警戒レベルを上げてよいか」は決めない。それは警戒の方針なので risePolicy.ts が決める（ADR-006・#93）。
 * 中身を、のちに普段の行動（#57）やユーザーの修正に差し替えても、警戒の側を触らずに済むようにするため。
 *
 * 速さが分かっていれば速さで、分からなければ動きで決める。
 *
 * | 速さ | 乗り物に入る | 乗り物から出る（歩きに戻る） |
 * |------|------|------|
 * | 分かる（直近 10秒以内に届いた） | 時速 20km 以上が 10秒続き、今の 0.5秒が歩く・走るでない | 止まった（時速 2km 未満が 5秒以上）あとに、歩く速さ（時速 2km 以上 9km 未満）が 20秒続く。または、遅い（9km 未満）まま 2分 |
 * | 分からない（許可がない・地下・電車の中） | 直近 10秒の 6割以上が「乗り物らしい」 | 5秒続けて歩く・走る。ただし、速さで乗り物に入ったあとに途切れたなら、10分は出ない |
 *
 * 速さが分からず、動きの窓（最初の 10秒）もまだ埋まっていない間は「分からない」（unknown）とする。
 *
 * TODO(#208)：自転車は判定していない。時速 12〜15km くらいなので、今は時速 20km 未満の「歩き」の側に入る。
 * 実機の記録がないので、一般的な速さ（時速 10〜25km・歩くリズムがない）で乗ったとみなし、
 * 止まるのが信号待ちくらい（歩くときと同じく 2分まで）なら降りたとみなさない形にする（PM 2027-01-02）。
 * 走る人（時速 10km 前後）と取り違えないよう、歩くリズムで見分ける。走るのは逃げる合図なので。
 *
 * 速さを主にするのは、実機で「バス待ち（手持ちで立つ）」と「バスの中」の揺れが重なり、動きでは区別できなかったため。
 * 速さが分かる間は、動きだけで乗り物に入ったとも、降りたともみなさない。
 * 降りたかを速さだけで見るのは、実機（2026-12-23、#90）で、停車中のバスの振動から歩行のリズムが 7割以上取れ、
 * 「遅い 15秒の 7割が歩く・走る」で、停留所・信号のたびに「降りた」と誤ったため（2本の記録で 11回）。
 * その規則をなくし、「バスが止まり、そのあと人が歩く速さで動き出す」という降りる順番で見る（PM の案）。
 * 先に止まったことを求めるのは、渋滞でバスが歩く速さでのろのろ進む間を「降りた」とみなさないため。
 * 歩く速さを体の動きで確かめないのは、歩きながらスマホを操作すると、体の動きは「もみ合い」に見える（実機 2026-12-22。#91）が、
 * 速さは歩く速さのままだから。移動手段は、基本は位置の速さで決める（PM、ADR-006）。もみ合いは危険の手がかりなので、
 * 移動手段の判定には使わない。
 * 速さで乗り物に入ったあと、速さが途切れたら（トンネル・地下）、速さが戻るまで乗り物のまま保つ（最長 10分。PM 2026-12-24、#90）。
 * 12/23 のバスの記録から速さを消して再生すると、車内の振動から歩行のリズムが最長 55秒続き、動きだけの「5秒歩く」で
 * 乗り物と徒歩が 36〜50回入れ替わった。速さが戻れば、速さの規則（止まってから歩く速さ）で降りたかを決める。
 * 動きだけで乗り物に入ったときは保たない。動きだけの判定は歩いているのを乗り物と誤ることがあり（同じ記録で、速さを全部
 * 消すと徒歩・待つの 74〜433秒）、保つと、その誤りが 10分続くため。保つ間は警戒レベルが上がらない（地下の駅を
 * 歩いている間も）ので、10分で区切る。
 * 遅いまま 2分で出るのは、歩く速さにも届かず歩行のリズムも取れないとき、乗り物の中のままにしないため
 * （乗り物の中ではレベルを上げないので、出られないほうが危ない）。
 *
 * 今、乗り物で動いているようか（movingByVehicle）も返す。速さが分かれば「時速 20km 以上か」、分からなければ
 * 「乗り物らしいが 1秒続いたか」。乗った直後、「乗り物」と決まるまでの 10秒に使う（risePolicy.ts）。
 * 1秒続くのを待つのは、止まっていた人が歩き出した瞬間に、0.5秒だけ「乗り物らしい」になるため（#73）。
 * 動きの窓（2秒）に、止まっている間と歩き始めが混ざり、リズムが取れずに揺れだけが残る。
 * 乗った直後に上がらないのが 0.5秒遅れるだけなので、乗り物の側で困ることは小さい。
 *
 * 理由と、合成データでの確かめは docs/05-math.md の 4。
 */
import { type Activity, isOnFoot } from './motionActivity.ts'
import type { SpeedSample } from './signals.ts'

/** 移動手段。'unknown' は、速さが分からず、動きの窓もまだ埋まっていない間（見守りを始めた直後） */
export type TransportMode = 'foot' | 'vehicle' | 'unknown'

export interface TransportOptions {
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
  /** 速さが分かるとき、止まったあとに歩く速さがこれだけ続いたら、乗り物の中から出たとみなす（秒）。既定 20 */
  speedExitWalkSec?: number
  /** 「止まった」とみなす、歩く速さの下限（walkPaceMinMps）未満が続く時間（秒）。既定 5 */
  alightStopSec?: number
  /** 速さが分かるとき、遅いままこれだけ続いたら、歩いていなくても乗り物の中から出たとみなす（秒）。既定 120 */
  exitSlowSec?: number
  /** 速さがこれより古ければ「分からない」とする（秒）。既定 10 */
  speedStaleSec?: number
  /** 速さで乗り物に入ったあと、速さが分からなくなってから、乗り物のまま保つ時間（秒）。既定 600（10分） */
  holdWithoutSpeedSec?: number
  /**
   * 速さが 0 で、精度がこれ以上（m）の位置は、速さを「分からない」として扱う。既定 50（#129、ADR-003 の追記）。
   * 地下では、速さが届かないのではなく 0 で届き（精度はちょうど 100m が多い）、電車の中が「止まっている」になるため。
   * 精度の分からない 0 は、今までどおり 0 として使う
   */
  unreliableZeroAccuracyM?: number
  /** 速さが分からないとき、「乗り物らしい」がこれだけ続いたら、乗り物で動いているとみなす（秒）。既定 1（#73） */
  movingMotionSec?: number
}

export interface TransportState {
  t: number
  /** 移動手段。乗り物に入ってから、出たとみなすまでが 'vehicle' */
  mode: TransportMode
  /** 何で決めたか。速さが分かれば 'speed'、分からなければ 'motion' */
  by: 'speed' | 'motion'
  /** 今、乗り物で動いているようか（速さが分かれば時速 20km 以上、分からなければ乗り物らしいが 1秒続いた） */
  movingByVehicle: boolean
  /** 直近 speedStaleSec 秒以内に届いた速さ（m/s）。分からなければ null */
  speedMps: number | null
}

/** 時刻の付いた値を、直近 windowSec 秒の分だけ持つ（古いものから捨てる）。Ruby の drop_while で捨てる形 */
class TimeWindow<V> {
  readonly items: { t: number; value: V }[] = []
  private readonly windowSec: number

  // 引数に private を付けてフィールドにする書き方（parameter property）は、Node の型の除去では動かないので使わない
  constructor(windowSec: number) {
    this.windowSec = windowSec
  }

  push(t: number, value: V): void {
    this.items.push({ t, value })
    while (this.items.length > 0 && this.items[0].t <= t - this.windowSec) this.items.shift()
  }

  /** value が条件に合うものの割合 */
  fraction(test: (value: V) => boolean): number {
    return this.items.filter((r) => test(r.value)).length / this.items.length
  }
}

export class TransportTracker {
  private readonly vehicleWindowSec: number
  private readonly vehicleFraction: number
  private readonly exitWalkSec: number
  private readonly vehicleSpeedMps: number
  private readonly vehicleSpeedSec: number
  private readonly slowSpeedMps: number
  private readonly walkPaceMinMps: number
  private readonly speedExitWalkSec: number
  private readonly alightStopSec: number
  private readonly exitSlowSec: number
  private readonly speedStaleSec: number
  private readonly holdWithoutSpeedSec: number
  private readonly unreliableZeroAccuracyM: number
  private readonly movingMotionSec: number
  /** 続けて「乗り物らしい」の時間の始まり（そうでなければ null） */
  private vehicleLikeSince: number | null = null
  /** 乗り物の中とみなしているか */
  private inVehicle = false
  /** 今の乗り物に、速さで入ったか（動きだけで入ったなら false）。速さが途切れたときに保つかを決める */
  private enteredBySpeed = false
  /** 速さが分からなくなった時刻（分かっている間は null） */
  private speedLostAt: number | null = null
  /** 続けて歩く・走っている時間の始まり（歩いていなければ null） */
  private walkingSince: number | null = null
  /** 直近 vehicleWindowSec 秒の動き（乗り物らしいかを見る） */
  private readonly recent: TimeWindow<Activity>
  /** 最後に届いた、値のある速さ（null の速さは数えない） */
  private lastSpeed: { t: number; mps: number } | null = null
  /** 速い（vehicleSpeedMps 以上）が続いている始まり。速くなければ null */
  private fastSince: number | null = null
  /** 遅い（slowSpeedMps 未満）が続いている始まり。遅くなければ null */
  private slowSince: number | null = null
  /** 歩く速さ（walkPaceMinMps 以上 slowSpeedMps 未満）が続いている始まり。その帯になければ null */
  private walkPaceSince: number | null = null
  /** 止まっている（walkPaceMinMps 未満）が続いている始まり。止まっていなければ null */
  private stoppedSince: number | null = null
  /** 最後に遅い（slowSpeedMps 以上）でなくなってから、alightStopSec 以上止まったか。降りたかを見る前提 */
  private stoppedLongEnough = false

  constructor(options: TransportOptions = {}) {
    this.vehicleWindowSec = options.vehicleWindowSec ?? 10
    this.vehicleFraction = options.vehicleFraction ?? 0.6
    this.exitWalkSec = options.exitWalkSec ?? 5
    this.vehicleSpeedMps = options.vehicleSpeedMps ?? 20 / 3.6
    this.vehicleSpeedSec = options.vehicleSpeedSec ?? 10
    this.slowSpeedMps = options.slowSpeedMps ?? 9 / 3.6
    this.walkPaceMinMps = options.walkPaceMinMps ?? 2 / 3.6
    this.speedExitWalkSec = options.speedExitWalkSec ?? 20
    this.alightStopSec = options.alightStopSec ?? 5
    this.exitSlowSec = options.exitSlowSec ?? 120
    this.speedStaleSec = options.speedStaleSec ?? 10
    this.holdWithoutSpeedSec = options.holdWithoutSpeedSec ?? 600
    this.unreliableZeroAccuracyM = options.unreliableZeroAccuracyM ?? 50
    this.movingMotionSec = options.movingMotionSec ?? 1
    this.recent = new TimeWindow(this.vehicleWindowSec)
  }

  /** 移動の速さを渡す（1秒ごとくらい。動きとは別に届く） */
  pushSpeed(s: SpeedSample): void {
    // 速さの付いていない位置は、「分からない」のままにする（前の値を消さず、古くなるのを待つ）
    if (s.speedMps === null) return
    // 精度の悪い 0 も、速さの付いていない位置と同じに扱う（地下。#129）。地上の記録 4本の速さ 0（約 6,000件）は、精度が最大 37m
    if (s.speedMps === 0 && s.accuracyM !== undefined && s.accuracyM >= this.unreliableZeroAccuracyM) return
    this.lastSpeed = { t: s.t, mps: s.speedMps }
    // ??= は「null なら入れる」。Ruby の ||= と同じ（ただし false・0 は null ではないので入れない）
    if (s.speedMps >= this.vehicleSpeedMps) this.fastSince ??= s.t
    else this.fastSince = null
    if (s.speedMps < this.slowSpeedMps) this.slowSince ??= s.t
    else this.slowSince = null
    if (s.speedMps >= this.walkPaceMinMps && s.speedMps < this.slowSpeedMps) this.walkPaceSince ??= s.t
    else this.walkPaceSince = null
    if (s.speedMps < this.walkPaceMinMps) this.stoppedSince ??= s.t
    else this.stoppedSince = null
    // 止まったことは、また遅くなくなる（バスが走り出す）まで覚えておく。止まってから歩き出す間に、
    // 歩く速さが一瞬 2km 未満に落ちても（GPS のぶれ）、止まったことを忘れないため
    if (this.stoppedSince !== null && s.t - this.stoppedSince >= this.alightStopSec) this.stoppedLongEnough = true
    if (s.speedMps >= this.slowSpeedMps) this.stoppedLongEnough = false
  }

  /** 0.5秒ごとの今の動き（motionActivity.ts）を渡し、移動手段を返す */
  push(t: number, activity: Activity): TransportState {
    const onFoot = isOnFoot(activity)
    if (onFoot) this.walkingSince ??= t
    else this.walkingSince = null
    // 歩き始めの 1件目の時刻から数えるので、続けて歩いた時間は「今 − 始まり ＋ 0.5秒」
    const walkedSec = this.walkingSince === null ? 0 : t - this.walkingSince + 0.5
    if (activity === 'vehicle') this.vehicleLikeSince ??= t
    else this.vehicleLikeSince = null
    // 歩くのと同じく、1件目の時刻から数えるので「今 − 始まり ＋ 0.5秒」
    const vehicleLikeSec = this.vehicleLikeSince === null ? 0 : t - this.vehicleLikeSince + 0.5

    this.recent.push(t, activity)

    const speed = this.freshSpeed(t)
    if (speed !== null) this.speedLostAt = null
    else this.speedLostAt ??= t
    if (speed !== null) this.updateBySpeed(onFoot)
    else if (!this.holdingWithoutSpeed(t)) this.updateByMotion(walkedSec)

    const movingByVehicle = speed !== null ? speed >= this.vehicleSpeedMps : vehicleLikeSec >= this.movingMotionSec
    const mode: TransportMode = this.inVehicle ? 'vehicle' : speed !== null || this.motionReady() ? 'foot' : 'unknown'
    return { t, mode, by: speed !== null ? 'speed' : 'motion', movingByVehicle, speedMps: speed }
  }

  /** 動きの窓（最初の 10秒）が埋まったか。埋まるまでは、動きでは乗り物かを決められない */
  private motionReady(): boolean {
    return this.recent.items.length >= this.vehicleWindowSec / 0.5
  }

  /** 速さで乗り物に入ったあと、速さが途切れてから holdWithoutSpeedSec 秒たっていないか（その間は動きで出ない） */
  private holdingWithoutSpeed(t: number): boolean {
    return this.inVehicle && this.enteredBySpeed && this.speedLostAt !== null && t - this.speedLostAt < this.holdWithoutSpeedSec
  }

  /** 直近 speedStaleSec 秒以内の速さ。なければ null */
  private freshSpeed(t: number): number | null {
    if (this.lastSpeed === null || t - this.lastSpeed.t > this.speedStaleSec) return null
    return this.lastSpeed.mps
  }

  /**
   * 速さが分かるとき：速さで入り、「止まってから歩く速さ」か「遅いまま 2分」で出る。動きでは入りも出もしない。
   * 時間は、届いた速さの時刻で数える（速さは 1秒ごと、動きは 0.5秒ごとに届くため）
   */
  private updateBySpeed(onFoot: boolean): void {
    const lastT = this.lastSpeed!.t // freshSpeed が null でないので、lastSpeed はある（! は「null でない」と型に伝える）
    if (!onFoot && this.fastSince !== null && lastT - this.fastSince >= this.vehicleSpeedSec) {
      this.inVehicle = true
      this.enteredBySpeed = true
    }
    if (!this.inVehicle || this.slowSince === null) return
    // 止まってから、歩く速さが続いた：体の動き（スマホの操作・バッグの中）によらず、歩いているとみなす（ADR-006）。
    // 速さは 1秒ごとなので、20秒続いた＝最初と最後の時刻の差が 19秒以上
    const walkedAway = this.stoppedLongEnough && this.walkPaceSince !== null && lastT - this.walkPaceSince + 1 >= this.speedExitWalkSec
    if (walkedAway || lastT - this.slowSince >= this.exitSlowSec) this.inVehicle = false
  }

  /** 速さが分からないとき：直近の大半が「乗り物らしい」で入り、続けて歩くと出る（#56 のまま） */
  private updateByMotion(walkedSec: number): void {
    // 窓が埋まるまで（最初の 10秒）は、乗り物とみなさない。数件だけで決めると、ぶれやすい
    if (!this.inVehicle && this.motionReady() && this.recent.fraction((a) => a === 'vehicle') >= this.vehicleFraction) {
      this.inVehicle = true
      this.enteredBySpeed = false
    }
    if (walkedSec >= this.exitWalkSec) this.inVehicle = false
  }
}
