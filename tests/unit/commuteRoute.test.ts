/**
 * commuteRoute.ts（#175、ADR-011）の部品の仕様。
 *
 * 何を：通勤ルートの登録で、どの点を残し、いつ止め・知らせ、終えたとき・確かめたときに何を残すか。
 * 何のために：位置は、このアプリでいちばん気をつけて扱う値（ADR-003）。残す量と消す時が、決めたとおりかを固定する。
 * 何を担保するか：
 *   - 精度の悪い点・間引く点は残さない（10秒か 20m、精度 50m 以下）
 *   - 確かめたら、時刻の付いた生の点が残らない（線と区間だけ）
 *   - 「やめる」「ほとんど動かない」では何も残さない
 *   - 押し忘れ：3時間で止め、着いて 10分動かなければ知らせる。出発した場所では知らせない
 * RSpec でいえば、describe ごとに1つの関数、it で境目の入力を並べる形。
 * 緯度経度は、架空の点（福岡市くらいの緯度）を少しずつずらして作る。実在の住所ではない。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  ARRIVAL_MS,
  AUTO_STOP_MS,
  arrivedAt,
  confirmTrip,
  finishTrip,
  newTrip,
  pathDistanceM,
  placeAt,
  placeNear,
  type RouteFix,
  setSegmentMode,
  shouldAutoStop,
  shouldKeep,
  simplifyLatLon,
  trimStationaryTail,
  tripDrawing,
  tripPath,
} from '../../src/core/commuteRoute.ts'
import { distanceM } from '../../src/core/geo.ts'

const ORIGIN = { latitude: 33.6, longitude: 130.4 }
/** 北へ 1m あたりの緯度（度） */
const LAT_PER_M = 1 / 111_195

/** 原点から北へ northM m、時刻 tSec 秒の点 */
function fix(northM: number, tSec: number, accuracyM = 10): RouteFix {
  return { latitude: ORIGIN.latitude + northM * LAT_PER_M, longitude: ORIGIN.longitude, tMs: tSec * 1000, accuracyM }
}

describe('shouldKeep：残す点を間引く', () => {
  it('最初の点は残す。精度が 50m より悪い点は捨てる', () => {
    assert.equal(shouldKeep(undefined, fix(0, 0)), true)
    assert.equal(shouldKeep(undefined, fix(0, 0, 51)), false)
    assert.equal(shouldKeep(undefined, fix(0, 0, Number.NaN)), false)
  })

  it('前に残した点から、10秒たつか 20m 動いたら残す', () => {
    const last = fix(0, 0)
    assert.equal(shouldKeep(last, fix(5, 9)), false)
    assert.equal(shouldKeep(last, fix(5, 10)), true)
    assert.equal(shouldKeep(last, fix(21, 3)), true)
  })
})

describe('shouldAutoStop：押し忘れで止める', () => {
  it('始めて 3時間で止める。終えた移動は止めない', () => {
    const trip = newTrip('outbound', 0)
    assert.equal(shouldAutoStop(trip, AUTO_STOP_MS - 1), false)
    assert.equal(shouldAutoStop(trip, AUTO_STOP_MS), true)
    assert.equal(shouldAutoStop({ ...trip, state: 'unconfirmed' }, AUTO_STOP_MS), false)
  })
})

describe('arrivedAt：登録した場所に着いたか', () => {
  const home = placeAt('home', '家', ORIGIN, 100)
  const work = placeAt('work', '勤め先', { ...ORIGIN, latitude: ORIGIN.latitude + 1000 * LAT_PER_M }, 100)

  it('出発した場所（家）にいる間は、知らせない', () => {
    const trip = { ...newTrip('outbound', 0), fixes: [fix(0, 0), fix(10, 600), fix(20, 1200)] }
    assert.equal(arrivedAt(trip, [home, work], 1200_000), null)
  })

  it('外に出てから勤め先に着き、10分動かなければ、勤め先を返す', () => {
    const fixes = [fix(0, 0), fix(500, 400), fix(990, 800), fix(1000, 900)]
    const trip = { ...newTrip('outbound', 0), fixes }
    // 着いた点は 800秒。10分（600秒）たつまでは知らせない
    assert.equal(arrivedAt(trip, [home, work], 800_000 + ARRIVAL_MS - 1), null)
    assert.equal(arrivedAt(trip, [home, work], 800_000 + ARRIVAL_MS)?.id, 'work')
  })
})

