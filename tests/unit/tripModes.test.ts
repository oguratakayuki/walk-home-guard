/**
 * tripModes（#176）：登録した移動を区間に分け、移動手段を推測する部品の仕様。
 *
 * 何を：合成の移動（答えが分かっている動き）を渡し、区間と手段が決まりどおりに出ること。
 * 何のために：実地の記録はまだ 2回分しかない。決まりの 1つ 1つ（電車・徒歩・バス・自転車・地下鉄・乗り換え・停車）を、
 *   境目の入力で確かめておき、しきい値を変えたときに壊れたと分かるようにする。
 * 何を担保するか：Issue #176 の完了の条件の「徒歩・電車・徒歩」「徒歩・バス・徒歩」「徒歩・地下鉄・徒歩」「地下鉄・乗り換え・電車」。
 *
 * 路線は架空（railFixture.ts）。地上線は、原点の西 100m を南北に通る。地上の駅は、その原点の高さ。
 * RSpec でいえば、it ごとに 1つの場面を作り、区間の並びを比べる形。
 */
import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { confirmTrip, inferSegments, type RegisteredTrip, tripDrawing } from '../../src/core/commuteRoute.ts'
import { distanceM } from '../../src/core/geo.ts'
import { buildRailIndex, inferModes, type ModePiece, nearStation, railDistanceM, stationMark, undergroundExitMs } from '../../src/core/tripModes.ts'
import { drawingDistanceM, type PressureAt, type TimedPoint, type WeakSpan } from '../../src/core/underground.ts'
import { LAT_PER_M, LON_PER_M, ORIGIN, RAIL } from './railFixture.ts'

const index = buildRailIndex(RAIL)

/** 原点から北へ northM・東へ eastM の点 */
const p = (northM: number, eastM: number, tSec: number): TimedPoint => ({
  latitude: ORIGIN.latitude + northM * LAT_PER_M,
  longitude: ORIGIN.longitude + eastM * LON_PER_M,
  tMs: tSec * 1000,
})

/**
 * 動きを区切りで書くと、2秒ごとの点にする。legs は「sec 秒かけて、北 toN・東 toE まで、まっすぐ動く」の並び
 */
function route(startN: number, startE: number, legs: { sec: number; toN: number; toE: number }[]): TimedPoint[] {
  const out = [p(startN, startE, 0)]
  let n = startN
  let e = startE
  let t = 0
  for (const leg of legs) {
    for (let s = 2; s <= leg.sec; s += 2) out.push(p(n + ((leg.toN - n) * s) / leg.sec, e + ((leg.toE - e) * s) / leg.sec, t + s))
    n = leg.toN
    e = leg.toE
    t += leg.sec
  }
  return out
}

/** 区間を [始まりの秒, 終わりの秒, 手段] にする（比べやすいように、秒に丸める） */
const shape = (pieces: ModePiece[]) => pieces.map((x) => [Math.round(x.startMs / 1000), Math.round(x.endMs / 1000), x.mode])
const modes = (pieces: ModePiece[]) => pieces.map((x) => x.mode)

describe('buildRailIndex・railDistanceM・nearStation：線路と駅を近くから探す', () => {
  it('地上線（西 100m）までの距離を測る。地下鉄の線（原点）は数えない', () => {
    assert.ok(Math.abs(railDistanceM(index, p(1000, 0, 0)) - 100) < 1)
    assert.ok(railDistanceM(index, p(1000, -100, 0)) < 1)
    // まわりの格子（約 200m）の外は Infinity（遠い所を全部は探さない）
    assert.equal(railDistanceM(index, p(1000, 2000, 0)), Infinity)
  })

  it('駅の 300m 以内か：地下鉄の駅も数える（乗り換えに使う）', () => {
    assert.equal(nearStation(index, p(2500, 250, 0), 300), true) // 架空1号線の B の東 250m
    assert.equal(nearStation(index, p(1250, 500, 0), 300), false)
  })
})

