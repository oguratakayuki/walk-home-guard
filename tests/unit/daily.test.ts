/**
 * デイリーの材料のまとめ方（scripts/pm/daily.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #87）
 * - 今日を含むスプリントを、ボードの Iteration（開始日と日数）から正しく選ぶ。週の境目（日曜 → 月曜）でずれない
 * - スプリントの残りの日数を、今日を含めて数える
 * - スプリントの Issue のコメントから、前回のデイリーの記録（見出し「## デイリー」）の時刻を見つける。
 *   ほかのコメント（着手・見積もりの見直しなど）は数えない
 *
 * gh・git を呼ぶ部分（daily-status.ts）は、外の状態に依存するのでテストしない。
 * RSpec でいえば、PORO のメソッドだけを spec にし、API を呼ぶ部分は手で動かして確かめる形。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { addDays, type BoardItem, countByStatus, currentIteration, daysLeft, lastDailyAt, sumHours } from '../../scripts/pm/daily.ts'

const SPRINTS = [
  { id: 'a', title: 'Sprint 1', startDate: '2026-12-21', duration: 7 },
  { id: 'b', title: 'Sprint 2', startDate: '2026-12-28', duration: 7 },
]

describe('currentIteration・daysLeft：今日を含むスプリント', () => {
  it('開始日（月曜）から最終日（日曜）までは同じスプリント。翌月曜は次のスプリント', () => {
    assert.equal(currentIteration(SPRINTS, '2026-12-21')?.title, 'Sprint 1')
    assert.equal(currentIteration(SPRINTS, '2026-12-27')?.title, 'Sprint 1')
    assert.equal(currentIteration(SPRINTS, '2026-12-28')?.title, 'Sprint 2')
  })

  it('どのスプリントにも入らない日は null（ボードにスプリントを足す必要がある）', () => {
    assert.equal(currentIteration(SPRINTS, '2027-01-04'), null)
    assert.equal(currentIteration(SPRINTS, '2026-12-20'), null)
  })

  it('残りの日数は今日を含めて数える（火曜なら 6日、日曜なら 1日）', () => {
    assert.equal(daysLeft(SPRINTS[0], '2026-12-22'), 6)
    assert.equal(daysLeft(SPRINTS[0], '2026-12-27'), 1)
  })

  it('月・年をまたいで日を足せる', () => {
    assert.equal(addDays('2026-12-28', 7), '2027-01-04')
  })
})

describe('lastDailyAt：前回のデイリーの記録', () => {
  it('見出し「## デイリー」で始まるコメントのうち、いちばん新しい時刻を返す', () => {
    const comments = [
      { body: '## デイリー 2026-12-22', createdAt: '2026-12-22T01:00:00Z' },
      { body: '着手：見積もりを…', createdAt: '2026-12-23T05:00:00Z' },
      { body: '## デイリー 2026-12-23', createdAt: '2026-12-23T02:00:00Z' },
    ]
    assert.equal(lastDailyAt(comments), '2026-12-23T02:00:00Z')
  })

  it('デイリーの記録がなければ null（初回は、直近 24時間を見る）', () => {
    assert.equal(lastDailyAt([{ body: '着手：…', createdAt: '2026-12-22T01:00:00Z' }]), null)
  })
})

describe('countByStatus・sumHours：スプリントの進み具合', () => {
  const item = (status: string | null, estimateH: number | null, actualH: number | null): BoardItem => ({
    number: 1, title: '', open: true, status, estimateH, actualH, iteration: 'Sprint 1',
  })

  it('Status ごとに数え、Status のない項目は「（なし）」にまとめる', () => {
    assert.deepEqual(countByStatus([item('Done', 1, 1), item('Done', 2, null), item(null, null, null)]), { Done: 2, '（なし）': 1 })
  })

  it('見積もり・実績の合計では、入っていない値を 0 として足す', () => {
    const items = [item('Done', 2, 0.5), item('Ready', null, null), item('In Review', 11, 1.25)]
    assert.equal(sumHours(items, 'estimateH'), 13)
    assert.equal(sumHours(items, 'actualH'), 1.75)
  })
})
