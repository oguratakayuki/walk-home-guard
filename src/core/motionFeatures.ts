/**
 * 動きの特徴量。加速度・ジャイロの値を、直近 2秒の窓で、0.5秒ごとに7つの数値にまとめる。
 *
 * | 特徴量         | 意味                                         | 想定する変化                   |
 * |----------------|----------------------------------------------|--------------------------------|
 * | accelMean      | 加速度ノルムの平均（m/s²。重力を含むので約 9.8） | 走ると少し上がる               |
 * | accelStd       | 加速度ノルムの標準偏差（m/s²）。揺れの大きさ   | 走ると大きくなる               |
 * | jerkMax        | ジャーク（加速度の変化の速さ、m/s³）の最大値   | 引っ張られる・ぶつかる         |
 * | stepHz         | 歩行のリズム（1秒あたりの歩数）。歩いていなければ 0 | 走り出す・立ち止まる     |
 * | stepStrength   | リズムのはっきりさ（自己相関の山の高さ、0〜1） | 歩く・走ると 1 に近い          |
 * | gyroMean       | 回転の速さ（ジャイロのノルム、度/秒）の平均    | 急に振り向く・スマホを落とす   |
 * | pitchChangeDeg | 窓の最初と最後の、スマホの傾き（ピッチ角）の差 | 構え直す・落とす               |
 * | gyroRepeat     | 回転のくり返しの強さ（0〜1）。直近 **4秒** で見る | 手に持って腕を振ると 1 に近い。もみ合いは低い |
 *
 * gyroRepeat は異常スコアには入れない（featureVector.ts）。「もみ合いらしい」動きが、腕を振って歩いているのかを
 * 見直すのに使う（activityReview.ts、#120）。腕の振りは約 0.9Hz（2歩で1往復）なので、2秒の窓では 2回分もなく測れない。
 *
 * 流れ：届いた値を、窓の中で一定の間隔（50Hz）に並べ直してから計算する。
 * センサーの周波数（機種で 50〜100Hz と違う）や、届く間隔の揺らぎで結果が変わらないようにするため。
 * 式と、パラメータを選んだ理由は docs/05-math.md の 2。
 */
import type { MotionSample, Vec3 } from './signals.ts'

export interface MotionFeatures {
  /** 窓の終わりの時刻（秒）。音の特徴量と同じく 0.5秒の倍数 */
  t: number
  accelMean: number
  accelStd: number
  jerkMax: number
  stepHz: number
  stepStrength: number
  gyroMean: number
  pitchChangeDeg: number
  /** 回転のくり返しの強さ（0〜1）。直近 4秒の、回転の軸ごとの自己相関の山のうち、いちばん高いもの（#120） */
  gyroRepeat: number
}

export interface MotionFeatureOptions {
  /** 窓の長さ（秒）。既定 2 */
  windowSec?: number
  /** 特徴量を出す周期（秒）。既定 0.5（音の特徴量とそろえる） */
  blockSec?: number
}

/**
 * 並べ直す間隔（Hz）。対象の機種で最も遅いセンサー（50Hz）に合わせる。
 * 歩行のリズム（〜3.5Hz）や、ジャークを見る 0.1秒の幅を表すには十分
 */
const GRID_HZ = 50
/** ジャークを求める幅（秒）。0.1秒前との差を見る（下の jerkMax の説明） */
const JERK_SPAN_SEC = 0.1
/** 歩行のリズムとして探す範囲（Hz）。ゆっくり歩く 1Hz から、速く走る 3.5Hz まで */
const STEP_MIN_HZ = 1
const STEP_MAX_HZ = 3.5
/**
 * 2歩ぶんの周期（左右の足で1往復）として探す下限（Hz）。1.6歩/秒（ゆっくり歩く）の半分。
 * これより長い周期は、窓（2秒）の中で重なる部分が短く、雑音で山ができやすい。
 * スマホをポケット・バッグに入れると、左右の足で揺れ方が違い、2歩ぶんの山のほうが高くなる（#83）
 */
