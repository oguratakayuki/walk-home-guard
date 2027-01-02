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
  fixNear,
  inferSegments,
  joinSegments,
  newTrip,
  pathDistanceM,
  placeAt,
  placeNear,
  type RegisteredTrip,
  type RouteFix,
  setSegmentMode,
  shouldAutoStop,
  shouldKeep,
  simplifyLatLon,
  splitAtSpans,
  splitSegment,
  trimStationaryTail,
  tripDrawing,
  tripPath,
  withSubwayGuesses,
} from '../../src/core/commuteRoute.ts'
import { distanceM } from '../../src/core/geo.ts'
import { drawingDistanceM } from '../../src/core/underground.ts'
import { buildRailNetwork } from '../../src/core/railNetwork.ts'
import { buildRailIndex } from '../../src/core/tripModes.ts'
import { RAIL } from './railFixture.ts'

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

/**
 * 架空1号線（railFixture.ts）の A の南 300m から北へ歩き、A の近くで地下に入る → 15分途切れる →
 * C の近く（北 5060m）に出て、北へ歩く、の登録。
 * pressureRise が 0 なら、同じ形で地上（気圧が変わらない）を通ったことにする
 */
function subwayTrip(pressureRise: number): RegisteredTrip {
  const fixes: RouteFix[] = []
  for (let t = 0; t <= 200; t += 10) fixes.push(fix(-300 + t * 1.1, t))
  for (let t = 1100; t <= 1300; t += 10) fixes.push(fix(5060 + (t - 1100) * 1.1, t))
  const pressure = []
  for (let t = 0; t <= 1300; t += 5) pressure.push({ tMs: t * 1000, hPa: 1010 + (t > 200 && t < 1100 ? pressureRise : 0) })
  return finishTrip({ ...newTrip('outbound', 0), fixes, rawFixes: fixes, pressure })!
}

describe('地下鉄の推測（#187）：withSubwayGuesses と、確かめたあと', () => {
  const net = buildRailNetwork(RAIL)

  it('地下の区間に、推測（A → C）を足し、長さを線路で測り直す', () => {
    const guessed = withSubwayGuesses(subwayTrip(1.5), net)
    const subway = guessed.weakSpans?.[0].subway
    assert.deepEqual([subway?.from, subway?.to], ['A', 'C'])
    // 歩き 220m ＋（前の点 → A → 線路 5km → C → 後の点）＋ 歩き 220m。まっすぐの点線なら 5.1km ほどで、線路の分だけ長い
    const m = guessed.segments[0].distanceM
    assert.ok(m > 5400 && m < 5600, `${m}m`)
    const drawing = tripDrawing(guessed)
    assert.deepEqual([drawing.solid.length, drawing.dashed.length, drawing.rail?.length], [2, 0, 1])
  })

  it('気圧が変わらない（地上で電波が弱いだけ）：駅の近くでも、地下鉄と推測しない', () => {
    const guessed = withSubwayGuesses(subwayTrip(0), net)
    assert.equal(guessed.weakSpans?.[0].underground, false)
    assert.equal(guessed.weakSpans?.[0].subway, undefined)
    assert.equal(tripDrawing(guessed).dashed.length, 1)
  })

  it('確かめたあと：推測と線路の線（railAfter）を残し、開き直しても青い線で描ける。推測し直さない', () => {
    const confirmed = confirmTrip(withSubwayGuesses(subwayTrip(1.5), net))
    assert.equal(confirmed.railAfter?.length, 1)
    assert.equal(confirmed.weakSpans?.[0].subway?.to, 'C')
    const drawing = tripDrawing(confirmed)
    assert.deepEqual([drawing.dashed.length, drawing.rail?.length], [0, 1])
    // 確かめたあとは、路線のデータが変わっても、残した推測のまま
    assert.equal(withSubwayGuesses(confirmed, buildRailNetwork({ ...RAIL, stations: [] })), confirmed)
  })
})

