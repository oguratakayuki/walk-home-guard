/**
 * 位置から「どれだけ動いたか」だけを求める部品（src/sensors/relativeMoves.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #118・#130）
 * - 前の位置からの距離と秒数（#118 の値が、移したあとも同じ）
 * - 地下に入った点は「粗くなる直前の良い位置」。そこからのまっすぐの距離と秒数を、粗い間と地上に出た直後に付ける
 *   （地下で位置が往復に跳んでも、入った点からの距離は跳ぶ前後で崩れない）
 * - 地上では付けない。良い位置が 10回続いたら消える。良い位置が一度もなければ決めない
 * - 返す値に緯度経度がない（どこにいたかは、イベントにも記録にも出ない）
 *
 * 単体テスト：緯度だけを動かした位置を手で並べて渡す（緯度 0.001度 ≒ 111m）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type PositionFix, RelativeMoves } from '../../src/sensors/relativeMoves.ts'

/** 緯度 0.001度の長さ（m）。経度を動かさなければ、緯度によらずほぼこの長さ */
const M_PER_MILLI_DEG = 111.195

/** 基準から、北へ northM（m）の位置。精度は accuracyM */
function fix(t: number, northM: number, accuracyM: number): PositionFix {
  return { t, latitude: 35 + (northM / M_PER_MILLI_DEG) * 0.001, longitude: 139, accuracyM }
}

const near = (actual: number | undefined, expected: number) => assert.ok(actual !== undefined && Math.abs(actual - expected) < 0.5, `${actual} ≒ ${expected}`)

describe('RelativeMoves：前の位置からの距離（#118）', () => {
  it('最初の位置は空。そのあとは、前の位置からの距離と秒数', () => {
    const moves = new RelativeMoves()
    assert.deepEqual(moves.push(fix(0, 0, 5)), {})
    const second = moves.push(fix(2, 10, 5))
    near(second.moveM, 10)
    assert.equal(second.moveSec, 2)
  })
})

describe('RelativeMoves：地下に入った点からの距離（#130）', () => {
  it('地上（良い位置だけ）では、入った点からの距離を付けない', () => {
    const moves = new RelativeMoves()
    const results = [0, 1, 2, 3].map((t) => moves.push(fix(t, t, 8)))
    assert.ok(results.every((r) => r.fromEntryM === undefined && r.fromEntrySec === undefined))
  })

  it('粗くなった最初の位置で、直前の良い位置を入った点にする。跳んでも、入った点からのまっすぐの距離のまま', () => {
    const moves = new RelativeMoves()
    moves.push(fix(0, 0, 8))
    moves.push(fix(1, 5, 12)) // 入った点（最後の良い位置）：北へ 5m・1秒
    const first = moves.push(fix(6, 5, 100)) // 地下：精度 100m。まだ動いていない
    near(first.fromEntryM, 0)
    assert.equal(first.fromEntrySec, 5)
    const jumped = moves.push(fix(11, 1805, 100)) // 位置が 1,800m 跳ぶ（12/26 の記録の跳び）
    const back = moves.push(fix(16, 405, 100)) // 戻る：前の位置からは 1,400m だが、入った点からは 400m
    near(jumped.fromEntryM, 1800)
    near(back.moveM, 1400)
    near(back.fromEntryM, 400)
    assert.equal(back.fromEntrySec, 15)
  })

  it('地上に出た直後にも付け、良い位置が 10回続いたら消す。粗い位置がまた来たら、数え直す', () => {
    const moves = new RelativeMoves()
    moves.push(fix(0, 0, 8))
    moves.push(fix(1, 0, 100)) // 入った点は 0秒の位置
    // 地上に出る：2km 先の駅。良い位置 5回 → 粗い位置 1回 → 良い位置 10回
    const out = [2, 3, 4, 5, 6].map((t) => moves.push(fix(t, 2000, 10)))
    moves.push(fix(7, 2000, 60))
    const again = [8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map((t) => moves.push(fix(t, 2000, 10)))
    near(out[0].fromEntryM, 2000) // 降りた駅までのまっすぐの距離
    assert.ok(again.every((r) => r.fromEntryM !== undefined)) // 10回目までは付く（数え直したので）
    assert.equal(moves.push(fix(18, 2000, 10)).fromEntryM, undefined) // 11回目からは消える
  })

  it('30〜50m の位置は、入った点を決める理由にも、地上に出た数にもならない', () => {
    const moves = new RelativeMoves()
    moves.push(fix(0, 0, 8))
    assert.equal(moves.push(fix(1, 0, 40)).fromEntryM, undefined) // 粗くはない
    moves.push(fix(2, 0, 100)) // 入った点は 0秒の位置（40m の位置は良い位置ではない）
    const sec = Array.from({ length: 12 }, (_, i) => moves.push(fix(3 + i, 0, 40)).fromEntrySec)
    assert.deepEqual(sec, Array.from({ length: 12 }, (_, i) => 3 + i)) // 消えない
  })

  it('良い位置が一度もなければ、入った点を決めない（屋内・地下で始めた）', () => {
    const moves = new RelativeMoves()
    const results = [0, 1, 2].map((t) => moves.push(fix(t, t * 100, 100)))
    assert.ok(results.every((r) => r.fromEntryM === undefined))
  })

  it('reset で、覚えていた位置をすべて消す（止めたあとに始め直すと、最初の位置からやり直す）', () => {
    const moves = new RelativeMoves()
    moves.push(fix(0, 0, 8))
    moves.push(fix(1, 0, 100))
    moves.reset()
    assert.deepEqual(moves.push(fix(2, 0, 100)), {})
  })

  it('返す値は距離と秒数だけ。緯度経度は入らない', () => {
    const moves = new RelativeMoves()
    moves.push(fix(0, 0, 8))
    const result = moves.push(fix(1, 0, 100))
    assert.deepEqual(Object.keys(result).sort(), ['fromEntryM', 'fromEntrySec', 'moveM', 'moveSec'])
  })
})
