/**
 * プランニング・振り返りの数字のまとめ方（scripts/pm/sprint.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #142）
 * - PM が使えた時間を、デイリーの記録の見出しの日付で、スプリントに分けて足す
 *   （スプリントの Issue を閉じたあとの記録を、次のスプリントの Issue に書いても、正しいスプリントに入る）
 * - 「4h 以上」は 4h として数える。デイリー以外のコメント（着手・見積もり）は数えない
 * - スプリントの数字は、終わった Issue だけを足し、スプリント・イベントの Issue は除く。値がなければ 0 ではなく null
 * - 前のスプリントは、終わったかどうかでなく開始日で選ぶ（最終日のプランニングでも、前のスプリントが出る）
 * - 見積もりと人なら(h) の差は倍率で並べる（0.5倍と 2倍は同じだけずれた、とみなす）
 * - 重なりを除いた PM の実績があれば表に出し、「実績 ÷ 使えた時間」もその値で割る（#144）
 *
 * gh を呼ぶ部分（sprint-status.ts・board.ts）は、外の状態に依存するのでテストしない（daily.test.ts と同じ）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { BoardItem, Comment, Iteration } from '../../scripts/pm/daily.ts'
import { availableHours, biggestGaps, previousIterations, sprintNumbers, velocityTable } from '../../scripts/pm/sprint.ts'

const S0: Iteration = { id: 'z', title: 'Sprint 0', startDate: '2026-12-14', duration: 7 }
const S1: Iteration = { id: 'a', title: 'Sprint 1', startDate: '2026-12-21', duration: 7 }
const S2: Iteration = { id: 'b', title: 'Sprint 2', startDate: '2026-12-28', duration: 7 }

const daily = (date: string, available: string): Comment => ({
  body: `## デイリー ${date}\n\n- 使える時間：${available} ／ 外出：歩くだけ\n- 今日の計画：…`,
  createdAt: `${date}T01:00:00Z`,
})

function item(number: number, fields: Partial<BoardItem> = {}): BoardItem {
  return { number, title: `#${number}`, open: false, status: 'Done', estimateH: null, actualH: null, iteration: 'Sprint 1', ...fields }
}

describe('availableHours：PM が使えた時間', () => {
  it('見出しの日付がスプリントの間にある記録だけを足す（最終日 12/27 は Sprint 1、12/28 は Sprint 2）', () => {
    const comments = [daily('2026-12-23', '2h'), daily('2026-12-27', '3h'), daily('2026-12-28', '4h')]
    assert.deepEqual(availableHours(comments, S1), { hours: 5, days: 2 })
    assert.deepEqual(availableHours(comments, S2), { hours: 4, days: 1 })
  })

  it('「4h 以上」は 4h、小数も読む。デイリー以外のコメントは数えない', () => {
    const comments = [daily('2026-12-22', '4h 以上'), daily('2026-12-23', '1.5h'), { body: '着手します。使える時間：9h', createdAt: '2026-12-23T02:00:00Z' }]
    assert.deepEqual(availableHours(comments, S1), { hours: 5.5, days: 2 })
  })
})

describe('sprintNumbers：スプリントの数字', () => {
  const items = [
    item(1, { estimateH: 2, humanH: 4, aiH: 0.17, actualH: 0.5 }),
    item(2, { estimateH: 3, humanH: 1.5, aiH: 0.06, actualH: 1 }),
    item(3, { status: 'In Progress', estimateH: 5 }), // 終わっていない：合計に入れない
    item(89, { estimateH: 1 }), // スプリントの Issue：除く
    item(4, { iteration: 'Sprint 2', estimateH: 8 }), // ほかのスプリント
  ]

  it('終わった Issue だけを足し、終わらなかった Issue を分ける。除く Issue は入れない', () => {
    const n = sprintNumbers(S1, items, [daily('2026-12-23', '2h')], [89])
    assert.deepEqual(n.done.map((i) => i.number), [1, 2])
    assert.deepEqual(n.notDone.map((i) => i.number), [3])
    assert.deepEqual([n.estimateH, n.humanH, n.aiH, n.actualH], [5, 5.5, 0.23, 1.5])
    assert.deepEqual([n.availableH, n.dailyDays], [2, 1])
  })

  it('値のある Issue が 1つもなければ null（0h と区別する。Sprint 0 は人なら(h) を記録していなかった）', () => {
    const n = sprintNumbers(S1, [item(1, { estimateH: 2 })], [])
    assert.equal(n.estimateH, 2)
    assert.equal(n.humanH, null)
  })

  it('表では、分からない値を「—」にし、比を小数 2桁で出す', () => {
    const table = velocityTable([sprintNumbers(S1, items, [daily('2026-12-23', '2h')], [89]), sprintNumbers(S2, [], [])])
    assert.match(table, /\| Sprint 1 \| 2 \| 1 \| 5h \| 5\.5h \| 1\.5h \| — \| 2h（1日） \| 0\.75 \| 1\.1 \|/)
    assert.match(table, /\| Sprint 2 \| 0 \| 0 \| — \| — \| — \| — \| — \| — \| — \|/)
  })

  it('重なりを除いた PM の実績があれば、かっこに 30分で切った間を添えて出し、使えた時間をその値で割る（#144）', () => {
    // Issue ごとの和 1.5h のうち、同じ時間に進めた 0.5h が重なっていた。重なりなしは 1h、うち 30分で切った間 0.5h
    const hour = 3_600_000
    const n = sprintNumbers(S1, items, [daily('2026-12-23', '2h')], [89], { totalMs: hour, cappedMs: hour / 2 })
    assert.deepEqual([n.pmUnionH, n.pmCappedH], [1, 0.5])
    assert.match(velocityTable([n]), /\| 1\.5h \| 1h（0\.5h） \| 2h（1日） \| 0\.5 \|/)
  })
})

describe('previousIterations：前のスプリント', () => {
  it('開始日が対象より前のものを、古い順に直近 n個。まだ終わっていなくても入る', () => {
    assert.deepEqual(previousIterations([S2, S0, S1], S2, 3).map((it) => it.title), ['Sprint 0', 'Sprint 1'])
    assert.deepEqual(previousIterations([S2, S0, S1], S2, 1).map((it) => it.title), ['Sprint 1'])
  })
})

describe('biggestGaps：見積もりと人なら(h) の差', () => {
  it('倍率のずれの大きい順。0.25倍は 2倍よりずれている。片方がない Issue は入れない', () => {
    const done = [item(1, { estimateH: 4, humanH: 8 }), item(2, { estimateH: 4, humanH: 1 }), item(3, { estimateH: 4, humanH: 4.4 }), item(4, { estimateH: 4 })]
    assert.deepEqual(
      biggestGaps(done, 3).map((g) => [g.item.number, g.ratio]),
      [
        [2, 0.25],
        [1, 2],
        [3, 1.1],
      ],
    )
  })
})
