/**
 * ブラウザの devicemotion イベントを、MotionSample（src/core/signals.ts）に変換する（#14）。
 *
 * ブラウザの型（DeviceMotionEvent）を直接使わず、必要な項目だけを持つ形で受け取る。
 * Node のテストで、手で作った値を渡して確かめられるようにするため。
 *
 * | ブラウザの値 | MotionSample | 単位 |
 * |---|---|---|
 * | accelerationIncludingGravity の x・y・z | accel の x・y・z | m/s²（重力込み。ADR-002） |
 * | rotationRate の beta・gamma・alpha | rotationRate の x・y・z | 度/秒 |
 * | timeStamp（performance.now() と同じ時計、ミリ秒） | t（計測開始からの秒） | 秒 |
 */
import type { MotionSample } from '../core/signals.ts'

/** DeviceMotionEvent のうち、使う項目だけ。null は「この端末では取れない」 */
export interface DeviceMotionLike {
  timeStamp: number
  accelerationIncludingGravity: { x: number | null; y: number | null; z: number | null } | null
  rotationRate: { alpha: number | null; beta: number | null; gamma: number | null } | null
}

/**
 * 1回分のイベントを変換する。加速度が取れないイベントは null（使わない）。
 * 回転が取れない端末（ジャイロがない）では、回転を 0 とする
 *
 * @param startedAtMs 計測を始めた時刻（performance.now() の値）
 */
export function toMotionSample(event: DeviceMotionLike, startedAtMs: number): MotionSample | null {
  const a = event.accelerationIncludingGravity
  if (!a || a.x === null || a.y === null || a.z === null) return null
  const r = event.rotationRate
  return {
    t: (event.timeStamp - startedAtMs) / 1000,
    accel: { x: a.x, y: a.y, z: a.z },
    // `?? 0` は、左が null か undefined のときだけ 0 にする（Ruby の `r&.beta || 0` に近いが、0 をそのまま残す）
    rotationRate: { x: r?.beta ?? 0, y: r?.gamma ?? 0, z: r?.alpha ?? 0 },
  }
}