const STRIDE_MIN_HZ = 0.8
/**
 * 2歩ぶんの山の半分の位置に、これ以上の自己相関の山があれば、半分を1歩とする（#83）。
 * 0 より上にすると、雑音でたまたまできた山を拾い、止まっている・バスの中で「歩く」が出た（合成データ）
 */
const MIN_HALF_STRENGTH = 0.25
/** 自己相関の山がこれより低ければ「リズムがない（歩いていない）」とみなし、stepHz を 0 にする */
const MIN_STEP_STRENGTH = 0.5
/** ピッチ角を求めるとき、加速度を平均する長さ（秒）。歩く揺れをならして、重力の向きだけを取り出す */
const PITCH_AVERAGE_SEC = 0.5
/**
 * 回転のくり返しを見る窓（秒）と、探す周期の範囲（Hz）。腕の振り（約 0.9Hz）を 3回以上含む長さにする（#120）。
 * 窓が埋まるまで（見守りを始めて 4秒）は、埋まっていない前の部分を最初の値で埋めるので、くり返しは低く出る
 */
const REPEAT_WINDOW_SEC = 4
const REPEAT_MIN_HZ = 0.5
const REPEAT_MAX_HZ = 3

/**
 * 加速度・ジャイロの値を1件ずつ受け取り、0.5秒ごとに特徴量を返す。
 *
 * 窓の区切りは、届いた件数ではなく時刻で決める（Issue #8）。最初の値から 2秒たって、
 * 窓が埋まってから出し始める。時刻 T の特徴量は、[T − 2秒, T) の値だけで決まる。
 * 時刻 T 以降の値が届いた時点で、時刻 T の窓を締める。
 *
 * 使い方：
 *   const extractor = new MotionFeatureExtractor()
 *   for (const sample of samples) for (const f of extractor.push(sample)) console.log(f.stepHz)
 */
export class MotionFeatureExtractor {
  private readonly windowSec: number
  private readonly blockSec: number
  /** 古い値を捨てずに持つ長さ（秒）。窓（2秒）と、回転のくり返しの窓（4秒）の長いほう */
  private readonly keepSec: number

  /** まだ使う値。先頭は、次の窓の始まりより前の最後の値（補間に使う） */
  private samples: MotionSample[] = []
  /** 次に締める窓の番号。窓の終わりの時刻は nextBlock × blockSec（足し算を繰り返して誤差がたまらないように） */
  private nextBlock: number | null = null

  constructor(options: MotionFeatureOptions = {}) {
    this.windowSec = options.windowSec ?? 2
    this.blockSec = options.blockSec ?? 0.5
    this.keepSec = Math.max(this.windowSec, REPEAT_WINDOW_SEC)
  }

  /** 値を1件渡す。これで締められた窓の特徴量を、古い順に返す（0件のこともある） */
  push(sample: MotionSample): MotionFeatures[] {
    // 最初の値で、最初に締める窓を決める。窓が埋まる時刻（最初の値 + 2秒）以降の、最初の 0.5秒の倍数
    // `??=` は「null なら代入する」。Ruby の ||= にあたる
    this.nextBlock ??= Math.ceil((sample.t + this.windowSec) / this.blockSec - 1e-9)
    this.samples.push(sample)

    const results: MotionFeatures[] = []
    while (sample.t >= this.nextBlock * this.blockSec) {
      results.push(this.finishWindow(this.nextBlock * this.blockSec))
      this.nextBlock += 1
    }
    this.discardUsed()
    return results
  }

