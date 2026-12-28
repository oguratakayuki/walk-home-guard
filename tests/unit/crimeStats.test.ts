/**
 * 場所と時間の情報の形（src/core/placeInfo.ts）と、犯罪の集計の引き方（src/core/crimeStats.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #149・ADR-008）
 * - 時間帯：0〜23時台が、朝・昼・夕・夜のどれか1つに入る。夜は日をまたぐ。時間の合計は 24
 * - 集計から、区の一覧（県全体を除く）と、区の時間帯 × 手口の表を引ける。ない組み合わせは undefined
 * - 出典を「名前（年の範囲、ライセンス）」の1行にできる（画面に根拠を出すため）
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { areasOf, bandTable, PREFECTURE_CODE, sourceLine } from '../../src/core/crimeStats.ts'
import { bandHours, type CrimeStatsFile, type StatsCell, TIME_BANDS, timeBandOf } from '../../src/core/placeInfo.ts'

describe('placeInfo：時間帯', () => {
  it('どの時間台も、ちょうど1つの時間帯に入る。夜は 19〜23時台と 0〜4時台', () => {
    assert.equal(timeBandOf(4), 'night')
    assert.equal(timeBandOf(5), 'morning')
    assert.equal(timeBandOf(15), 'day')
    assert.equal(timeBandOf(18), 'evening')
    assert.equal(timeBandOf(19), 'night')
    assert.equal(timeBandOf(0), 'night')
    assert.throws(() => timeBandOf(24))
  })

  it('時間帯の長さの合計は 24時間', () => {
    assert.equal(TIME_BANDS.reduce((sum, b) => sum + bandHours(b.id), 0), 24)
    assert.equal(bandHours('night'), 10)
  })
})

describe('crimeStats：集計を引く', () => {
  const cell = (code: string, name: string, band: StatsCell['band'], kind: StatsCell['kind'], count: number): StatsCell => ({
    area: { code, name },
    band,
    kind,
    count,
    years: 8,
    smoothedPerYear: count / 8,
    ratioToAverage: 1,
    granularity: 'municipality',
    source: 'src',
  })
  const file: CrimeStatsFile = {
    unknownHour: {},
    unknownArea: {},
    cells: [cell('401002', 'B区', 'night', 'snatch', 3), cell('401001', 'A区', 'night', 'snatch', 1), cell(PREFECTURE_CODE, '福岡県', 'night', 'snatch', 4)],
  }

  it('区の一覧は、コードの順。県全体は入れない', () => {
    assert.deepEqual(areasOf(file).map((a) => a.name), ['A区', 'B区'])
  })

  it('区の表は、時間帯の順に並び、ない組み合わせは undefined', () => {
    const table = bandTable(file, '401002')
    assert.deepEqual(table.map((r) => r.band), ['morning', 'day', 'evening', 'night'])
    assert.equal(table[3].cells.snatch?.count, 3)
    assert.equal(table[0].cells.snatch, undefined)
    assert.equal(table[3].cells.bicycle, undefined)
  })

  it('出典を1行にする。知らない出典は id のまま', () => {
    const manifest = { sources: [{ id: 'src', name: '県の犯罪データ', years: [2018, 2025, 2020], url: 'u', license: 'CC BY', fetchedAt: '2026-12-28' }] }
    assert.equal(sourceLine(manifest, 'src'), '県の犯罪データ（2018〜2025年、CC BY）')
    assert.equal(sourceLine(manifest, 'other'), 'other')
  })
})
