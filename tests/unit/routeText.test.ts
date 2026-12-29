/**
 * routeText.ts（#175）：ルートの登録の画面に出す文。
 *
 * 何を：時刻・かかった時間・距離・一覧の 1行の書き方。
 * 何のために：画面（RouteView.tsx）は Node のテストで描かないので、文の形はここで固定する。
 * 何を担保するか：1時間を超える・1km を超えるときの切り替えと、確かめ待ち・登録中の出し分け。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { newTrip } from '../../src/core/commuteRoute.ts'
import { distanceText, durationText, recordingText, tripSummary } from '../../src/ui/route/routeText.ts'

describe('routeText：ルートの登録の画面の文', () => {
  it('かかった時間：1時間未満は分だけ、それ以上は時間と分', () => {
    assert.equal(durationText(12 * 60_000), '12分')
    assert.equal(durationText(65 * 60_000), '1時間5分')
  })

  it('距離：1km 未満は 10m 単位、それ以上は km で小数 1桁', () => {
    assert.equal(distanceText(846), '850m')
    assert.equal(distanceText(1680), '1.7km')
  })

  it('一覧の 1行：終えた移動は、かかった時間と距離と状態', () => {
    const start = new Date(2026, 11, 29, 8, 10).getTime()
    const trip = {
      ...newTrip('outbound', start),
      state: 'unconfirmed' as const,
      endedAtMs: start + 25 * 60_000,
      segments: [{ startMs: start, endMs: start + 25 * 60_000, mode: 'unknown' as const, modeBy: 'inferred' as const, distanceM: 1680 }],
    }
    assert.equal(tripSummary(trip), '12/29（火）8:10 行き 25分・1.7km（確かめ待ち）')
  })

  it('登録中の表示：方向・経過・残した点の数', () => {
    const trip = newTrip('return', 0)
    assert.equal(recordingText(trip, 12 * 60_000), '帰りを登録中・12分・残した点 0')
  })
})