  /** 時刻 end で終わる窓の特徴量を作る */
  private finishWindow(end: number): MotionFeatures {
    const accel = this.resample(end, this.windowSec, (s) => s.accel)
    const rotation = this.resample(end, this.windowSec, (s) => s.rotationRate)
    const accelNorm = accel.map(norm)
    const { stepHz, stepStrength } = stepRhythm(accelNorm)
    return {
      t: end,
      accelMean: mean(accelNorm),
      accelStd: standardDeviation(accelNorm),
      jerkMax: jerkMax(accel),
      stepHz,
      stepStrength,
      gyroMean: mean(rotation.map(norm)),
      pitchChangeDeg: pitchChange(accel),
      gyroRepeat: gyroRepeat(this.resample(end, REPEAT_WINDOW_SEC, (s) => s.rotationRate)),
    }
  }

  /**
   * 窓 [end − windowSec, end) の値を、50Hz の格子の上に並べ直す（直線で補間する）。
   * 格子の点の前後に届いた2つの値を、時刻の近さで按分する。
   * 窓の始まりより前に値がなければ、最初の値をそのまま使う
   */
  private resample(end: number, windowSec: number, pick: (s: MotionSample) => Vec3): Vec3[] {
    const start = end - windowSec
    const gridSize = Math.round(windowSec * GRID_HZ)
    const grid: Vec3[] = []
    let i = 0
    for (let j = 0; j < gridSize; j++) {
      const t = start + j / GRID_HZ
      // 格子の時刻 t を挟む2つの値 samples[i], samples[i + 1] を探す（時刻は増える一方なので、i は戻らない）
      while (i + 1 < this.samples.length && this.samples[i + 1].t <= t) i++
      const before = this.samples[i]
      const after = this.samples[Math.min(i + 1, this.samples.length - 1)]
      const span = after.t - before.t
      // 按分の重み（0 なら before、1 なら after）。範囲の外は端の値にそろえる
      const w = span > 0 ? Math.min(1, Math.max(0, (t - before.t) / span)) : 0
      const a = pick(before)
      const b = pick(after)
      grid.push({ x: a.x + w * (b.x - a.x), y: a.y + w * (b.y - a.y), z: a.z + w * (b.z - a.z) })
    }
    return grid
  }

  /** 次の窓の補間に要らなくなった古い値を捨てる。次の窓（長いほう）の始まりより前の値は、最後の1件だけ残す */
  private discardUsed(): void {
    const nextStart = (this.nextBlock ?? 0) * this.blockSec - this.keepSec
    let drop = 0
    while (drop + 1 < this.samples.length && this.samples[drop + 1].t <= nextStart) drop++
    if (drop > 0) this.samples = this.samples.slice(drop)
  }
}

// ---- 計算の部品（どれも、50Hz の格子に並べ直した窓の値を受け取る） ----

function norm(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z)
}

function mean(values: number[]): number {
  return values.reduce((sum, v) => sum + v, 0) / values.length
}

function standardDeviation(values: number[]): number {
  const m = mean(values)
  return Math.sqrt(mean(values.map((v) => (v - m) ** 2)))
}

/**
 * ジャークの最大値：0.1秒前との加速度の差（ベクトルの差の大きさ）を 0.1秒で割ったもの。
 *
 * 隣どうしの値の差（1/50秒）で割ると、センサーの雑音が 1/50秒 で割られて大きくなり、
 * 歩くだけで「鋭い動き」に見えてしまう。引っ張られる・ぶつかるといった動きは 0.1秒くらいの
 * 長さがあるので、0.1秒の幅で見ても捉えられる。
 * 0.1秒の幅で差をとることは、0.1秒の移動平均をとってから隣どうしの差をとることと同じ。
 */
function jerkMax(accel: Vec3[]): number {
  const span = Math.round(JERK_SPAN_SEC * GRID_HZ)
  let max = 0
  for (let j = span; j < accel.length; j++) {
    const a = accel[j]
    const b = accel[j - span]
    max = Math.max(max, Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) / JERK_SPAN_SEC)
  }
  return max
}

