/**
 * グラフの座標の計算（src/ui/analysis/chartGeometry.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #12）
 * - 値の範囲を、ピクセルの範囲に一次関数で移せる（向きを逆にすれば、大きい値ほど上に描ける）
 * - 点の並びを SVG の線（path の d 属性）にでき、値のない時刻（キャリブレーション中）で線が途切れる
 * - 警戒レベルのように、次の時刻まで同じ値が続くものを階段状に描ける
 * - 目盛りが、きりのよい値（1・2・5 × 10 の累乗の間隔）になる
 *
 * 単体テスト：答えが手で計算できる小さな入力で確かめる。実際に画面に描かれるかは、
 * 開発サーバで解析ビューを開いて目で確かめる（PR に画面の画像を付ける）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { extent, linearScale, linePath, niceTicks } from '../../src/ui/analysis/chartGeometry.ts'

describe('linearScale：値の範囲をピクセルの範囲に移す', () => {
  it('両端と中央が、対応する位置に移る', () => {
    const x = linearScale([0, 10], [0, 500])
    assert.deepEqual([x(0), x(5), x(10)], [0, 250, 500])
  })

  it('range を [下端, 上端] の順に渡すと、大きい値ほど y が小さく（画面の上に）なる', () => {
    const y = linearScale([0, 2], [100, 0])
    assert.deepEqual([y(0), y(1), y(2)], [100, 50, 0])
  })

  it('domain の幅が 0 でも、割り算で壊れずに range の始まりを返す', () => {
    assert.equal(linearScale([3, 3], [10, 20])(3), 10)
  })
})

describe('linePath：点の並びを SVG の線にする', () => {
  const same = (v: number) => v

  it('点を M（始点）と L（線を引く）でつなぐ', () => {
    const points = [
      { t: 0, v: 0 },
      { t: 1, v: 2 },
      { t: 2, v: 1 },
    ]
    assert.equal(linePath(points, same, same), 'M0 0 L1 2 L2 1')
  })

  it('値が null の点で線を途切れさせ、次の点から M で描き直す（キャリブレーション中を線で結ばない）', () => {
    const points = [
      { t: 0, v: 1 },
      { t: 1, v: null },
      { t: 2, v: 3 },
      { t: 3, v: 4 },
    ]
    assert.equal(linePath(points, same, same), 'M0 1 M2 3 L3 4')
  })

  it('step = true なら、前の高さのまま横に進んでから縦に移る（Lv.0 → Lv.1 を斜めの線にしない）', () => {
    const points = [
      { t: 0, v: 0 },
      { t: 1, v: 1 },
    ]
    assert.equal(linePath(points, same, same, true), 'M0 0 L1 0 L1 1')
  })

  it('座標を小数1桁に丸める（d 属性を短くする）', () => {
    assert.equal(linePath([{ t: 1 / 3, v: 2 / 3 }], same, same), 'M0.3 0.7')
  })
})

describe('niceTicks：きりのよい目盛り', () => {
  it('0〜87 なら 20 刻み', () => {
    assert.deepEqual(niceTicks(0, 87, 5), [0, 20, 40, 60, 80])
  })

  it('0〜90 秒を6つ前後なら 20 刻み（シナリオの長さの横軸）', () => {
    assert.deepEqual(niceTicks(0, 90, 6), [0, 20, 40, 60, 80])
  })

  it('小数の範囲でも、0.1 + 0.2 のような誤差の出ない値になる', () => {
    assert.deepEqual(niceTicks(0, 0.5, 5), [0, 0.1, 0.2, 0.3, 0.4, 0.5])
  })

  it('負の値をまたぐ範囲（z スコア）でも、0 を通る', () => {
    // 4つ前後なら間隔 1.5 → きりのよい 2 に切り上げる。6つ前後なら間隔 1
    assert.deepEqual(niceTicks(-3, 3, 4), [-2, 0, 2])
    assert.deepEqual(niceTicks(-3, 3, 6), [-3, -2, -1, 0, 1, 2, 3])
  })

  it('範囲がない（最小 = 最大）ときは、その値だけを返す', () => {
    assert.deepEqual(niceTicks(5, 5), [5])
  })
})

describe('extent：値の最小・最大', () => {
  it('null を除いて求める', () => {
    assert.deepEqual(
      extent([
        { t: 0, v: null },
        { t: 1, v: 3 },
        { t: 2, v: -1 },
      ]),
      [-1, 3],
    )
  })

  it('値が1つもなければ fallback を返す（再生前の空のグラフ）', () => {
    assert.deepEqual(extent([{ t: 0, v: null }], [-3, 3]), [-3, 3])
  })
})
