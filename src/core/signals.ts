/**
 * センサーから届く信号の型。
 *
 * 特徴量の計算（src/core/）と入力（src/sensors/）の両方が使うので、core に置く。
 * core は sensors を import できない決まり（tests/architecture.test.ts）なので、
 * 共通の型は core 側に置き、sensors が core を import する向きにそろえる。
 */

/** 3次元のベクトル（x, y, z）。Ruby でいえば Data.define(:x, :y, :z) に近い */
export interface Vec3 {
  x: number
  y: number
  z: number
}

/**
 * 加速度・ジャイロの1回分の計測。
 *
 * - accel：重力を含む加速度（m/s²）。ブラウザの DeviceMotionEvent.accelerationIncludingGravity に対応する。
 *   重力を除いた値（acceleration）は機種によって取れないことがあり、ピッチ角（傾き）の計算にも
 *   重力の向きが要るので、重力込みの値を使う（docs/design/adr-002-sensor-source.md）。
 * - rotationRate：回転の速さ（度/秒）。DeviceMotionEvent.rotationRate の alpha・beta・gamma を
 *   それぞれ z・x・y に対応させる。
 */
export interface MotionSample {
  /** 計測を始めてからの時刻（秒） */
  t: number
  accel: Vec3
  rotationRate: Vec3
}

/**
 * 移動の速さの1回分（#82、ADR-003 の ①）。GPS の受信機が直接はかった速さ（ドップラー効果）で、
 * 位置の差分から求めたものではない。緯度経度は持たない（受け取った場所で捨てる）。
 *
 * speedMps が null のときは、位置は届いたが速さが付いていなかった（取りかけの直後など）。
 */
export interface SpeedSample {
  /** 計測を始めてからの時刻（秒） */
  t: number
  /** 速さ（m/s）。分からなければ null */
  speedMps: number | null
  /** 位置の精度（m）。記録モード（#21）で、速さがどれだけ確かかを見るために残す。分からなければ省く */
  accuracyM?: number
  /**
   * 前の位置からの距離（m）と、前の位置からの秒数（#118）。緯度経度の代わりに残す相対の値で、どこにいたかは分からない。
   * 地下で速さが 0 で届いても、動いたかを見るため。最初の位置では省く。判定にはまだ使わない（Spike で確かめる）
   */
  moveM?: number
  moveSec?: number
  /**
   * 地下に入った点（精度が粗くなる直前の良い位置）からの、まっすぐの距離（m）と秒数（#130）。地上では省く。
   * 入った点の緯度経度は残さない。判定にはまだ使わない（#112 で確かめる）
   */
  fromEntryM?: number
  fromEntrySec?: number
}

/**
 * 位置の 1回分（#185）。**記録モードだけ**で使う。見守り（リリースするアプリ）は緯度経度を残さない（ADR-003 の追記）。
 * 地下鉄で位置が飛ぶ様子を、あとから再生して確かめるため（#186・#187）
 */
export interface PositionSample {
  /** 計測を始めてからの時刻（秒） */
  t: number
  latitude: number
  longitude: number
  /** 位置の精度（m） */
  accuracyM: number
  /** 高さ（m）。分からなければ省く */
  altitudeM?: number
  /** 進む向き（北から時計回りの度）。分からなければ省く */
  headingDeg?: number
  /** GPS がはかった速さ（m/s）。分からなければ省く */
  speedMps?: number
}

/**
 * 気圧の 1回分（#185）。地下へ 10m 下がると、約 1.2 hPa 上がる。天気による変わり方は、1時間に 1 hPa ほどとゆっくり（#186）
 */
export interface PressureSample {
  t: number
  hPa: number
}

/**
 * 衛星の受かり方の 1回分（#185）。地下・建物の中では、位置に使えた衛星の数と、受かる強さ（dB-Hz）が急に落ちる（#186）
 */
export interface GnssSample {
  t: number
  /** 見えている衛星の数 */
  visible: number
  /** 位置を求めるのに使った衛星の数 */
  used: number
  /** 使った衛星の受かる強さの平均（dB-Hz）。使った衛星がなければ省く */
  meanCn0Used?: number
  /** 見えている衛星の受かる強さの最大（dB-Hz） */
  maxCn0: number
}
