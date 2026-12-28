/**
 * 【開発用】福岡県警の犯罪オープンデータを取り込み、アプリに入れる JSON を作る（#149・ADR-008）。
 *
 * 使い方（Mac で、年に1回ほど。新しい年のデータが出たら PACKAGES に足す）
 *   node scripts/data/build-crime-data.ts --download   BODIK から CSV を temp-data/crime/ に落とし、JSON を作る
 *   node scripts/data/build-crime-data.ts              落としてある CSV から、JSON を作り直す
 *   node scripts/data/build-crime-data.ts --inspect    CSV ごとの見出しと行数を出す（年で書き方が違わないかを見る）
 *
 * 書き出すもの（public/data/。コミットする。誰でも同じ手順で作り直せるように）
 *   crime-stats.json      ② 集計：区（市区町村） × 時間帯 × 手口の件数と、均した値・区の平均との比
 *   crime-incidents.json  ① 出来事：人がねらわれる手口（ひったくり）だけ。ほかの手口は件数が多すぎる（8年で約9万件）
 *   manifest.json         出典の一覧：データ名・年・URL・ライセンス・取り込んだ日
 *
 * 元の CSV（temp-data/）はコミットしない。読み方・集計の計算は crimeCsv.ts（テストあり）。
 * 同じ CSV からは、同じ JSON ができる（取り込んだ日は、落としたときの日付を使う）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Incident, Manifest, SourceInfo } from '../../src/core/placeInfo.ts'
import { repoRoot } from '../lib/repoRoot.ts'
import { buildStats, decodeCsv, fillAreaCodes, kindOfResource, parseCrimeCsv, splitCsvLine } from './crimeCsv.ts'

/** BODIK の、年ごとのデータの番号（package の id）。新しい年が出たら足す */
const PACKAGES: { year: number; id: string }[] = [
  { year: 2018, id: '400009_hanzai' },
  { year: 2019, id: '400009_hanzai_r1' },
  { year: 2020, id: '400009_hanzair2' },
  { year: 2021, id: '400009_hanzair3' },
  { year: 2022, id: '400009_hanzair4' },
  { year: 2023, id: '400009_hanzair5' },
  { year: 2024, id: '400009_hanzair6' },
  { year: 2025, id: '400009_hanzair_r7' },
]

const API = 'https://data.bodik.jp/api/3/action/package_show?id='
const DATASET_PAGE = 'https://data.bodik.jp/dataset/'
/** 出典の id（StatsCell・Incident の source） */
const SOURCE_ID = 'fukuoka-police-crime'

/** 落とした年の目録（出典の一覧を作るため）。temp-data/crime/<year>/package.json に置く */
interface PackageInfo {
  year: number
  id: string
  title: string
  license: string
  /** 落とした日（YYYY-MM-DD） */
  fetchedAt: string
  resources: { name: string; url: string; file: string }[]
}

const root = repoRoot()
const rawDir = join(root, 'temp-data', 'crime')
const outDir = join(root, 'public', 'data')

/** 今日の日付（YYYY-MM-DD、端末の時刻で） */
function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** BODIK から、年ごとの目録と CSV を落とす。ファイルの名前は URL の最後の部分のまま */
async function download(): Promise<void> {
  for (const { year, id } of PACKAGES) {
    const dir = join(rawDir, String(year))
    mkdirSync(dir, { recursive: true })
    const res = await fetch(API + id)
    if (!res.ok) throw new Error(`${id} の目録を落とせませんでした：${res.status}`)
    const { result } = (await res.json()) as {
      result: { title: string; license_title: string; resources: { name: string; url: string; format: string }[] }
    }
    const resources = result.resources
      .filter((r) => r.format.toUpperCase() === 'CSV')
      .map((r) => ({ name: r.name, url: r.url, file: r.url.split('/').at(-1) ?? r.name }))
    for (const r of resources) {
      const csv = await fetch(r.url)
      if (!csv.ok) throw new Error(`${r.url} を落とせませんでした：${csv.status}`)
      // 文字コードは年で違う（cp932・UTF-8）ので、ここでは変えずにバイトのまま置く
      writeFileSync(join(dir, r.file), Buffer.from(await csv.arrayBuffer()))
    }
    const info: PackageInfo = { year, id, title: result.title, license: result.license_title, fetchedAt: today(), resources }
    writeFileSync(join(dir, 'package.json'), JSON.stringify(info, null, 2) + '\n')
    console.log(`${year}：${resources.length}ファイル`)
  }
}

