/**
 * underground.ts（#186）の部品の仕様。
 *
 * 何を：位置が当てにならない区間（地下・電波の弱い所）を、途切れ・ありえない速さ・衛星・気圧から見つけるか。
 *       見つけた区間の点を線に使わず、前後を点線でつなぐか。
 * 何のために：2026-12-30 の地下鉄で、点が横に約 1km 飛び、似た道の複数の線が地図に入った。精度で捨てる決まりでは外せない。
 * 何を担保するか：
 *   - 地下鉄の飛び方（止まる → 途切れる → 飛ぶ、のくり返し）を 1つの区間にまとめ、出入りの時刻が 30秒以内に合う
 *   - 気圧が上がれば地下、上がらなければ「電波が弱い」。気圧がない記録は、飛んだか・長さで決める
 *   - 地上の快速電車（10秒で 360m）と、普通の歩きは、区間にしない
 *   - 区間の外で 1点だけ飛んだ点は、線から捨てる
 * RSpec でいえば、describe ごとに1つの関数、it で場面を並べる形。
 *
 * 緯度経度は、架空の点を少しずつずらして作る。実在の場所ではない（実データは、下の「手元の記録」だけで読む）。
 * 手元の記録（temp-data/routes-20261230.json）は、コミットしない。ないとき（CI）は、その it を飛ばす。
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { drawingDistanceM, findWeakSpans, splitPath, type TimedPoint } from '../../src/core/underground.ts'

const ORIGIN = { latitude: 35.0, longitude: 135.0 }
const LAT_PER_M = 1 / 111_195
const LON_PER_M = 1 / (111_195 * Math.cos((35 * Math.PI) / 180))

/** 原点から北へ northM m・東へ eastM m、時刻 tSec 秒の点 */
function pt(northM: number, tSec: number, eastM = 0): TimedPoint {
  return { latitude: ORIGIN.latitude + northM * LAT_PER_M, longitude: ORIGIN.longitude + eastM * LON_PER_M, tMs: tSec * 1000 }
}

/** from 秒から to 秒まで、every 秒ごとに、北へ速さ mps で進む点（始めの位置 startM） */
function moving(from: number, to: number, every: number, mps: number, startM: number): TimedPoint[] {
  const out: TimedPoint[] = []
  for (let t = from; t <= to; t += every) out.push(pt(startM + (t - from) * mps, t))
  return out
}

/**
 * 2026-12-30 の地下鉄の飛び方をまねた 1回の移動（数字は実データのくり返しの形から。位置は架空）：
 * 0〜120秒 歩く（北へ 1.3m/s）→ 120秒 駅に入る → 地下鉄で 600秒（止まる 40秒・途切れる 50秒・東へ 1km 飛ぶ、をくり返す）
 * → 720秒 地上に出る → 900秒まで歩く
 */
function subwayTrip(): { points: TimedPoint[]; enterSec: number; exitSec: number } {
  const enterSec = 120
  const exitSec = 720
  const walk1 = moving(0, enterSec, 10, 1.3, 0)
  const stationM = enterSec * 1.3
  const under: TimedPoint[] = []
  let northM = stationM
  // 最後の飛んだ点（620秒）から地上に出る（720秒）までは、途切れたまま
  for (let t = enterSec + 10; t < exitSec - 180; t += 100) {
    // 止まる（同じ所に 4点）→ 50秒途切れる → 東か西へ 1km 飛んだ点
    for (let k = 0; k < 4; k++) under.push(pt(northM, t + k * 10))
    northM += 300
    under.push(pt(northM, t + 90, (t / 100) % 2 === 0 ? 1000 : -1000))
  }
  const exitM = stationM + 3000
  const walk2 = moving(exitSec, 900, 10, 1.3, exitM)
  return { points: [...walk1, ...under, ...walk2], enterSec, exitSec }
}

/** 衛星：from〜to 秒は使った衛星 0、それ以外は 12（1秒ごと） */
function gnssWeak(from: number, to: number, end: number): { tMs: number; used: number }[] {
  const out = []
  for (let t = 0; t <= end; t++) out.push({ tMs: t * 1000, used: t >= from && t <= to ? 0 : 12 })
  return out
}

/** 気圧：from〜to 秒は base + rise hPa、それ以外は base（1秒ごと） */
function pressureStep(from: number, to: number, end: number, rise: number, base = 1010): { tMs: number; hPa: number }[] {
  const out = []
  for (let t = 0; t <= end; t++) out.push({ tMs: t * 1000, hPa: t >= from && t <= to ? base + rise : base })
  return out
}

