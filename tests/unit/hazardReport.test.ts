/**
 * 危ないと思った場所の投稿の形（src/core/hazardReport.ts）と、モックの接続先（src/ui/report/）のテスト。
 *
 * [このファイルが担保すること]（Issue #200・ADR-012）
 * - 送る位置は、約100m の区画の中心に丸まる。本当の位置とのずれは、区画の対角の半分（約70m）より小さい
 *   （正確な位置が外に出ないこと。将来サーバを立てても、端末の中で丸めてから送るため）
 * - 送る時刻は、日付と時間帯だけになる。日付と時間帯は、端末の時刻帯で決まる（UTC の日付にしない）
 * - 応答の形が違えば、画面に渡す前に止める（知らない種類・時間帯・日付の形）
 * - モックは投稿に成功を返し、その投稿を周りの投稿に入れる。見本は sample: true で返る
 * - 知らない接続先や、まだない HTTP 版を選ぶと、始めるときに止まる（知らないうちに外へ送らないため）
 *
 * 単体テスト：架空の位置（緯度経度の数）を直接渡す。RSpec なら、PORO と adapter の spec に近い。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { distanceM } from '../../src/core/geo.ts'
import { CELL_DEG, cellCenter, cellOf, parseNearbyResponse, parsePostResponse, toPostRequest } from '../../src/core/hazardReport.ts'
import { createMockReportApi } from '../../src/ui/report/mockReportApi.ts'
import { createReportApi } from '../../src/ui/report/createReportApi.ts'

const JST = 540
// 架空の位置（海の上でもよい。丸め方だけを見る）
const AT = { latitude: 33.123456, longitude: 130.987654 }

describe('cellOf：約100m の区画の中心に丸める', () => {
  it('区画の南西の角に半分を足した所になる', () => {
    assert.deepEqual(cellOf(AT), { lat: 33.1235, lon: 130.9875 })
  })

  it('同じ区画の中の2点は、同じ区画になる（少し動いても、送る値は変わらない）', () => {
    assert.deepEqual(cellOf({ latitude: 33.1230001, longitude: 130.9870001 }), cellOf({ latitude: 33.1239999, longitude: 130.9879999 }))
  })

  it('本当の位置とのずれは、区画の対角の半分（約70m）以下', () => {
    const half = distanceM({ latitude: 33, longitude: 130 }, { latitude: 33 + CELL_DEG / 2, longitude: 130 + CELL_DEG / 2 })
    for (let i = 0; i < 50; i++) {
      const p = { latitude: 33.5 + i * 0.000137, longitude: 130.3 + i * 0.000291 }
      assert.ok(distanceM(p, cellCenter(cellOf(p))) <= half + 0.01)
    }
    assert.ok(half < 75, `対角の半分 ${half}m`)
  })
})

describe('toPostRequest：送る形にする', () => {
  it('正確な位置と時刻を持たず、区画・日付・時間帯だけになる', () => {
    // 2027-01-01 15:30（UTC）は、日本では 2027-01-02 0:30（夜）
    const request = toPostRequest('dark', AT, Date.UTC(2027, 0, 1, 15, 30), JST)
    assert.deepEqual(request, { kind: 'dark', cell: { lat: 33.1235, lon: 130.9875 }, date: '2027-01-02', band: 'night' })
    assert.deepEqual(Object.keys(request).sort(), ['band', 'cell', 'date', 'kind'])
  })

  it('時間帯は端末の時刻で決まる（日本の 17時台は夕）', () => {
    assert.equal(toPostRequest('other', AT, Date.UTC(2027, 0, 2, 8, 0), JST).band, 'evening')
    assert.equal(toPostRequest('other', AT, Date.UTC(2027, 0, 2, 8, 0), 0).band, 'morning')
  })
})

describe('parse〜：応答の形を確かめる', () => {
  const ok = { id: 'a', kind: 'dark', cell: { lat: 33.1235, lon: 130.9875 }, date: '2027-01-02', band: 'night', sample: true }

  it('正しい形なら、そのまま返す', () => {
    assert.deepEqual(parsePostResponse({ id: 'x', status: 'accepted' }), { id: 'x', status: 'accepted' })
    assert.deepEqual(parseNearbyResponse({ reports: [ok] }), { reports: [ok] })
  })

  it('知らない種類・時間帯・日付の形・欠けた値は止める', () => {
    assert.throws(() => parsePostResponse({ id: 'x', status: 'rejected' }))
    assert.throws(() => parseNearbyResponse({ reports: [{ ...ok, kind: 'shop-name' }] }), /知らない種類/)
    assert.throws(() => parseNearbyResponse({ reports: [{ ...ok, band: 'midnight' }] }), /知らない時間帯/)
    assert.throws(() => parseNearbyResponse({ reports: [{ ...ok, date: '2027/01/02' }] }), /日付/)
    assert.throws(() => parseNearbyResponse({ reports: [{ ...ok, cell: { lat: 1 } }] }), /区画/)
    assert.throws(() => parseNearbyResponse({ reports: [{ ...ok, sample: undefined }] }), /sample/)
    assert.throws(() => parseNearbyResponse({}))
  })
})

describe('モックの接続先', () => {
  const query = { cell: cellOf(AT), radiusM: 1000 }

  it('周りの投稿は、見本だけ（sample: true）。すべて半径の中', async () => {
    const res = await createMockReportApi().nearby(query)
    assert.ok(res.reports.length >= 3)
    for (const r of res.reports) {
      assert.equal(r.sample, true)
      assert.ok(distanceM(cellCenter(query.cell), cellCenter(r.cell)) <= 1000)
    }
  })

  it('半径を小さくすると、遠い見本は入らない', async () => {
    const res = await createMockReportApi().nearby({ ...query, radiusM: 100 })
    assert.equal(res.reports.length, 0)
  })

  it('投稿すると成功が返り、その投稿が周りの投稿に sample: false で入る', async () => {
    const api = createMockReportApi()
    const request = toPostRequest('followed', AT, Date.UTC(2027, 0, 2, 12, 0), JST)
    const res = await api.post(request)
    assert.equal(res.status, 'accepted')
    const mine = (await api.nearby(query)).reports.filter((r) => !r.sample)
    assert.deepEqual(mine, [{ id: res.id, ...request, sample: false }])
  })

  it('別に作ったモックには、投稿は残らない（アプリを閉じたら消える）', async () => {
    await createMockReportApi().post(toPostRequest('dark', AT, 0, JST))
    const res = await createMockReportApi().nearby(query)
    assert.ok(res.reports.every((r) => r.sample))
  })
})

describe('接続先の切り替え（VITE_REPORT_API）', () => {
  it('指定なし・mock はモック', async () => {
    for (const kind of [undefined, '', 'mock']) assert.ok((await createReportApi(kind).nearby({ cell: cellOf(AT), radiusM: 1000 })).reports.length > 0)
  })

  it('まだない http と、知らない名前は止める', () => {
    assert.throws(() => createReportApi('http'), /まだありません/)
    assert.throws(() => createReportApi('supabase'), /知らない接続先/)
  })
})
