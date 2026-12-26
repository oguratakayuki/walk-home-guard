/**
 * 記録の結果のまとめ（scripts/debug/recordingSummary.ts、#115）の単体テスト。
 *
 * 何を：0.5秒ごとの警戒レベルから、Lv.2・Lv.1 以上の秒数、Lv.2 の回数と区間、ラベルごとの内訳を、決めた数え方で求めること。
 *       - 間が 10秒以内の Lv.2 は1回につなぐ。10秒より空けば別の回
 *       - キャリブレーションの間（level が null）は、どのレベルにも数えない
 *       - ラベルは区間（transport:）だけを見て、画面と同じ日本語の名前にする。印（信号で停止 など）は内訳にしない
 *       - handling.csv がない記録では、ラベルのボタンと記録の終わりを「触った」とみなす
 * 何のために：判定を変えるたびに（#91・#103・#113）、記録の Lv.2 を前後で比べる。数え方がぶれると、比べた差が判定の差か数え方の差か分からない。
 * 何を担保するか：compare-recordings.ts が出す数字は、この数え方で決まる。RSpec なら、集計の PORO の spec にあたる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { approximateHandling, episodes, formatSummary, labelAt, type LevelTick, summarize } from '../../scripts/debug/recordingSummary.ts'

/** 開始の時刻から、0.5秒ごとに levels の判定を並べる */
function ticks(startSec: number, levels: readonly (number | null)[]): LevelTick[] {
  return levels.map((level, i) => ({ t: startSec + i * 0.5, level }))
}

const labels = [
  { name: 'transport:foot', startSec: 0, endSec: 20 },
  { name: 'mark:signal_stop', startSec: 5, endSec: 5.5 },
  { name: 'transport:wait', startSec: 20, endSec: 40 },
]

describe('summarize：記録1本の結果をまとめる', () => {
  it('Lv.2 と Lv.1 以上の秒数を、判定の数 × 0.5秒で数える。キャリブレーションの間は数えない', () => {
    const s = summarize(ticks(0, [null, null, 1, 2, 2, 0]), [])
    assert.equal(s.calibratedAtSec, 1)
    assert.equal(s.lv1PlusSec, 1.5)
    assert.equal(s.lv2Sec, 1)
  })

  it('ラベルごとに分ける。同じ名前は1行にまとめ、ラベルの外は「-」にする', () => {
    const s = summarize([...ticks(10, [2, 2]), ...ticks(30, [1]), ...ticks(50, [0])], labels)
    assert.deepEqual(s.byLabel, [
      { label: '徒歩', sec: 1, lv1PlusSec: 1, lv2Sec: 1 },
      { label: '待つ', sec: 0.5, lv1PlusSec: 0.5, lv2Sec: 0 },
      { label: '-', sec: 0.5, lv1PlusSec: 0, lv2Sec: 0 },
    ])
  })
})

describe('episodes：Lv.2 の区間（回数）', () => {
  it('間が 10秒以内ならつなぎ、10秒より空けば別の回にする', () => {
    const xs = [...ticks(0, [2, 2]), ...ticks(10.5, [2]), ...ticks(21, [2])]
    const eps = episodes(xs, 2, labels)
    assert.equal(eps.length, 2)
    assert.deepEqual(
      eps.map((e) => [e.startSec, e.endSec, e.sec, e.label]),
      [
        [0, 10.5, 1.5, '徒歩'],
        [21, 21, 0.5, '待つ'],
      ],
    )
  })
})

describe('labelAt：時刻のラベル', () => {
  it('印（信号で停止）の時刻でも、区間のラベル（徒歩）を返す', () => {
    assert.equal(labelAt(labels, 5.2), '徒歩')
  })
})

describe('approximateHandling：handling.csv がない記録の近似', () => {
  it('ラベルのボタンと記録の終わりで画面をつけて触り、3秒後に消したとみなす。同じ時刻は1回にする', () => {
    const h = approximateHandling(
      [
        { name: 'transport:foot', startSec: 0, endSec: 20 },
        { name: 'transport:wait', startSec: 20, endSec: 30 },
        { name: 'mark:ran', startSec: 20, endSec: 20 },
      ],
      30,
    )
    assert.deepEqual(
      h.filter((x) => x.action === 'touch').map((x) => x.t),
      [0, 20, 30],
    )
    assert.deepEqual(
      h.filter((x) => x.action === 'hidden').map((x) => x.t),
      [3, 23, 33],
    )
  })
})

describe('formatSummary：ターミナルに出す行', () => {
  it('今の値を渡すと、変わったところだけに（今 n秒）を付ける', () => {
    const now = summarize(ticks(0, [2, 2, 2, 2]), labels)
    const changed = summarize(ticks(0, [2, 2, 1, 1]), labels)
    const lines = formatSummary('rec', changed, now).join('\n')
    assert.match(lines, /Lv\.2：1回・1秒（今 2秒）/)
    // Lv.1 以上は今と同じ 2秒なので、（今 …）を付けない
    assert.match(lines, /Lv\.1 以上：2秒\n/)
  })
})