describe('splitAtSpans：地下の区間の前後で分ける（#196）', () => {
  /**
   * 何を：登録 1回の区間（仮の 1つ）を、地下・電波の弱い区間の始まりと終わりで分けること。
   * 何のために：分けた区間ごとに、移動手段を選べるようにする（PM 2027-01-02）。
   * 何を担保するか：分け方・長さ・手段の初めの値と、本人が直した手段を引き継ぐこと。
   * 登録は、#187 と同じ subwayTrip（A の近くで地下に入り、C の近くに出る）
   */
  const net = buildRailNetwork(RAIL)
  const total = (t: RegisteredTrip) => t.segments.reduce((m, s) => m + s.distanceM, 0)

  it('地下鉄と推測した区間：地上・地下鉄・地上の 3つに分け、地下鉄の区間ははじめから「地下鉄」（推測）', () => {
    const split = splitAtSpans(withSubwayGuesses(subwayTrip(1.5), net))
    assert.deepEqual(
      split.segments.map((s) => [s.startMs / 1000, s.endMs / 1000, s.mode, s.modeBy]),
      [
        [0, 200, 'unknown', 'inferred'],
        [200, 1100, 'subway', 'inferred'],
        // 終わりの 10秒は、止まっていた分として切られる（trimStationaryTail）
        [1100, 1290, 'unknown', 'inferred'],
      ],
    )
    // 地上は 220m と 209m（秒速 1.1m で 200秒・190秒）。地下鉄は線路に沿った長さ（5km ＋ 前後の点から駅まで）
    const [a, b, c] = split.segments.map((s) => s.distanceM)
    assert.ok(Math.abs(a - 220) < 1 && Math.abs(c - 209) < 1, `${a} ${c}`)
    assert.ok(b > 5000 && b < 5200, `${b}`)
    // 足すと、地図の線の長さと同じ（タイムラインと地図で、長さが食い違わない）
    assert.ok(Math.abs(total(split) - drawingDistanceM(tripDrawing(split))) < 1)
  })

  it('推測できない地下・電波の弱い区間も分ける。手段は元のまま、長さは点線（まっすぐ）', () => {
    const split = splitAtSpans(subwayTrip(0))
    assert.deepEqual(
      split.segments.map((s) => s.mode),
      ['unknown', 'unknown', 'unknown'],
    )
    assert.ok(Math.abs(split.segments[1].distanceM - distanceM(fix(-80, 200), fix(5060, 1100))) < 1)
  })

  it('本人が直した手段は、分けた区間のどれにも引き継ぐ（推測で上書きしない、ADR-011 の 2）', () => {
    const edited = setSegmentMode(withSubwayGuesses(subwayTrip(1.5), net), 0, 'bus')
    assert.deepEqual(
      splitAtSpans(edited).segments.map((s) => [s.mode, s.modeBy]),
      [
        ['bus', 'user'],
        ['bus', 'user'],
        ['bus', 'user'],
      ],
    )
  })

  it('分けたあと：1つだけ直せて、開き直しても分け直さない。確かめたあとも区間が残る', () => {
    const split = splitAtSpans(withSubwayGuesses(subwayTrip(1.5), net))
    const edited = setSegmentMode(split, 0, 'walk')
    assert.deepEqual(
      edited.segments.map((s) => s.mode),
      ['walk', 'subway', 'unknown'],
    )
    assert.equal(splitAtSpans(withSubwayGuesses(edited, net)).segments.length, 3)
    const confirmed = confirmTrip(edited)
    assert.equal(confirmed.segments.length, 3)
    assert.equal(splitAtSpans(confirmed), confirmed)
  })

  it('地下・電波の弱い区間がない移動は、そのまま（同じものを返す）', () => {
    const fixes: RouteFix[] = []
    for (let t = 0; t <= 120; t += 10) fixes.push(fix(t * 1.5, t))
    const trip = finishTrip({ ...newTrip('outbound', 0), fixes })!
    assert.equal(splitAtSpans(trip), trip)
  })
})

