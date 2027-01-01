/**
 * 【開発用】国土数値情報「鉄道データ」（国土交通省）から、福岡県のまわりの路線と駅を切り出し、アプリに入れる JSON を作る（#187）。
 *
 * 使い方（Mac で、年に1回ほど。新しい年度のデータが出たら YEAR と URL を直す）
 *   1. 下の DATA_URL の zip を落とし、temp-data/n02-25/ に展開する（GeoJSON が N02-25_GML/UTF-8/ に入る）
 *   2. node scripts/data/build-rail-data.ts [GeoJSON のディレクトリ]
 *
 * 書き出すもの（public/data/。コミットする。誰でも同じ手順で作り直せるように）
 *   rail-fukuoka.json   路線（区間ごとの折れ線）と駅。形は src/core/railNetwork.ts の RailData
 *   manifest.json       出典の一覧に、この出典の行を足す（ほかの出典は残す）
 *
 * ライセンスは CC BY 4.0。使うときは出典を書き、加工したことを書く（画面の出典の表示と ADR-011 の追記）。
 * 元のファイル（temp-data/）はコミットしない。切り出し方は railGeojson.ts（テストあり）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { SourceInfo } from '../../src/core/placeInfo.ts'
import { repoRoot } from '../lib/repoRoot.ts'
import { writeSource } from './manifest.ts'
import { type N02Feature, toRailData } from './railGeojson.ts'

const YEAR = 2025
const SOURCE_ID = 'mlit-ksj-n02'
const PAGE_URL = 'https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html'
const DATA_URL = 'https://nlftp.mlit.go.jp/ksj/gml/data/N02/N02-25/N02-25_GML.zip'
/** 取り込んだ日（zip を落とした日）。作り直しても差分が出ないよう、ここに書く */
const FETCHED_AT = '2026-12-31'

const root = repoRoot()
const dir = process.argv[2] ?? join(root, 'temp-data', 'n02-25', 'N02-25_GML', 'UTF-8')
const read = (file: string) => (JSON.parse(readFileSync(join(dir, file), 'utf8')) as { features: N02Feature[] }).features
const outDir = join(root, 'public', 'data')

const data = toRailData(read('N02-25_RailroadSection.geojson'), read('N02-25_Station.geojson'), SOURCE_ID)

// 1行に路線 1本・駅 1つ（差分が読めるように。犯罪データと同じ書き方）
const rows = (items: readonly unknown[]) => items.map((x) => '  ' + JSON.stringify(x)).join(',\n')
writeFileSync(
  join(outDir, 'rail-fukuoka.json'),
  `{"source": ${JSON.stringify(SOURCE_ID)},\n"lines": [\n${rows(data.lines)}\n],\n"stations": [\n${rows(data.stations)}\n]}\n`,
)

const source: SourceInfo = {
  id: SOURCE_ID,
  name: '国土数値情報（鉄道データ）（国土交通省）',
  years: [YEAR],
  url: PAGE_URL,
  license: 'CC BY 4.0',
  fetchedAt: FETCHED_AT,
}
writeSource(join(outDir, 'manifest.json'), source)

const points = data.lines.reduce((n, l) => n + l.paths.reduce((m, p) => m + p.length, 0), 0)
console.log(`路線 ${data.lines.length}本（うち地下鉄 ${data.lines.filter((l) => l.subway).length}本）・頂点 ${points}・駅 ${data.stations.length}（元：${DATA_URL}）`)
