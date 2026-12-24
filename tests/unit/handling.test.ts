/**
 * スマホを操作しているか（src/core/handling.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #103）
 * - このアプリが前に出ている間は、ずっと操作中（画面を見ている＝手に持っている）
 * - 画面へのタッチのあと 5秒は操作中。裏に回る直前のタッチ（記録を止める・画面を消す）も含む
 * - 知らせがまだないときは、操作していない（画面を消して見守るのが、本来の使い方）
 *
 * 単体テスト：知らせを手で並べて渡す。操作中に Lv.2 がどう変わるかは tests/unit/alertLevel.test.ts、
 * 合成シナリオでの動きは tests/integration/alert-level.test.ts。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { HandlingTracker } from '../../src/core/handling.ts'

describe('HandlingTracker：スマホを操作しているか（#103）', () => {
  it('知らせがまだなければ、操作していない', () => {
    assert.equal(new HandlingTracker().isHandling(10), false)
  })

  it('このアプリが前に出ている間はずっと操作中。裏に回ったら操作していない', () => {
    const tracker = new HandlingTracker()
    tracker.push({ t: 10, action: 'visible' })
    assert.equal(tracker.isHandling(100), true)
    tracker.push({ t: 100, action: 'hidden' })
    assert.equal(tracker.isHandling(101), false)
  })

  it('タッチのあと 5秒は、裏に回っても操作中（記録を止めるボタンを押して、画面を消した直後）', () => {
    const tracker = new HandlingTracker()
    tracker.push({ t: 10, action: 'visible' })
    tracker.push({ t: 20, action: 'touch' })
    tracker.push({ t: 21, action: 'hidden' })
    assert.equal(tracker.isHandling(25), true)
    assert.equal(tracker.isHandling(25.5), false)
  })

  it('タッチのあとの時間は、touchHoldSec で変えられる', () => {
    const tracker = new HandlingTracker({ touchHoldSec: 2 })
    tracker.push({ t: 20, action: 'touch' })
    assert.equal(tracker.isHandling(22), true)
    assert.equal(tracker.isHandling(22.5), false)
  })
})