/**
 * 歩行のリズム：加速度ノルムの自己相関で、1歩の周期（ずらし幅）を探す。
 *
 * 自己相関 r(L) は、波形と、それを L だけずらした波形が、どれだけ同じ形か（−1〜1）。
 * 歩くと1歩ごとに同じ揺れが繰り返すので、1歩の周期だけずらしたところで r が山になる。
 * 1Hz〜3.5Hz に当たるずらし幅の範囲で山を探し、
 * - 山の位置 → stepHz（周期の逆数）
 * - 山の高さ → stepStrength（リズムのはっきりさ）
 * とする。山が低い（0.5 未満）なら、歩いていないとみなして stepHz を 0 にする。
 *
 * 周期の2倍・3倍のずらし幅でも山ができる（2歩ずらしても同じ形）。いちばん高い山を選ぶと、
 * 雑音のぐあいで2倍の山を選び、リズムが半分に見えることがある。
 * そこで、いちばん高い山の 9割以上の高さがある山のうち、ずらし幅が最も小さいものを選ぶ。
 *
 * それでも、スマホをポケット・バッグに入れて歩くと、左右の足で揺れ方が違うため、1歩ぶんの山が
 * 2歩ぶんの山の 9割に届かないことがある（実機 2026-12-22：歩いている間のリズムの中央値が 1.02歩/秒）。
 * そこで、2歩ぶんの周期（0.8Hz まで）も探し、選んだ山のちょうど半分のずらし幅にも、はっきりした山
 * （自己相関 0.25 以上）があれば、その半分を1歩の周期とする。
 * 半分に山がなければ、1Hz 未満の山は歩行として扱わない（電車の横揺れ 約0.7Hz などを、歩行と取り違えないため）。
 */
function stepRhythm(accelNorm: number[]): { stepHz: number; stepStrength: number } {
  const m = mean(accelNorm)
  const x = accelNorm.map((v) => v - m)
  const minLag = Math.floor(GRID_HZ / STEP_MAX_HZ)
  const maxLag = Math.min(Math.ceil(GRID_HZ / STRIDE_MIN_HZ), x.length - 2)
  const maxStepLag = Math.ceil(GRID_HZ / STEP_MIN_HZ)

  // r[L]：ずらし幅 L の自己相関。山の左右の値も使うので、範囲の1つ外まで求める
  const r = new Map<number, number>()
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) r.set(lag, autocorrelation(x, lag))
  // Map#get は、ない番号だと undefined を返すので、`!` で「必ずある」と型に伝える（上で全部入れている）
  const at = (lag: number) => r.get(lag)!

  // 山（左右より高いところ）を集める
  const peaks: number[] = []
  for (let lag = minLag; lag <= maxLag; lag++) {
    if (at(lag) >= at(lag - 1) && at(lag) > at(lag + 1)) peaks.push(lag)
  }
  if (peaks.length === 0) return { stepHz: 0, stepStrength: 0 }

  const highest = Math.max(...peaks.map(at))
  // いちばん高い山でも低ければ、歩いていない。ここで返さないと、山がすべて負のとき
  // （止まっている状態から、急に不規則な大きな動きになった窓など）、0.9 × 負の数 は元の数より大きいので
  // 下の find が何も見つけられず、NaN になる（#56 の合成データ「もみ合い」で見つかった）
  if (highest < MIN_STEP_STRENGTH) return { stepHz: 0, stepStrength: Math.max(0, highest) }
  // find は条件に合う最初の要素。peaks はずらし幅の小さい順なので、最も短い周期の山になる。Ruby の find / detect
  const chosen = peaks.find((p) => at(p) >= 0.9 * highest)!
  const stepStrength = at(chosen)
  // 選んだ山の半分のずらし幅（±2点）にも、はっきりした山があれば、選んだのは2歩ぶん。半分を1歩とする
  const half = peaks.find((p) => Math.abs(p - chosen / 2) <= 2 && at(p) >= MIN_HALF_STRENGTH)
  const lag = half ?? chosen
  if (lag > maxStepLag) return { stepHz: 0, stepStrength }

  // 格子の間隔（1/50秒）より細かく山の位置を求める：山とその左右の3点を通る放物線の頂点
  // （1.8Hz の歩行は 27.8 点ごとなので、整数の位置だけだと 1.79Hz か 1.85Hz になってしまう）
  const left = at(lag - 1)
  const right = at(lag + 1)
  const curvature = left - 2 * at(lag) + right
  const shift = curvature < 0 ? (0.5 * (left - right)) / curvature : 0
  return { stepHz: GRID_HZ / (lag + shift), stepStrength }
}

