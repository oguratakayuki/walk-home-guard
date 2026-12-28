/**
 * 【開発用】福岡県警の犯罪オープンデータの CSV を、共通の形（src/core/placeInfo.ts）にする（#149・ADR-008）。
 * ファイルの読み書きはしない（build-crime-data.ts が呼ぶ）。答えの分かっている文字列で、テストで確かめる。
 *
 * 年によって書き方が違う（2018〜2025年の 56ファイルを見た。2026-12-28）：
 * - 文字コード：cp932 と UTF-8（BOM つき）。値を "" で囲む年（2024年）もある
 * - 日付：'2018/4/7'・'2021-03-31'・'20240105'
 * - 何時台：'4' と '05'
 * - 場所の列：2018〜2019年は「発生場所の属性」、2020年からは「発生場所」
 * - 区切りのカンマだけの行（空の行）が、数万行入っている年がある
 */
import { fitGammaPrior, posteriorRate, priorMean } from '../../src/core/empiricalBayes.ts'
import {
  type Area,
  bandHours,
  CRIME_KINDS,
  type CrimeKind,
  type Incident,
  type StatsCell,
  TIME_BANDS,
  targetsPerson,
  timeBandOf,
} from '../../src/core/placeInfo.ts'

/** データの名前（「ひったくり（CSVファイル）」の前の部分）から、手口を決める */
const KIND_BY_NAME: Record<string, CrimeKind> = {
  ひったくり: 'snatch',
  自転車盗: 'bicycle',
  オートバイ盗: 'motorcycle',
  自動車盗: 'car',
  車上ねらい: 'carBreakIn',
  部品ねらい: 'parts',
  自動販売機ねらい: 'vending',
}

/** データの名前から手口を決める。知らない手口なら null（新しい手口が足されたら、KIND_BY_NAME に足す） */
export function kindOfResource(name: string): CrimeKind | null {
  // 「（」より前を取り出す。全角・半角の括弧のどちらでも。Ruby の name.split(/[（(]/).first
  const head = name.split(/[（(]/)[0].trim()
  return KIND_BY_NAME[head] ?? null
}

/** CSV の1行を、セルに分ける。"" で囲んだ値（中にカンマや "" があってもよい）も読む */
export function splitCsvLine(line: string): string[] {
  const cells: string[] = []
  let cell = ''
  let quoted = false
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"' // "" は、値の中の " 1つ
        i += 1
      } else if (ch === '"') quoted = false
      else cell += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      cells.push(cell.trim())
      cell = ''
    } else cell += ch
  }
  cells.push(cell.trim())
  return cells
}

/** 日付を YYYY-MM-DD にする。読めなければ null */
export function parseDate(text: string): string | null {
  // match は、正規表現に合えば [全体, (1), (2), (3)] を返す。Ruby の text.match(...)
  const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/.exec(text) ?? /^(\d{4})(\d{2})(\d{2})$/.exec(text)
  if (m === null) return null
  const [, y, mo, d] = m
  return `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`
}

/** 何時台を数にする（'05' → 5）。0〜23 でなければ null（'不明' など） */
export function parseHour(text: string): number | null {
  if (!/^\d{1,2}$/.test(text)) return null
  const h = Number(text)
  return h <= 23 ? h : null
}

