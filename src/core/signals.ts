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
