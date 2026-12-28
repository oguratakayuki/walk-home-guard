/**
 * 犯罪オープンデータの CSV の読み方と集計（scripts/data/crimeCsv.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #149・ADR-008）
 * - 年で違う書き方を、同じ形に読む（実際の 56ファイルで見た違い。2026-12-28）
 *   - 文字コード：cp932 と UTF-8（BOM つき）
 *   - 日付：'2018/4/7'・'2021-03-31'・'20240105'
 *   - 何時台：'4' と '05'。読めなければ null
 *   - 場所の列：「発生場所の属性」（2018〜2019年）と「発生場所」（2020年から）
 *   - "" で囲んだ値（2024年）
 * - 区切りのカンマだけの行（空の行）は飛ばす（数万行入った年がある）
 * - 集計：出来事のなかった区も、すべての時間帯・手口の行ができる（均した値が要るため）
 * - 集計：何時台が分からない出来事は、時間帯に入れずに数える
 * - 市区町村コードが空の出来事（2018年の那珂川市で見つかった）は、同じ名前のほかの出来事のコードで補う。
 *   補えなければ、区に入れずに数える（黙って落とさない）
 *
 * 単体テスト：手で作った短い CSV で確かめる。実際のファイルから作った JSON は、public/data/ にコミットしてある。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { CRIME_KINDS, TIME_BANDS } from '../../src/core/placeInfo.ts'
import { buildStats, decodeCsv, fillAreaCodes, kindOfResource, parseCrimeCsv, parseDate, parseHour, splitCsvLine, weekdayOf } from '../../scripts/data/crimeCsv.ts'

const HEAD_2018 = '罪名,手口,管轄警察署（発生地）,管轄交番・駐在所（発生地）,市区町村コード（発生地）,都道府県（発生地）,市区町村（発生地）,町丁目（発生地）,発生年月日（始期）,発生時（始期）,発生場所の属性,被害者の性別'
const HEAD_2024 = HEAD_2018.split(',').map((h) => `"${h === '発生場所の属性' ? '発生場所' : h}"`).join(',')

describe('crimeCsv：値の読み方', () => {
  it('日付は3つの書き方を YYYY-MM-DD にし、曜日を出す', () => {
    assert.equal(parseDate('2018/4/7'), '2018-04-07')
    assert.equal(parseDate('2021-03-31'), '2021-03-31')
    assert.equal(parseDate('20240105'), '2024-01-05')
    assert.equal(parseDate('不明'), null)
    assert.equal(weekdayOf('2018-04-07'), 6) // 土曜
  })

  it('何時台は 0〜23 の数にし、読めなければ null', () => {
    assert.equal(parseHour('4'), 4)
    assert.equal(parseHour('05'), 5)
    assert.equal(parseHour('24'), null)
    assert.equal(parseHour(''), null)
  })

  it('"" で囲んだ値・中のカンマも、1つのセルとして読む', () => {
    assert.deepEqual(splitCsvLine('"a","b,c",d'), ['a', 'b,c', 'd'])
    assert.deepEqual(splitCsvLine('"say ""hi"""'), ['say "hi"'])
  })

  it('データの名前から手口を決める。知らない手口は null', () => {
    assert.equal(kindOfResource('ひったくり（CSVファイル）'), 'snatch')
    assert.equal(kindOfResource('自転車盗（ＣＳＶファイル）'), 'bicycle')
    assert.equal(kindOfResource('すり（CSVファイル）'), null)
  })

  it('文字コードは、UTF-8（BOM つき）も cp932 も読む', () => {
    const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('罪名')])
    assert.equal(decodeCsv(utf8), '罪名')
    // 「罪名」の cp932 のバイト
    assert.equal(decodeCsv(new Uint8Array([0x8d, 0xdf, 0x96, 0xbc])), '罪名')
  })
})

describe('crimeCsv：1つの CSV を出来事にする', () => {
  it('2018年の形（場所の属性）：空の行を飛ばし、区・町丁目・何時台・場所を読む', () => {
    const csv = [HEAD_2018, '窃盗,ひったくり,署,交番,401064,福岡県,北九州市小倉北区,宇佐町１丁目,2018/4/7,4,道路上,女性', ',,,,,,,,,,,', ''].join('\r\n')
    const [incident, ...rest] = parseCrimeCsv(csv, 'snatch', 'src')
    assert.equal(rest.length, 0)
    assert.deepEqual(incident, {
      kind: 'snatch',
      targetsPerson: true,
      date: '2018-04-07',
      hour: 4,
      weekday: 6,
      area: { code: '401064', name: '北九州市小倉北区', town: '宇佐町１丁目' },
      placeType: '道路上',
      granularity: 'town',
      source: 'src',
    })
  })

  it('2024年の形（"" で囲む・場所の列名が違う・何時台が 2桁）も、同じ形に読む。町丁目がなければ細かさは区', () => {
    const csv = [HEAD_2024, '"窃盗","自転車盗","署","交番","401331","福岡県","福岡市中央区","","20241011","07","その他","男性"'].join('\n')
    const [incident] = parseCrimeCsv(csv, 'bicycle', 'src')
    assert.equal(incident.hour, 7)
    assert.equal(incident.placeType, 'その他')
    assert.equal(incident.targetsPerson, false)
    assert.deepEqual(incident.area, { code: '401331', name: '福岡市中央区' })
    assert.equal(incident.granularity, 'municipality')
  })

  it('必要な列がなければ、列名つきで止まる', () => {
    assert.throws(() => parseCrimeCsv('罪名,手口\n窃盗,ひったくり', 'snatch', 'src'), /市区町村コード（発生地） の列がない/)
  })
})

describe('crimeCsv：市区町村コードが空の出来事', () => {
  const csv = [
    HEAD_2018,
    '窃盗,ひったくり,署,交番,402311,福岡県,那珂川市,,2018/12/1,1,道路上,女性',
    '窃盗,ひったくり,署,交番,,福岡県,那珂川市,,2018/11/12,1,道路上,女性',
    '窃盗,ひったくり,署,交番,,福岡県,どこか,,2018/11/13,1,道路上,女性',
  ].join('\n')
  const incidents = fillAreaCodes(parseCrimeCsv(csv, 'snatch', 'src'))

  it('同じ名前のほかの出来事のコードで補う。補えなければ空のまま', () => {
    assert.deepEqual(incidents.map((i) => i.area.code), ['402311', '402311', ''])
  })

  it('集計では、補えなかった出来事を区に入れずに数える', () => {
    const { cells, unknownArea } = buildStats(incidents, 1, 'src')
    assert.equal(cells.filter((c) => c.kind === 'snatch').reduce((sum, c) => sum + c.count, 0), 2)
    assert.deepEqual(unknownArea, { snatch: 1 })
  })
})

describe('crimeCsv：区 × 時間帯 × 手口の集計', () => {
  const csv = [
    HEAD_2018,
    '窃盗,ひったくり,署,交番,401001,福岡県,A区,,2018/1/1,22,道路上,女性',
    '窃盗,ひったくり,署,交番,401001,福岡県,A区,,2018/1/2,2,道路上,女性',
    '窃盗,ひったくり,署,交番,401002,福岡県,B区,,2018/1/3,不明,道路上,女性',
    '窃盗,ひったくり,署,交番,401003,福岡県,C区,,2018/1/4,12,道路上,女性',
  ].join('\n')
  const { cells, unknownHour } = buildStats(parseCrimeCsv(csv, 'snatch', 'src'), 8, 'src')

  it('出来事のあった区ごとに、すべての時間帯・手口の行ができる', () => {
    assert.equal(cells.length, 3 * TIME_BANDS.length * CRIME_KINDS.length)
  })

  it('夜は日をまたいで数える（22時台と 2時台）。何時台が不明な出来事は、時間帯に入れずに数える', () => {
    const night = cells.find((c) => c.area.code === '401001' && c.band === 'night' && c.kind === 'snatch')
    assert.equal(night?.count, 2)
    assert.deepEqual(unknownHour, { snatch: 1 })
    // B区は時間帯に入る出来事がないので、どの時間帯も 0件（でも行はある）
    assert.ok(cells.filter((c) => c.area.code === '401002' && c.kind === 'snatch').every((c) => c.count === 0))
  })

  it('均した値と比：件数の多い区ほど比が大きい。0件の区も 0 より大きい（全体の平均に寄せる）', () => {
    const nightOf = (code: string) => cells.find((c) => c.area.code === code && c.band === 'night' && c.kind === 'snatch')
    const a = nightOf('401001')
    const b = nightOf('401002')
    assert.ok(a !== undefined && b !== undefined)
    assert.ok(a.ratioToAverage > b.ratioToAverage)
    assert.ok(b.smoothedPerYear > 0)
  })
})