describe('trimStationaryTail・finishTrip：終えたとき', () => {
  it('着いてから押すまで止まっていた分を切る', () => {
    const fixes = [fix(0, 0), fix(100, 60), fix(200, 120), fix(205, 300), fix(203, 900)]
    // 最後の点（203m）から 20m より離れていた最後の点は 100m（60秒）。その次の 200m（120秒）までを残す
    assert.deepEqual(
      trimStationaryTail(fixes).map((f) => f.tMs),
      [0, 60_000, 120_000],
    )
  })

  it('登録 1回を、移動手段が「分からない」の区間 1つにする（#176 までの仮）', () => {
    const trip = { ...newTrip('return', 0), fixes: [fix(0, 0), fix(300, 240)] }
    const finished = finishTrip(trip)
    assert.ok(finished)
    assert.equal(finished.state, 'unconfirmed')
    assert.equal(finished.endedAtMs, 240_000)
    assert.equal(finished.segments.length, 1)
    assert.equal(finished.segments[0].mode, 'unknown')
    assert.ok(Math.abs(finished.segments[0].distanceM - 300) < 1)
  })

  it('ほとんど動いていなければ、何も残さない（null）', () => {
    const trip = { ...newTrip('outbound', 0), fixes: [fix(0, 0), fix(5, 60), fix(3, 120)] }
    assert.equal(finishTrip(trip), null)
  })
})

describe('confirmTrip：確かめたとき', () => {
  it('時刻の付いた生の点を消し、間引いた線と区間だけを残す', () => {
    const fixes = Array.from({ length: 31 }, (_, i) => fix(i * 10, i * 10))
    const finished = finishTrip({ ...newTrip('outbound', 0), fixes })
    assert.ok(finished)
    const confirmed = confirmTrip(finished)
    assert.equal(confirmed.state, 'confirmed')
    assert.deepEqual(confirmed.fixes, [])
    // まっすぐな道は、始めと終わりの 2点になる。線の点には時刻も精度もない
    assert.equal(confirmed.line.length, 2)
    assert.deepEqual(Object.keys(confirmed.line[0]).sort(), ['latitude', 'longitude'])
    assert.equal(confirmed.segments.length, 1)
  })

  it('間引かない生の点・気圧・衛星（#185）も消す', () => {
    const fixes = Array.from({ length: 31 }, (_, i) => fix(i * 10, i * 10))
    const finished = finishTrip({
      ...newTrip('outbound', 0),
      fixes,
      rawFixes: fixes.map((f) => ({ ...f, speedMps: 1 })),
      pressure: [{ tMs: 0, hPa: 1012 }],
      gnss: [{ tMs: 0, visible: 20, used: 10, maxCn0: 40 }],
    })
    assert.ok(finished)
    assert.equal(finished.rawFixes?.length, 31) // 終えただけでは残る（書き出して調べられる）
    const confirmed = confirmTrip(finished)
    assert.equal(confirmed.rawFixes, undefined)
    assert.equal(confirmed.pressure, undefined)
    assert.equal(confirmed.gnss, undefined)
  })

  it('確かめ待ちでなければ、何も変えない', () => {
    const trip = newTrip('outbound', 0)
    assert.equal(confirmTrip(trip), trip)
  })
})

describe('simplifyLatLon・pathDistanceM', () => {
  it('曲がり角は残り、長さは元の線とほぼ同じ', () => {
    const east = (m: number) => ({ latitude: ORIGIN.latitude + 300 * LAT_PER_M, longitude: ORIGIN.longitude + m / (111_195 * Math.cos((33.6 * Math.PI) / 180)) })
    const line = [...Array.from({ length: 31 }, (_, i) => fix(i * 10, i)), ...Array.from({ length: 20 }, (_, i) => east((i + 1) * 10))]
    const simple = simplifyLatLon(line)
    assert.equal(simple.length, 3)
    assert.ok(distanceM(simple[1], fix(300, 0)) < 1)
    assert.ok(Math.abs(pathDistanceM(simple) - pathDistanceM(line)) < 2)
  })
})