/** 曜日（0 が日曜）。日付は YYYY-MM-DD。時差で日がずれないよう、世界標準時で数える */
export function weekdayOf(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

/** 1つの CSV（文字にしたもの）を、出来事の並びにする。空の行は飛ばす */
export function parseCrimeCsv(text: string, kind: CrimeKind, source: string): Incident[] {
  const [headerLine, ...lines] = text.split(/\r?\n/)
  const header = splitCsvLine(headerLine ?? '')
  /** 見出しの位置。候補のどれか（年で列名が違う）。なければ例外 */
  const column = (...names: string[]): number => {
    const i = header.findIndex((h) => names.includes(h))
    if (i < 0) throw new Error(`CSV に ${names.join('・')} の列がない（見出し：${headerLine}）`)
    return i
  }
  const code = column('市区町村コード（発生地）')
  const city = column('市区町村（発生地）')
  const town = column('町丁目（発生地）')
  const date = column('発生年月日（始期）')
  const hour = column('発生時（始期）')
  const place = column('発生場所', '発生場所の属性')

  const incidents: Incident[] = []
  for (const line of lines) {
    // 区切りのカンマ・"・空白しかない行は、空の行
    if (line.replace(/[,"\s]/g, '') === '') continue
    const cells = splitCsvLine(line)
    const day = parseDate(cells[date] ?? '')
    const area: Area = { code: cells[code] ?? '', name: cells[city] ?? '' }
    if (cells[town]) area.town = cells[town]
    incidents.push({
      kind,
      targetsPerson: targetsPerson(kind),
      date: day,
      hour: parseHour(cells[hour] ?? ''),
      weekday: day === null ? null : weekdayOf(day),
      area,
      placeType: cells[place] ?? '',
      granularity: area.town ? 'town' : 'municipality',
      source,
    })
  }
  return incidents
}

/**
 * 市区町村コードが空の出来事に、同じ市区町村の名前の、ほかの出来事のコードを入れる。
 * 2018年の那珂川市（2018年10月に町から市になった）で、コードが空の行があった。黙って集計から落とさないため。
 * 名前でも決まらなければ、コードは空のまま（buildStats が unknownArea に数える）
 */
export function fillAreaCodes(incidents: readonly Incident[]): Incident[] {
  const codeByName = new Map<string, string>()
  for (const i of incidents) if (i.area.code !== '' && !codeByName.has(i.area.name)) codeByName.set(i.area.name, i.area.code)
  return incidents.map((i) => (i.area.code !== '' ? i : { ...i, area: { ...i.area, code: codeByName.get(i.area.name) ?? '' } }))
}

/** CSV のバイトを文字にする。UTF-8 として読めればそのまま（先頭の BOM は外す）、だめなら cp932 */
export function decodeCsv(bytes: Uint8Array): string {
  try {
    // fatal: true で、UTF-8 として読めないバイトがあれば例外にする（cp932 と見分けるため）
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '')
  } catch {
    return new TextDecoder('shift_jis').decode(bytes)
  }
}

/** 小数を n 桁に丸める（JSON を小さくするため）。Ruby の x.round(n) */
function round(x: number, digits: number): number {
  const k = 10 ** digits
  return Math.round(x * k) / k
}

/**
 * 出来事から、区（市区町村） × 時間帯 × 手口の集計を作る。
 * - どこかの手口で1件でもあった区は、すべての時間帯・手口の行を作る（0件の区も、均した値が要るため）
 * - 均す前提（ガンマ分布）は、手口 × 時間帯ごとに、区をまたいで求める。機会の量は「年数 × 時間帯の時間数」
 * - 何時台が分からない出来事は、時間帯に入れず unknownHour に数える。市区町村が分からない出来事は unknownArea に数える
 *   （先に fillAreaCodes でコードを補っておく）
 */
export function buildStats(
  incidents: readonly Incident[],
  years: number,
  source: string,
): { cells: StatsCell[]; unknownHour: Partial<Record<CrimeKind, number>>; unknownArea: Partial<Record<CrimeKind, number>> } {
  const areas = new Map<string, Area>()
  const counts = new Map<string, number>()
  const unknownHour: Partial<Record<CrimeKind, number>> = {}
  const unknownArea: Partial<Record<CrimeKind, number>> = {}
  /** 集計の鍵（区・時間帯・手口） */
  const key = (code: string, band: string, kind: string) => `${code}|${band}|${kind}`
  for (const i of incidents) {
    if (i.area.code === '') {
      unknownArea[i.kind] = (unknownArea[i.kind] ?? 0) + 1
      continue
    }
    // 町丁目は持たない（区の集計なので）。名前は最初に見たもの
    if (!areas.has(i.area.code)) areas.set(i.area.code, { code: i.area.code, name: i.area.name })
    if (i.hour === null) {
      unknownHour[i.kind] = (unknownHour[i.kind] ?? 0) + 1
      continue
    }
    const k = key(i.area.code, timeBandOf(i.hour), i.kind)
    counts.set(k, (counts.get(k) ?? 0) + 1)
  }

  const sortedAreas = [...areas.values()].sort((a, b) => a.code.localeCompare(b.code))
  const cells: StatsCell[] = []
  for (const kind of CRIME_KINDS) {
    for (const { id: band } of TIME_BANDS) {
      const exposure = years * bandHours(band)
      const items = sortedAreas.map((area) => ({ area, count: counts.get(key(area.code, band, kind)) ?? 0, exposure }))
      const prior = fitGammaPrior(items)
      const mean = priorMean(prior)
      for (const { area, count } of items) {
        const rate = posteriorRate(count, exposure, prior)
        cells.push({
          area,
          band,
          kind,
          count,
          years,
          // rate は「1年・1時間あたり」。時間帯の時間数をかけて、1年あたりにする
          smoothedPerYear: round(rate * bandHours(band), 3),
          ratioToAverage: mean === 0 ? 0 : round(rate / mean, 3),
          granularity: 'municipality',
          source,
        })
      }
    }
  }
  return { cells, unknownHour, unknownArea }
}