describe('inferSegments：区間に分け、手段を推測して、移動に当てはめる（#176）', () => {
  /**
   * 何を：推測（tripModes.ts）を登録した移動に当てはめ、区間ごとの長さを付けること。
   * 何を担保するか：長さの合計が地図の線と同じこと・線路の長さが地下鉄の区間に入ること・本人が直した移動を推測し直さないこと。
   * 登録は #187 と同じ subwayTrip（A の近くで地下に入り、C の近くに出る。地上線からは 100m 離れている）
   */
  const net = buildRailNetwork(RAIL)
  const index = buildRailIndex(RAIL)

  it('徒歩・地下鉄・徒歩：長さの合計は地図の線と同じで、線路の長さは地下鉄の区間に入る', () => {
    const inferred = inferSegments(withSubwayGuesses(subwayTrip(1.5), net), index)
    assert.deepEqual(
      inferred.segments.map((s) => [s.mode, s.modeBy]),
      [
        ['walk', 'inferred'],
        ['subway', 'inferred'],
        ['walk', 'inferred'],
      ],
    )
    const total = inferred.segments.reduce((m, s) => m + s.distanceM, 0)
    assert.ok(Math.abs(total - drawingDistanceM(tripDrawing(inferred))) < 1)
    assert.ok(inferred.segments[1].distanceM > 5000, `${inferred.segments[1].distanceM}`)
  })

  it('本人が直した移動は推測しない：地下の区間の前後で分け、直した手段を引き継ぐ（splitAtSpans と同じ）', () => {
    const edited = setSegmentMode(withSubwayGuesses(subwayTrip(1.5), net), 0, 'bus')
    assert.deepEqual(
      inferSegments(edited, index).segments.map((s) => s.mode),
      ['bus', 'bus', 'bus'],
    )
  })

  it('確かめたあと・分けたあとの移動は、そのまま', () => {
    const inferred = inferSegments(withSubwayGuesses(subwayTrip(1.5), net), index)
    const edited = setSegmentMode(inferred, 2, 'bicycle')
    assert.equal(inferSegments(edited, index), edited)
    const confirmed = confirmTrip(edited)
    assert.equal(inferSegments(confirmed, index), confirmed)
  })
})