/** 落としてある年の目録を読む */
function readPackages(): PackageInfo[] {
  return PACKAGES.map(({ year }) => {
    const file = join(rawDir, String(year), 'package.json')
    if (!existsSync(file)) throw new Error(`${file} がありません。--download を付けて落としてください`)
    return JSON.parse(readFileSync(file, 'utf8')) as PackageInfo
  })
}

/** 年の目録の CSV を、文字にして返す */
function readCsvs(pkg: PackageInfo): { name: string; text: string }[] {
  return pkg.resources.map((r) => ({ name: r.name, text: decodeCsv(readFileSync(join(rawDir, String(pkg.year), r.file))) }))
}

/** CSV ごとの見出しと、中身のある行の数を出す */
function inspect(): void {
  for (const pkg of readPackages()) {
    for (const { name, text } of readCsvs(pkg)) {
      const lines = text.split(/\r?\n/)
      const rows = lines.slice(1).filter((l) => l.replace(/[,"\s]/g, '') !== '').length
      console.log(`${pkg.year} ${name} ${rows}行 ｜ ${splitCsvLine(lines[0]).join(',')}`)
    }
  }
}

/** ライセンスの書き方をそろえる。BODIK は年で「Creative Commons Attribution」「…4.0 International」と書き方が違う */
function licenseLabel(licenses: string[]): string {
  return licenses.every((l) => l.startsWith('Creative Commons Attribution')) ? 'CC BY' : [...new Set(licenses)].join('・')
}

/** JSON を書く。中身は1行1件にして、差分を読みやすくする（全体を1行にすると、1件の違いでも全部が変わって見える） */
function writeRows(file: string, head: Record<string, unknown>, key: string, rows: readonly unknown[]): void {
  const headText = JSON.stringify(head).slice(1, -1)
  const body = rows.map((r) => '  ' + JSON.stringify(r)).join(',\n')
  writeFileSync(join(outDir, file), `{${headText}${headText ? ',' : ''}\n"${key}": [\n${body}\n]}\n`)
}

function build(): void {
  const packages = readPackages()
  const parsed: Incident[] = []
  for (const pkg of packages) {
    for (const { name, text } of readCsvs(pkg)) {
      const kind = kindOfResource(name)
      if (kind === null) throw new Error(`${pkg.year} の「${name}」の手口が分かりません。crimeCsv.ts の KIND_BY_NAME に足してください`)
      parsed.push(...parseCrimeCsv(text, kind, SOURCE_ID))
    }
  }
  const incidents = fillAreaCodes(parsed)
  const years = packages.map((p) => p.year)
  const { cells, unknownHour, unknownArea } = buildStats(incidents, years.length, SOURCE_ID)
  const snatch = incidents.filter((i) => i.targetsPerson)

  const source: SourceInfo = {
    id: SOURCE_ID,
    name: '福岡県 犯罪オープンデータ（福岡県警察）',
    years,
    url: DATASET_PAGE + packages.at(-1)?.id,
    license: licenseLabel(packages.map((p) => p.license)),
    // 落とした日のうち、いちばん新しい日
    fetchedAt: packages.map((p) => p.fetchedAt ?? '').sort().at(-1) ?? '',
    datasets: packages.map((p) => ({ year: p.year, url: DATASET_PAGE + p.id, license: p.license })),
  }
  const manifest: Manifest = { sources: [source] }

  mkdirSync(outDir, { recursive: true })
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  writeRows('crime-stats.json', { unknownHour, unknownArea }, 'cells', cells)
  writeRows('crime-incidents.json', {}, 'incidents', snatch)
  console.log(`出来事 ${incidents.length}件（うち、ひったくり ${snatch.length}件）・集計 ${cells.length}行・何時台が不明 ${JSON.stringify(unknownHour)}・市区町村が不明 ${JSON.stringify(unknownArea)}`)
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  if (args.includes('--download')) await download()
  if (args.includes('--inspect')) {
    inspect()
    return
  }
  build()
}

await main()