describe('inferModes：地上の移動（#176 の決まり 2〜4・6）', () => {
  it('徒歩・電車・徒歩：東から線路まで歩き、線路に沿って時速 72km で北へ、降りて東へ歩く', () => {
    const fixes = route(0, 300, [
      { sec: 300, toN: 0, toE: -100 }, // 時速 4.8km で 400m
      { sec: 200, toN: 4000, toE: -100 }, // 時速 72km
      { sec: 300, toN: 4000, toE: 300 },
    ])
    const pieces = inferModes(fixes, [], [], index)
    assert.deepEqual(modes(pieces), ['walk', 'train', 'walk'])
    // 境目は、乗った時刻（300秒）・降りた時刻（500秒）から 30秒以内（速さを前後 30秒で求めるため）
    const [, train] = shape(pieces)
    assert.ok(Math.abs((train[0] as number) - 300) <= 30 && Math.abs((train[1] as number) - 500) <= 30, JSON.stringify(train))
  })

  it('徒歩・バス・徒歩：線路から遠い所で、時速 36km とバス停の停車（30秒）をくり返す', () => {
    const legs = [{ sec: 300, toN: 0, toE: 2400 }] // 時速 4.8km
    let n = 0
    for (let k = 0; k < 5; k++) {
      n += 1000
      legs.push({ sec: 100, toN: n, toE: 2400 }) // 時速 36km
      legs.push({ sec: 30, toN: n, toE: 2400 }) // バス停で止まる
    }
    legs.push({ sec: 300, toN: n, toE: 2800 })
    const pieces = inferModes(route(0, 2000, legs), [], [], index)
    assert.deepEqual(modes(pieces), ['walk', 'bus', 'walk'])
  })

  it('線路沿いを自転車で時速 25km：線路の近くでも、時速 40km を超えないので電車にしない', () => {
    const fixes = route(0, -90, [{ sec: 600, toN: 4170, toE: -90 }])
    assert.deepEqual(modes(inferModes(fixes, [], [], index)), ['bicycle'])
  })

  it('大きな駅の中を歩く：線路のすぐ近くでも、時速 8km 未満なので徒歩', () => {
    const fixes = route(0, -100, [
      { sec: 300, toN: 300, toE: -100 },
      { sec: 300, toN: 0, toE: -100 },
    ])
    assert.deepEqual(modes(inferModes(fixes, [], [], index)), ['walk'])
  })

  it('駅で 4分止まる（後ろの列車を待つ）：動いていなければ、電車のまま 1つの区間', () => {
    const fixes = route(0, -100, [
      { sec: 150, toN: 3000, toE: -100 },
      { sec: 240, toN: 3000, toE: -100 },
      { sec: 150, toN: 6000, toE: -100 },
    ])
    assert.deepEqual(modes(inferModes(fixes, [], [], index)), ['train'])
  })

  it('1分より短い区間は、となりにまとめる（信号待ちの 40秒で、徒歩が切れない）', () => {
    const fixes = route(0, 2000, [
      { sec: 300, toN: 400, toE: 2000 },
      { sec: 40, toN: 400, toE: 2000 },
      { sec: 300, toN: 800, toE: 2000 },
    ])
    assert.deepEqual(modes(inferModes(fixes, [], [], index)), ['walk'])
  })
})

