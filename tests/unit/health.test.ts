/**
 * センサーの停止の検知（src/sensors/health.ts、#14）の単体テスト。
 *
 * 何を：音・動きの最後に届いた時刻から 2秒を超えたら「止まっている」とし、変わったときだけ知らせること。
 * 何のために：片方のセンサーが止まると、パイプラインの判定がまったく出なくなる。見守り画面（#15）で気づけるようにする。
 * 何を担保するか：止まった・戻ったを、ハートビート（1秒ごと）の確かめで、2〜3秒以内に知らせる。
 *                同じ状態の間は、知らせを繰り返さない。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { HealthMonitor, hasSound } from '../../src/sensors/health.ts'

describe('HealthMonitor：センサーが止まっていないか', () => {
  it('両方が届いていれば、止まっていない。最初の確かめは、変化として知らせる', () => {
    const health = new HealthMonitor()
    health.onAudio(0.5)
    health.onMotion(0.9)
    assert.deepEqual(health.check(1), { t: 1, audioStalled: false, motionStalled: false, changed: true })
    health.onAudio(1.5)
    health.onMotion(1.9)
    assert.equal(health.check(2).changed, false)
  })

  it('動きが 2秒を超えて届かなければ、動きだけが止まっている', () => {
    const health = new HealthMonitor()
    health.onMotion(1)
    health.check(1)
    health.onAudio(3.5)
    assert.equal(health.check(3).motionStalled, false) // 2秒ちょうどは、まだ止まっていない
    const h = health.check(4)
    assert.deepEqual([h.audioStalled, h.motionStalled, h.changed], [false, true, true])
  })

  it('一度も届かなければ、計測開始から 2秒を超えたところで止まっている（許可されていない・センサーがない）', () => {
    const health = new HealthMonitor()
    health.onAudio(2.5)
    assert.equal(health.check(2).motionStalled, false)
    assert.equal(health.check(3).motionStalled, true)
  })

  it('また届けば、戻ったことを知らせる', () => {
    const health = new HealthMonitor()
    health.onAudio(1)
    health.onMotion(1)
    health.check(5) // 両方止まっている
    health.onAudio(5.5)
    health.onMotion(5.6)
    assert.deepEqual(health.check(6), { t: 6, audioStalled: false, motionStalled: false, changed: true })
  })
})

describe('hasSound：0 だけの音を「届いていない」と見分ける', () => {
  /**
   * Android は、裏に回ったアプリのマイクに、止めずに 0 だけの音を渡す。かたまりが届くだけで「届いている」とすると、
   * 画面を消して音が取れていないのに気づけない（#14 の実機の確認で判明）
   */
  it('すべて 0 なら false、1つでも 0 でなければ true（とても小さな値でも）', () => {
    assert.equal(hasSound(new Float32Array(1024)), false)
    const quiet = new Float32Array(1024)
    quiet[500] = 1e-7
    assert.equal(hasSound(quiet), true)
  })
})