/**
 * ずらし幅 lag の自己相関（正規化したもの）。重なる部分だけで計算し、
 * それぞれの部分の大きさで割って −1〜1 にする。値がすべて同じ（揺れがない）ときは 0
 */
function autocorrelation(x: number[], lag: number): number {
  let product = 0
  let headEnergy = 0
  let tailEnergy = 0
  for (let n = 0; n + lag < x.length; n++) {
    product += x[n] * x[n + lag]
    headEnergy += x[n] ** 2
    tailEnergy += x[n + lag] ** 2
  }
  const scale = Math.sqrt(headEnergy * tailEnergy)
  return scale > 0 ? product / scale : 0
}

/**
 * ピッチ角の変化：窓の最初の 0.5秒と最後の 0.5秒で、スマホの傾きがどれだけ変わったか（度）。
 *
 * 重力を含む加速度を 0.5秒平均すると、歩く揺れが打ち消し合って、重力の向き（スマホの傾き）が残る。
 * ピッチ角は、画面の上下の向き（y）が水平からどれだけ起きているか：atan2(y, √(x² + z²))。
 * 画面を見ながら手に持つと 60° 前後、机に置くと 0°、耳に当てると 90° 前後になる。
 */
function pitchChange(accel: Vec3[]): number {
  const count = Math.round(PITCH_AVERAGE_SEC * GRID_HZ)
  return Math.abs(pitchDeg(averageVec(accel.slice(-count))) - pitchDeg(averageVec(accel.slice(0, count))))
}

function averageVec(vectors: Vec3[]): Vec3 {
  return { x: mean(vectors.map((v) => v.x)), y: mean(vectors.map((v) => v.y)), z: mean(vectors.map((v) => v.z)) }
}

function pitchDeg(gravity: Vec3): number {
  return (Math.atan2(gravity.y, Math.hypot(gravity.x, gravity.z)) * 180) / Math.PI
}

/**
 * 回転のくり返しの強さ（#120）：回転の軸（x・y・z）ごとに自己相関を求め、0.5〜3Hz の範囲の山のうち、いちばん高いもの。
 *
 * 手に持って腕を振って歩くと、腕は振り子のように前後に回るので、回転のどれかの軸が同じ形をくり返す（実機で 0.97〜0.98）。
 * もみ合いは向きも強さも不規則なので低い（合成のもみ合いで 0.33〜0.37）。
 * 軸ごとに見るのは、大きさ（ノルム）にすると、前と後ろに振るたびに同じ値になり、周期が半分に見えるため。
 * 山がなければ 0（負の山も 0 にそろえる）
 */
function gyroRepeat(rotation: Vec3[]): number {
  const minLag = Math.floor(GRID_HZ / REPEAT_MAX_HZ)
  const maxLag = Math.min(Math.ceil(GRID_HZ / REPEAT_MIN_HZ), rotation.length - 2)
  let best = 0
  for (const axis of ['x', 'y', 'z'] as const) {
    const values = rotation.map((v) => v[axis])
    const m = mean(values)
    const x = values.map((v) => v - m)
    let previous = autocorrelation(x, minLag - 1)
    let current = autocorrelation(x, minLag)
    for (let lag = minLag; lag <= maxLag; lag++) {
      const next = autocorrelation(x, lag + 1)
      // 山（左右より高いところ）だけを見る。ずらし幅が小さいところの、ただの「なだらかさ」を拾わないため
      if (current >= previous && current > next) best = Math.max(best, current)
      previous = current
      current = next
    }
  }
  return best
}