describe('inferModes：地下鉄と乗り換え（#176 の決まり 1・5）', () => {
  /**
   * 地下鉄の推測（#187）が付いた地下の区間。中身（線路の形など）はここでは使わないので、最小の形にする
   */
  const subwaySpan = (startSec: number, endSec: number): WeakSpan => ({
    startMs: startSec * 1000,
    endMs: endSec * 1000,
    underground: true,
    reasons: { gap: true, jump: false, gnss: false, pressureRiseHPa: 1.5 },
    subway: { operator: '架空市', line: '架空1号線', from: 'A', to: 'C', path: [], lengthM: 5000, speedKmh: 20 },
  })
  /** 気圧：rise の間だけ 1.5hPa 高い（地下） */
  const pressure = (endSec: number, under: [number, number]): PressureAt[] =>
    Array.from({ length: endSec / 5 + 1 }, (_, k) => ({ tMs: k * 5000, hPa: 1010 + (k * 5 >= under[0] && k * 5 < under[1] ? 1.5 : 0) }))

  it('undergroundExitMs：気圧が元に戻った時刻。気圧がなければ区間の終わり', () => {
    const span = subwaySpan(300, 1500)
    assert.equal(undergroundExitMs(span, pressure(2000, [300, 1200]), 0.3), 1_195_000)
    assert.equal(undergroundExitMs(span, [], 0.3), 1_500_000)
  })

  it('徒歩・地下鉄・徒歩：地下鉄の区間は、区間の始まりから気圧が戻るまで。そのあとの駅の中は、徒歩にまとまる', () => {
    // 東 2000m（線路から遠い）を歩き、地下へ。出たあとも東 2000m のまま、北 5000m を歩く
    const fixes = [...route(0, 2000, [{ sec: 300, toN: 300, toE: 2000 }]), ...route(5000, 2000, [{ sec: 300, toN: 5300, toE: 2000 }]).map((f) => ({ ...f, tMs: f.tMs + 1500_000 }))]
    const pieces = inferModes(fixes, [subwaySpan(300, 1500)], pressure(1800, [300, 1400]), index)
    assert.deepEqual(modes(pieces), ['walk', 'subway', 'walk'])
    assert.deepEqual(shape(pieces)[1].slice(0, 2), [300, 1395])
  })

  it('地下鉄・乗り換え・電車：地下鉄を降りて、駅の近くを歩いて待ち、地上線に乗る', () => {
    // 地上の駅（西 100m）の近くで地下から出て、駅のまわりを 5分歩き、地上線で北へ
    const walkAround = route(0, 100, [
      { sec: 150, toN: 150, toE: 100 },
      { sec: 150, toN: 0, toE: -100 },
    ])
    const train = route(0, -100, [{ sec: 200, toN: 4000, toE: -100 }])
    const shift = (fs: TimedPoint[], sec: number) => fs.map((f) => ({ ...f, tMs: f.tMs + sec * 1000 }))
    // 地下に入る前の 40秒（気圧の比べる元）は、短いので地下鉄にまとまる
    const fixes = [p(-2000, 2000, 0), p(-2000, 2000, 40), ...shift(walkAround, 1200), ...shift(train.slice(1), 1500)]
    const pieces = inferModes(fixes, [subwaySpan(40, 1200)], pressure(1700, [40, 1100]), index)
    assert.deepEqual(modes(pieces), ['subway', 'transfer', 'train'])
    // 乗り換えは、気圧が戻った時刻（1095秒）から、電車が動き出すまで
    assert.equal(shape(pieces)[1][0], 1095)
  })

  describe('乗り換えの区間を地図に描く（#198）', () => {
    /**
     * 何を：乗り換えの区間の点を地図の線に使わず、駅の所に印を 1つ描くこと。
     * 何のために：大きな駅の中では点が飛び、線がからまる（PM の案、2027-01-01）。
     * 何を担保するか：線に乗り換えの間の点が入らない・印が駅にある・区間の長さの合計が線の長さと同じ・確かめたあとも印が残る。
     * 場面は上の「地下鉄・乗り換え・電車」と同じ（地上の駅のまわりを 5分歩き、地上線に乗る）
     */
    const walkAround = route(0, 100, [
      { sec: 150, toN: 150, toE: 100 },
      { sec: 150, toN: 0, toE: -100 },
    ])
    const train = route(0, -100, [{ sec: 200, toN: 4000, toE: -100 }])
    const shift = (fs: TimedPoint[], sec: number) => fs.map((f) => ({ ...f, tMs: f.tMs + sec * 1000 }))
    const fixes = [p(-2000, 2000, 0), p(-2000, 2000, 40), ...shift(walkAround, 1200), ...shift(train.slice(1), 1500)].map((f) => ({ ...f, accuracyM: 5 }))
    const trip: RegisteredTrip = {
      id: 't',
      direction: 'outbound',
      startedAtMs: 0,
      endedAtMs: 1700_000,
      state: 'unconfirmed',
      fixes,
      pressure: pressure(1700, [40, 1100]),
      line: [],
      weakSpans: [subwaySpan(40, 1200)],
      segments: [{ startMs: 0, endMs: 1700_000, mode: 'unknown', modeBy: 'inferred', distanceM: 0 }],
    }
    const inferred = inferSegments(trip, index)
    const transfer = inferred.segments.find((s) => s.mode === 'transfer')!

    it('乗り換えの間の点は、線に使わない。前後は点線でつなぐ', () => {
      const drawn = tripDrawing(inferred)
      const inside = fixes.filter((f) => f.tMs > transfer.startMs && f.tMs < transfer.endMs)
      assert.ok(inside.length > 100, `乗り換えの間の点 ${inside.length}`)
      const solid = drawn.solid.flat()
      // some は、1つでも当てはまるか（Ruby の any?）
      const drawnInside = inside.filter((f) => solid.some((q) => q.latitude === f.latitude && q.longitude === f.longitude))
      assert.deepEqual(drawnInside, [])
      assert.equal(drawn.dashed.length + (drawn.rail?.length ?? 0), 1, '地下と乗り換えをまとめて、1本でつなぐ')
    })

    it('印は、乗り換えた駅の所に 1つ', () => {
      const marks = tripDrawing(inferred).marks ?? []
      assert.equal(marks.length, 1)
      // 歩いた点の平均（駅の北東）に、いちばん近い駅（A。地上の駅より近い）
      const nearest = RAIL.stations.map((st) => distanceM(marks[0], st)).sort((a, b) => a - b)[0]
      assert.ok(nearest < 1, `駅から ${nearest}m`)
    })

    it('区間の長さの合計は、地図の線の長さと同じ（乗り換えの間の歩きを数えない）', () => {
      const total = inferred.segments.reduce((m, s) => m + s.distanceM, 0)
      assert.ok(Math.abs(total - drawingDistanceM(tripDrawing(inferred))) < 1)
      assert.ok(transfer.distanceM < 250, `乗り換え ${transfer.distanceM}m（前後をまっすぐ結んだ長さ）`)
    })

    it('印の位置がない乗り換えの区間（#198 より前に保存した・本人が直した）にも、開いたときに印を付ける', () => {
      // 手段を直して保存した移動：区間は 3つのまま、推測し直さない
      const saved: RegisteredTrip = {
        ...inferred,
        segments: inferred.segments.map(({ markAt: _drop, ...s }) => ({ ...s, modeBy: 'user' as const })),
      }
      assert.equal(tripDrawing(saved).marks?.length, 0)
      const opened = inferSegments(saved, index)
      assert.deepEqual(opened.segments.map((s) => s.mode), saved.segments.map((s) => s.mode))
      assert.equal(tripDrawing(opened).marks?.length, 1)
    })

    it('確かめたあとも、線に乗り換えの間の点はなく、印は残る', () => {
      const confirmed = confirmTrip(inferred)
      const drawn = tripDrawing(confirmed)
      assert.equal(drawn.marks?.length, 1)
      // 乗り換えの間に歩いた所（駅の東、北 100〜160m）は、線に残らない
      const nearStationPoints = drawn.solid
        .flat()
        .filter((q) => q.latitude > ORIGIN.latitude + 100 * LAT_PER_M && q.latitude < ORIGIN.latitude + 160 * LAT_PER_M && q.longitude > ORIGIN.longitude + 50 * LON_PER_M)
      assert.equal(nearStationPoints.length, 0)
    })
  })

  it('stationMark：点の平均から 300m 以内のいちばん近い駅。なければ平均の位置。点がなければ null', () => {
    const near = stationMark(index, [p(20, -80, 0), p(-20, -120, 0)], 300)
    assert.ok(near && distanceM(near, { latitude: ORIGIN.latitude, longitude: ORIGIN.longitude - 100 * LON_PER_M }) < 1, '地上の駅')
    const far = stationMark(index, [p(1500, 3000, 0), p(1500, 3100, 0)], 300)
    assert.ok(far && distanceM(far, p(1500, 3050, 0)) < 1, '駅から遠ければ、平均の位置')
    assert.equal(stationMark(index, [], 300), null)
  })

  it('地下鉄と電車の間でも、駅から遠くを歩いたら乗り換えにしない（駅を出て用を足した）', () => {
    const away = route(0, 2000, [
      { sec: 300, toN: 400, toE: 2000 },
      { sec: 300, toN: 0, toE: 2000 },
    ])
    const train = route(0, -100, [{ sec: 200, toN: 4000, toE: -100 }])
    const shift = (fs: TimedPoint[], sec: number) => fs.map((f) => ({ ...f, tMs: f.tMs + sec * 1000 }))
    const fixes = [p(-2000, 2000, 0), p(-2000, 2000, 40), ...shift(away, 1200), ...shift(route(0, 2000, [{ sec: 500, toN: 0, toE: -100 }]).slice(1), 1800), ...shift(train.slice(1), 2300)]
    const pieces = inferModes(fixes, [subwaySpan(40, 1200)], pressure(2500, [40, 1100]), index)
    assert.deepEqual(modes(pieces).slice(0, 1), ['subway'])
    assert.equal(modes(pieces).includes('transfer'), false, JSON.stringify(shape(pieces)))
  })
})