describe('タイムラインと地図（#177）', () => {
  const home = placeAt('home', '家', ORIGIN, 100)
  const work = placeAt('work', '勤め先', { ...ORIGIN, latitude: ORIGIN.latitude + 1000 * LAT_PER_M }, 100)

  it('placeNear：半径の中の場所を返し、どこでもなければ null', () => {
    assert.equal(placeNear([home, work], fix(50, 0))?.id, 'home')
    assert.equal(placeNear([home, work], fix(950, 0))?.id, 'work')
    assert.equal(placeNear([home, work], fix(500, 0)), null)
    assert.equal(placeNear([home, work], undefined), null)
  })

  it('tripPath：確かめる前は生の点、確かめたあとは間引いた線', () => {
    const finished = finishTrip({ ...newTrip('outbound', 0), fixes: [fix(0, 0), fix(100, 60), fix(200, 120)] })
    assert.ok(finished)
    assert.equal(tripPath(finished).length, 3)
    assert.equal(tripPath(confirmTrip(finished)).length, 2)
  })

  it('setSegmentMode：本人が直した区間は、modeBy が user になる。ない区間なら何も変えない', () => {
    const finished = finishTrip({ ...newTrip('outbound', 0), fixes: [fix(0, 0), fix(300, 240)] })
    assert.ok(finished)
    const fixed = setSegmentMode(finished, 0, 'walk')
    assert.equal(fixed.segments[0].mode, 'walk')
    assert.equal(fixed.segments[0].modeBy, 'user')
    assert.equal(setSegmentMode(finished, 5, 'bus'), finished)
  })
})

describe('地下・電波の弱い区間（#186）：終えたとき・確かめたとき', () => {
  /**
   * 北へ歩く → 60秒途切れる → 東へ 1km 飛んだ点 → 60秒途切れる → 北へ 1000m 先で歩く、の登録。
   * 2026-12-30 の地下鉄の形を小さくしたもの（位置は架空）
   */
  function tripWithJump() {
    const fixes: RouteFix[] = []
    for (let t = 0; t <= 60; t += 10) fixes.push(fix(t * 1.3, t))
    const jumped = fix(500, 120)
    fixes.push({ ...jumped, longitude: jumped.longitude + 0.011 }) // 東へ約 1km
    for (let t = 180; t <= 240; t += 10) fixes.push(fix(1000 + (t - 180) * 1.3, t))
    return { ...newTrip('outbound', 0), fixes }
  }

  it('終えたとき：区間を残し、長さは飛んだ点を足さずに、区間をまっすぐに測る', () => {
    const finished = finishTrip(tripWithJump())
    assert.ok(finished)
    assert.equal(finished.weakSpans?.length, 1)
    assert.deepEqual([finished.weakSpans![0].startMs, finished.weakSpans![0].endMs], [60_000, 180_000])
    // 歩き 78m ＋ まっすぐ 922m ＋ 歩き 78m。飛んだ点を足すと 2km を超える
    const m = finished.segments[0].distanceM
    assert.ok(m > 1000 && m < 1150, `${m}m`)
  })

  it('確かめたとき：飛んだ点を線に使わず、点線の所（dashedAfter）を残す。開き直しても、同じ形に描ける', () => {
    const confirmed = confirmTrip(finishTrip(tripWithJump())!)
    assert.equal(confirmed.fixes.length, 0)
    assert.equal(confirmed.dashedAfter?.length, 1)
    const drawing = tripDrawing(confirmed)
    assert.equal(drawing.dashed.length, 1)
    assert.equal(drawing.solid.length, 2)
    // 飛んだ点（東へ 1km）は、線のどこにもない
    assert.ok(confirmed.line.every((p) => Math.abs(p.longitude - ORIGIN.longitude) < 0.001))
  })

  it('#186 より前に登録した移動（区間を持たない）も、確かめる前なら点から求めて描く', () => {
    const finished = finishTrip(tripWithJump())!
    const old = { ...finished, weakSpans: undefined }
    assert.equal(tripDrawing(old).dashed.length, 1)
  })
})
