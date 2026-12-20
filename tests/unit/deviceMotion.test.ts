/**
 * devicemotion イベントの変換（src/sensors/deviceMotion.ts、#14）の単体テスト。
 *
 * 何を：ブラウザのイベントの値を、MotionSample の軸・単位・時刻に正しく移すこと。取れない値の扱い。
 * 何のために：軸（alpha・beta・gamma と x・y・z）や、時刻の基準（performance.now() と計測開始）の取り違えは、
 *            特徴量のテストでは気づきにくく、実機で初めて「回転が出ない」「時刻が合わない」になる。
 * 何を担保するか：signals.ts の決まり（beta → x、gamma → y、alpha → z。加速度は重力込み）どおりに変換される。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type DeviceMotionLike, toMotionSample } from '../../src/sensors/deviceMotion.ts'

const event = (overrides: Partial<DeviceMotionLike> = {}): DeviceMotionLike => ({
  timeStamp: 1500,
  accelerationIncludingGravity: { x: 0.1, y: 8.5, z: 4.9 },
  rotationRate: { alpha: 30, beta: 10, gamma: 20 },
  ...overrides,
})

describe('toMotionSample：devicemotion を MotionSample にする', () => {
  it('時刻は、計測を始めた時刻（performance.now() の値）からの秒', () => {
    assert.equal(toMotionSample(event({ timeStamp: 1500 }), 1000)?.t, 0.5)
  })

  it('加速度は重力込みの値をそのまま、回転は beta → x、gamma → y、alpha → z', () => {
    const sample = toMotionSample(event(), 1000)
    assert.deepEqual(sample?.accel, { x: 0.1, y: 8.5, z: 4.9 })
    assert.deepEqual(sample?.rotationRate, { x: 10, y: 20, z: 30 })
  })

  it('加速度が取れないイベントは使わない（null）', () => {
    assert.equal(toMotionSample(event({ accelerationIncludingGravity: null }), 0), null)
    assert.equal(toMotionSample(event({ accelerationIncludingGravity: { x: 1, y: null, z: 1 } }), 0), null)
  })

  it('回転が取れない端末（ジャイロがない）では、回転を 0 にする', () => {
    assert.deepEqual(toMotionSample(event({ rotationRate: null }), 0)?.rotationRate, { x: 0, y: 0, z: 0 })
  })
})
