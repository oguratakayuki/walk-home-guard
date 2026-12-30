/**
 * 登録した移動の書き出し（src/ui/route/tripExport.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #185）
 * - ファイル名に、始めた日時と、行き・帰りが入る（まとめて Mac に送っても混ざらない）
 * - 中身の JSON に、形の版・移動（間引かない点・気圧・衛星）・家と勤め先が、そのまま入る（手元で読み戻せる）
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { newTrip } from '../../src/core/commuteRoute.ts'
import { TRIP_EXPORT_VERSION, tripExportFile } from '../../src/ui/route/tripExport.ts'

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