describe('区間を好きな時刻で分ける・つなげる（#188）', () => {
  /**
   * 何を：本人が、タイムラインの区間を時刻で 2つに分けることと、となりの区間とつなげること。
   * 何のために：推測が間違ったとき、「何時から何時まではバス」と直せるようにする（PM 2026-12-30）。
   * 何を担保するか：
   *   - 分けても・つなげても、長さの合計が変わらない（地図の線の長さと合ったまま）
   *   - 分けた区間・つなげた区間を、推測し直して上書きしない（区間が 1つに戻っても）
   *   - 分けたあと、区間ごとに手段を選べる
   * 登録は #187 と同じ subwayTrip。完了の条件の「徒歩・地下鉄・徒歩に直せる」を、推測の結果から手で直して確かめる
   */
  const net = buildRailNetwork(RAIL)
  const index = buildRailIndex(RAIL)
  const total = (t: RegisteredTrip) => t.segments.reduce((m, s) => m + s.distanceM, 0)
  const shown = () => inferSegments(withSubwayGuesses(subwayTrip(1.5), net), index)

  it('分ける：時刻で 2つにし、長さは点を結んだ長さの比で分ける（合計は変わらない）', () => {
    const trip = shown()
    const walk = trip.segments[0]
    const atMs = (walk.startMs + walk.endMs) / 2
    const split = splitSegment(trip, 0, atMs)
    assert.equal(split.segments.length, trip.segments.length + 1)
    assert.deepEqual(
      split.segments.slice(0, 2).map((s) => [s.startMs, s.endMs, s.mode]),
      [
        [walk.startMs, atMs, 'walk'],
        [atMs, walk.endMs, 'walk'],
      ],
    )
    assert.ok(Math.abs(total(split) - total(trip)) < 1e-6)
    // 同じ速さで歩いている区間なので、時間のまん中で分ければ、長さもほぼ半分ずつ
    assert.ok(Math.abs(split.segments[0].distanceM - walk.distanceM / 2) < walk.distanceM * 0.1, `${split.segments[0].distanceM} / ${walk.distanceM}`)
    assert.equal(split.segmentsBy, 'user')
  })

  it('分ける：区間の端や外の時刻、ない区間では、何もしない', () => {
    const trip = shown()
    const s = trip.segments[0]
    assert.equal(splitSegment(trip, 0, s.startMs), trip)
    assert.equal(splitSegment(trip, 0, s.endMs), trip)
    assert.equal(splitSegment(trip, 0, s.endMs + 1000), trip)
    assert.equal(splitSegment(trip, 9, s.startMs + 1000), trip)
  })

  it('分ける：時刻の付いた点がない（確かめたあとの）区間は、時間の比で長さを分ける', () => {
    const confirmed = confirmTrip(shown())
    const s = confirmed.segments[0]
    const atMs = s.startMs + (s.endMs - s.startMs) / 4
    const split = splitSegment(confirmed, 0, atMs)
    assert.ok(Math.abs(split.segments[0].distanceM - s.distanceM / 4) < 1e-6)
  })

  it('つなげる：2つを 1つにし、長さを足す。手段は前の区間のもの', () => {
    const trip = shown()
    const joined = joinSegments(trip, 1)
    assert.deepEqual(
      joined.segments.map((s) => s.mode),
      ['walk', 'subway'],
    )
    assert.equal(joined.segments[1].endMs, trip.segments[2].endMs)
    assert.ok(Math.abs(total(joined) - total(trip)) < 1e-6)
    // 最後の区間には、次の区間がない
    assert.equal(joinSegments(trip, trip.segments.length - 1), trip)
  })

  it('直した分け方は、推測し直さない：分けた移動も、つなげて 1つに戻した移動も、そのまま', () => {
    const trip = shown()
    const split = splitSegment(trip, 0, (trip.segments[0].startMs + trip.segments[0].endMs) / 2)
    assert.equal(inferSegments(split, index), split)
    // 全部つなげて 1つに戻す。推測のままの 1区間でも、地下の区間で分け直したり、推測し直したりしない
    const one = joinSegments(joinSegments(trip, 0), 0)
    assert.equal(one.segments.length, 1)
    assert.equal(one.segments[0].modeBy, 'inferred')
    assert.equal(inferSegments(one, index), one)
    assert.equal(splitAtSpans(one), one)
  })

  it('推測を、徒歩・地下鉄・徒歩に手で直せる（分ける → 手段を選ぶ → つなげる）', () => {
    // 最後の徒歩の区間の途中から、バスに乗ったことにする。そのあと、やはり徒歩だったと直す
    const trip = shown()
    const last = trip.segments[2]
    const bus = setSegmentMode(splitSegment(trip, 2, (last.startMs + last.endMs) / 2), 3, 'bus')
    assert.deepEqual(
      bus.segments.map((s) => [s.mode, s.modeBy]),
      [
        ['walk', 'inferred'],
        ['subway', 'inferred'],
        ['walk', 'inferred'],
        ['bus', 'user'],
      ],
    )
    const fixed = joinSegments(bus, 2)
    assert.deepEqual(
      fixed.segments.map((s) => s.mode),
      ['walk', 'subway', 'walk'],
    )
    assert.deepEqual(
      fixed.segments.map((s) => [s.startMs, s.endMs]),
      trip.segments.map((s) => [s.startMs, s.endMs]),
    )
  })

  it('fixNear：その時刻にいちばん近い点（分ける時刻の点を、地図に出すため）。点がなければ null', () => {
    const fixes = [fix(0, 0), fix(10, 10), fix(20, 20)]
    assert.equal(fixNear(fixes, 12_000), fixes[1])
    assert.equal(fixNear(fixes, 16_000), fixes[2])
    assert.equal(fixNear([], 0), null)
  })
})
