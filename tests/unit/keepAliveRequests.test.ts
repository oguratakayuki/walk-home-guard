/**
 * 画面を消しても動かす仕組みの、頼みの合わせ方（src/sensors/keepAliveRequests.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #185）
 * - 記録モード（マイク・位置）とルートの登録（位置だけ）を同時に使うと、両方の種類を使う 1つの頼みになる
 *   （どちらかが止めても、もう一方の種類が残る）
 * - 頼みが 1つなら、そのまま。なければ null（サービスを止める）
 * - 同じ形かどうかで、出し直しが要るかを決められる
 *
 * 単体テスト：頼みの値を手で作って渡す。Android のサービスそのものは、実機で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { combineRequests, sameRequest } from '../../src/sensors/keepAliveRequests.ts'

const recording = { location: true, microphone: true, title: '見守り中', body: 'マイク・動きのセンサー・位置の速さで計測しています' }
const route = { location: true, microphone: false, title: 'ルートを登録中（行き）', body: '着いたら、アプリで「登録を終える」を押してください' }

describe('combineRequests：いくつかの機能の頼みを 1つにする', () => {
  it('記録モードとルートの登録：マイクも位置も使い、通知の文をつなぐ', () => {
    const combined = combineRequests([recording, route])
    assert.deepEqual(combined, {
      location: true,
      microphone: true,
      title: '見守り中・ルートを登録中（行き）',
      body: 'マイク・動きのセンサー・位置の速さで計測しています／着いたら、アプリで「登録を終える」を押してください',
    })
  })

  it('1つならそのまま。なければ null（止める）', () => {
    assert.equal(combineRequests([route]), route)
    assert.equal(combineRequests([]), null)
  })

  it('記録モードを止めて、ルートの登録だけが残ると、マイクの種類が外れる', () => {
    const before = combineRequests([recording, route])
    const after = combineRequests([route])
    assert.equal(sameRequest(before, after), false)
    assert.equal(after?.microphone, false)
  })
})

describe('sameRequest：出し直しが要るか', () => {
  it('同じ値なら同じ。null どうしも同じ', () => {
    assert.equal(sameRequest({ ...route }, route), true)
    assert.equal(sameRequest(null, null), true)
    assert.equal(sameRequest(null, route), false)
  })
})
