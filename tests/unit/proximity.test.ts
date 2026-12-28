/**
 * 接近センサーの知らせの扱い（src/core/proximity.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #37・ADR-009）
 * - ある時刻の読みは、最後に届いた知らせの状態。ただし古すぎれば（STALE_SEC 秒より前）「分からない」
 *   （外付けのセンサーは、いつも届くとは限らない。届かない間を「人はいない」とみなさないため）
 * - 一度も届いていなければ「分からない」
 * - 記録に残すのは、状態が変わったときと、同じ状態でも KEEP_EVERY_SEC 秒ごと（届いていることも残すため）
 * - 知らせが届かなかった区間を、記録の長さの中で正しく切り出せる（始め・途中・終わり）
 *
 * RSpec でいえば、ProximitySample という値と、それを読む関数の振る舞いの仕様。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { KEEP_EVERY_SEC, type ProximitySample, proximityAt, proximityGaps, STALE_SEC, shouldKeep } from '../../src/core/proximity.ts'

const sample = (t: number, state: ProximitySample['state']): ProximitySample => ({ t, device: 'switchbot-presence', state })

describe('proximity：ある時刻の読み', () => {
  const samples = [sample(2, 'absent'), sample(6, 'present'), sample(30, 'absent')]

  it('最後に届いた知らせの状態を返す', () => {
    assert.equal(proximityAt(samples, 3), 'absent')
    assert.equal(proximityAt(samples, 6), 'present')
    assert.equal(proximityAt(samples, 6 + STALE_SEC), 'present') // ちょうど STALE_SEC 秒はまだ使う
  })

  it('最後の知らせが STALE_SEC 秒より古い・一度も届いていないときは、分からない', () => {
    assert.equal(proximityAt(samples, 6 + STALE_SEC + 0.1), 'unknown') // 6秒から 30秒まで届いていない
    assert.equal(proximityAt(samples, 1), 'unknown') // 最初の知らせの前
    assert.equal(proximityAt([], 100), 'unknown')
  })
})

describe('proximity：記録に残すか', () => {
  it('最初の知らせ・状態が変わったとき・同じ状態で KEEP_EVERY_SEC 秒たったときだけ残す', () => {
    assert.equal(shouldKeep(null, sample(0, 'absent')), true)
    assert.equal(shouldKeep(sample(0, 'absent'), sample(1, 'absent')), false)
    assert.equal(shouldKeep(sample(0, 'absent'), sample(1, 'present')), true)
    assert.equal(shouldKeep(sample(0, 'absent'), sample(KEEP_EVERY_SEC, 'absent')), true)
  })
})

describe('proximity：届かなかった区間', () => {
  it('始めから最初の知らせまで・STALE_SEC 秒より長い空白・最後の知らせのあとを返す', () => {
    const samples = [sample(3, 'absent'), sample(8, 'absent'), sample(40, 'present')]
    assert.deepEqual(proximityGaps(samples, 60), [
      { startSec: 0, endSec: 3 },
      { startSec: 8 + STALE_SEC, endSec: 40 },
      { startSec: 40 + STALE_SEC, endSec: 60 },
    ])
  })

  it('一度も届かなければ、記録の全体が届かなかった区間', () => {
    assert.deepEqual(proximityGaps([], 30), [{ startSec: 0, endSec: 30 }])
  })

  it('間を空けずに届き続けたなら、区間はない', () => {
    assert.deepEqual(proximityGaps([sample(0, 'absent'), sample(5, 'absent'), sample(10, 'present')], 12), [])
  })
})