/**
 * 手元の実地の記録（2026-12-31・2027-01-01、PM の正解のラベル付き）。temp-data/ がなければ飛ばす。
 * 何を：アプリと同じ経路（地下鉄の推測 → 区間と手段の推測）で、手段の並びと、地上の電車の境目がラベルと合うか。
 * 2回とも「徒歩・地下鉄・（駅で乗り換え）・地上の電車」。地下鉄に乗った区間は、PM が「電車」のラベルで押している
 */
const RECORDS = ['temp-data/drive-download-20270101T023932Z-1-001', 'temp-data/drive-download-20270101T213904Z-1-001']
describe('実地の記録（手元だけ）', { skip: !RECORDS.every((d) => existsSync(join(d, 'ルートの登録.json'))) }, () => {
  for (const dir of RECORDS) {
    it(`${dir.slice(-25)}：徒歩・地下鉄・乗り換え・電車。電車に乗った時刻はラベルから 60秒以内`, async () => {
      const { inferSegments, withSubwayGuesses } = await import('../../src/core/commuteRoute.ts')
      const { buildRailNetwork } = await import('../../src/core/railNetwork.ts')
      const data = JSON.parse(readFileSync('public/data/rail-fukuoka.json', 'utf8'))
      const { trip } = JSON.parse(readFileSync(join(dir, 'ルートの登録.json'), 'utf8'))
      const fresh = { ...trip, segments: [{ ...trip.segments[0], mode: 'unknown', modeBy: 'inferred' }] }
      const inferred = inferSegments(withSubwayGuesses(fresh, buildRailNetwork(data)), buildRailIndex(data))
      assert.deepEqual(
        inferred.segments.map((s) => s.mode),
        ['walk', 'subway', 'transfer', 'train'],
      )
      // 記録の秒（ラベルの時刻）と、登録の時刻を合わせる：同じ緯度経度の点
      const files = readdirSync(dir)
      const read = (suffix: string) =>
        readFileSync(join(dir, files.find((f) => f.endsWith(suffix))!), 'utf8')
          .trim()
          .split('\n')
          .slice(1)
          .map((l) => l.split(','))
      const first = read('_position.csv')[0].map(Number)
      const same = trip.rawFixes.find((f: { latitude: number; longitude: number }) => f.latitude === first[1] && f.longitude === first[2])
      const offsetMs = same.tMs - first[0] * 1000
      // 地上の電車は、最後の「transport:train」のラベル
      const trainLabel = read('_labels.csv').filter((l) => l[0] === 'transport:train').at(-1)!
      const train = inferred.segments.at(-1)!
      const diffSec = Math.abs((train.startMs - offsetMs) / 1000 - Number(trainLabel[1]))
      assert.ok(diffSec <= 60, `${diffSec}秒`)
    })
  }
})