describe('findWeakSpans：地下鉄の飛び方', () => {
  it('止まる・途切れる・飛ぶのくり返しを 1つの区間にまとめる。位置だけだと、入った時刻はホームで止まっていた分（40秒）遅れる。気圧がない記録は、飛んで 2分以上なら地下', () => {
    const { points, enterSec, exitSec } = subwayTrip()
    const spans = findWeakSpans(points)
    assert.equal(spans.length, 1)
    const [s] = spans
    // 位置だけでは、ホームで止まっているのか、地下で位置が止まったのかを分けられない（12/30 の実データも同じ形）
    assert.ok(s.startMs / 1000 >= enterSec && s.startMs / 1000 <= enterSec + 50, `入った時刻 ${s.startMs / 1000}秒`)
    assert.ok(Math.abs(s.endMs / 1000 - exitSec) <= 30, `出た時刻 ${s.endMs / 1000}秒`)
    assert.equal(s.underground, true)
    assert.deepEqual({ gap: s.reasons.gap, jump: s.reasons.jump, gnss: s.reasons.gnss, rise: s.reasons.pressureRiseHPa }, { gap: true, jump: true, gnss: false, rise: null })
  })

  it('衛星があれば、衛星が使えなくなった時刻で区切り、出入りの時刻が 30秒以内に合う。気圧が 1.5 hPa 上がれば地下', () => {
    const { points, enterSec, exitSec } = subwayTrip()
    const spans = findWeakSpans(points, gnssWeak(enterSec + 5, exitSec - 5, 900), pressureStep(enterSec + 5, exitSec - 5, 900, 1.5))
    assert.equal(spans.length, 1)
    assert.ok(Math.abs(spans[0].startMs / 1000 - enterSec) <= 30)
    assert.ok(Math.abs(spans[0].endMs / 1000 - exitSec) <= 30)
    assert.equal(spans[0].underground, true)
    assert.equal(spans[0].reasons.gnss, true)
    assert.ok(Math.abs((spans[0].reasons.pressureRiseHPa ?? 0) - 1.5) < 0.01)
  })

  it('衛星が使えず途切れても、気圧が上がらなければ「電波が弱い」（屋内。地下とは出さない）', () => {
    // 歩いて建物に入り、60秒途切れて、出てくる。飛ばない
    const points = [...moving(0, 100, 10, 1.3, 0), ...moving(160, 300, 10, 1.3, 140)]
    const spans = findWeakSpans(points, gnssWeak(102, 158, 300), pressureStep(0, 0, 300, 0))
    assert.equal(spans.length, 1)
    assert.equal(spans[0].underground, false)
    assert.equal(spans[0].reasons.pressureRiseHPa, 0)
  })
})

describe('findWeakSpans：区間にしない動き', () => {
  it('地上の快速電車（時速 130km、10秒ごとに 361m）は区間にしない（距離だけで決めない理由）', () => {
    assert.deepEqual(findWeakSpans(moving(0, 600, 10, 130 / 3.6, 0)), [])
  })

  it('10秒ごとの普通の歩き、衛星が 20秒未満だけ足りない間は区間にしない', () => {
    assert.deepEqual(findWeakSpans(moving(0, 600, 10, 1.3, 0), gnssWeak(100, 115, 600)), [])
  })
})

describe('splitPath・drawingDistanceM：地図に描く形', () => {
  it('区間の中の点を使わず、入った点と出た点を点線 1本でつなぐ。長さは、飛んだ点を足さない', () => {
    const { points } = subwayTrip()
    const spans = findWeakSpans(points)
    const drawing = splitPath(points, spans)
    assert.equal(drawing.solid.length, 2)
    assert.equal(drawing.dashed.length, 1)
    // 歩き 156m ＋ 地下鉄（まっすぐ）3000m ＋ 歩き 234m ≒ 3.4km。飛んだ点を足すと 10km を超える
    const km = drawingDistanceM(drawing) / 1000
    assert.ok(km > 3.3 && km < 3.5, `${km}km`)
  })

  it('区間の外で 1点だけ飛んだ点（時速 150km より速い）は、線から捨てる', () => {
    const points = moving(0, 100, 10, 1.3, 0)
    points.splice(5, 1, pt(50 * 1.3, 50, 2000)) // 50秒の点だけ、東へ 2km 飛ぶ
    const drawing = splitPath(points, [])
    assert.equal(drawing.solid.length, 1)
    assert.equal(drawing.solid[0].length, points.length - 1)
  })

  it('区間の中に点がない（途切れただけ）でも、前後を点線にする', () => {
    const points = [...moving(0, 100, 10, 1.3, 0), ...moving(160, 300, 10, 1.3, 140)]
    const drawing = splitPath(points, findWeakSpans(points))
    assert.equal(drawing.dashed.length, 1)
    assert.equal(drawing.solid.length, 2)
  })
})

// ── 手元の記録（コミットしない。PM が 2026-12-30 にテストに使ってよいと決めた） ─────────────
const LOCAL = join(process.cwd(), 'temp-data', 'routes-20261230.json')

describe('手元の記録：2026-12-30 の行き（temp-data にあるときだけ）', () => {
  it('地下鉄の区間が地下と判定され、線が 1本の点線になり、長さが半分ほどになる', { skip: !existsSync(LOCAL) && 'temp-data/routes-20261230.json がない' }, () => {
    const data = JSON.parse(readFileSync(LOCAL, 'utf8')) as { trips: { direction: string; fixes: TimedPoint[] }[] }
    const trip = data.trips.find((t) => t.direction === 'outbound' && t.fixes.length > 0)
    assert.ok(trip)
    const t0 = trip.fixes[0].tMs
    const spans = findWeakSpans(trip.fixes)
    const under = spans.filter((s) => s.underground)
    assert.equal(under.length, 1)
    // 地下鉄に乗っていたのは、始めて約 13〜21分（12/30 に PM と確かめた範囲）
    assert.ok((under[0].startMs - t0) / 60000 < 13.5)
    assert.ok((under[0].endMs - t0) / 60000 > 19.5)
    const drawing = splitPath(trip.fixes, spans)
    let before = 0
    for (let i = 1; i < trip.fixes.length; i++) {
      const a = trip.fixes[i - 1]
      const b = trip.fixes[i]
      before += drawingDistanceM({ solid: [[a, b]], dashed: [] })
    }
    assert.ok(drawingDistanceM(drawing) < before * 0.6, `前 ${before}m → ${drawingDistanceM(drawing)}m`)
  })
})
