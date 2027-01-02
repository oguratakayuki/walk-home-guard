/**
 * 登録した移動の書き出し（src/ui/route/tripExport.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #185）
 * - ファイル名に、始めた日時と、行き・帰りが入る（まとめて Mac に送っても混ざらない）
 * - 中身の JSON に、形の版・移動（間引かない点・気圧・衛星）・家と勤め先が、そのまま入る（手元で読み戻せる）
 *
 * [読み込み（#203、開発用）が担保すること]
 * - 書き出した移動を、確かめる前の移動として戻せる。区間は 1つに戻り、本人が直した手段も推測に戻る（推測し直すため）
 * - 端末の移動と id が重ならない（上書きしない）
 * - 形の違うファイル・確かめたあとの移動（時刻の付いた点がない）は、理由を付けて読み込まない
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { newTrip, type RegisteredTrip } from '../../src/core/commuteRoute.ts'
import { importTripFile, TRIP_EXPORT_VERSION, tripExportFile } from '../../src/ui/route/tripExport.ts'

describe('tripExportFile：登録した移動を JSON にする', () => {
  it('名前は「日時_route-行き帰り.json」。中身は読み戻すと同じ', () => {
    const startedAt = new Date(2026, 11, 30, 8, 5).getTime()
    const trip = {
      ...newTrip('outbound', startedAt),
      rawFixes: [{ tMs: startedAt, latitude: 33.5, longitude: 130.4, accuracyM: 8, speedMps: 1.2 }],
      pressure: [{ tMs: startedAt, hPa: 1012.3 }],
      gnss: [{ tMs: startedAt, visible: 30, used: 18, meanCn0Used: 32.5, maxCn0: 41 }],
    }
    const places = [{ id: 'home', name: '家', latitude: 33.5, longitude: 130.4, radiusM: 100 }]
    const file = tripExportFile(trip, places, startedAt + 60_000)
    assert.equal(file.name, '2026-12-30_0805_route-outbound.json')
    assert.equal(typeof file.content, 'string')
    const parsed = JSON.parse(file.content as string)
    assert.equal(parsed.version, TRIP_EXPORT_VERSION)
    assert.deepEqual(parsed.trip, trip)
    assert.deepEqual(parsed.places, places)
  })
})

describe('importTripFile：書き出した JSON を、確かめる前の移動に戻す（#203）', () => {
  // 北へ 1m あたりの緯度。架空の点を、北へ 10秒ごとに 15m ずつ動かす
  const LAT_PER_M = 1 / 111_195
  const startedAt = Date.UTC(2027, 0, 1, 8, 44)
  const fixes = Array.from({ length: 30 }, (_, i) => ({ tMs: startedAt + i * 10_000, latitude: 33 + i * 15 * LAT_PER_M, longitude: 130, accuracyM: 5 }))
  const edited: RegisteredTrip = {
    ...newTrip('outbound', startedAt),
    id: 'trip-1',
    state: 'unconfirmed',
    endedAtMs: fixes[29].tMs,
    fixes,
    segments: [
      { startMs: fixes[0].tMs, endMs: fixes[10].tMs, mode: 'bus', modeBy: 'user', distanceM: 150 },
      { startMs: fixes[10].tMs, endMs: fixes[29].tMs, mode: 'walk', modeBy: 'inferred', distanceM: 285 },
    ],
  }
  const file = (trip: unknown, version = TRIP_EXPORT_VERSION) => JSON.stringify({ version, exportedAt: '2027-01-01T10:00:00Z', trip, places: [] })

  it('区間は 1つ・推測のまま・確かめる前に戻る。点は「登録を終える」と同じく、終わりの止まった分だけ切る', () => {
    const imported = importTripFile(file(edited), [])
    assert.equal(imported.state, 'unconfirmed')
    assert.deepEqual(imported.fixes, fixes.slice(0, imported.fixes.length))
    assert.ok(imported.fixes.length >= 28, `${imported.fixes.length}`)
    assert.equal(imported.segments.length, 1)
    assert.deepEqual([imported.segments[0].mode, imported.segments[0].modeBy], ['unknown', 'inferred'])
    assert.ok(Math.abs(imported.segments[0].distanceM - (imported.fixes.length - 1) * 15) < 1)
  })

  it('区間を分けた・つなげた印（segmentsBy、#188）も消す。読み込んだあと、推測し直せるように', () => {
    const imported = importTripFile(file({ ...edited, segmentsBy: 'user' }), [])
    assert.equal(imported.segmentsBy, undefined)
  })

  it('id は、端末の移動と重ならない', () => {
    assert.equal(importTripFile(file(edited), ['trip-1']).id, 'trip-1-import')
    assert.equal(importTripFile(file(edited), ['trip-1', 'trip-1-import']).id, 'trip-1-import-2')
  })

  it('形の違うファイル・確かめたあとの移動・点の足りない移動は、理由を付けて止める', () => {
    assert.throws(() => importTripFile('{', []), /JSON/)
    assert.throws(() => importTripFile(file(edited, 99), []), /形の版/)
    assert.throws(() => importTripFile(JSON.stringify({ version: TRIP_EXPORT_VERSION }), []), /移動が入っていません/)
    assert.throws(() => importTripFile(file({ ...edited, direction: 'sideways' }), []), /行き帰り/)
    assert.throws(() => importTripFile(file({ ...edited, state: 'confirmed', fixes: [] }), []), /確かめた/)
    assert.throws(() => importTripFile(file({ ...edited, fixes: fixes.slice(0, 1) }), []), /2つ未満/)
  })
})
