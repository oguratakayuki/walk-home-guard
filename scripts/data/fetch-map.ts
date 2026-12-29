/**
 * 【開発用】アプリに入れる福岡の地図のファイル（PMTiles）を作る（#177、ADR-011 の 6）。
 *
 * 使い方（ビルドの前に1回。CI の APK のビルドでも流す）
 *   npm run fetch:map                    Protomaps のいちばん新しい地図から、福岡市とその周りを切り出す
 *   npm run fetch:map -- --build 20261228 地図の版（日付）を決めて切り出す
 *   npm run fetch:map -- --dry-run       切り出さずに、大きさだけを見る
 *
 * 要るもの：Protomaps の道具 go-pmtiles（`go install github.com/protomaps/go-pmtiles@v1.31.2`）。
 * 環境変数 PMTILES で場所を指定できる。なければ PATH と、go の bin（$(go env GOPATH)/bin）を探す。
 *
 * 書き出すもの：public/map/fukuoka.pmtiles（約 26MB）。**コミットしない**（.gitignore）。
 * アプリは、このファイルだけを読み、地図のために外へは通信しない。外へ取りに行くのは、このスクリプトを流す開発者の Mac だけ。
 *
 * 地図のデータは OpenStreetMap（ODbL）。画面の隅に「© OpenStreetMap contributors」を出す（RouteMap.tsx）。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot } from '../lib/repoRoot.ts'

/** 切り出す範囲（経度・緯度の 西,南,東,北）。福岡市と、周りの通勤の範囲（春日・大野城・糟屋など） */
const MAP_BBOX = '130.15,33.45,130.65,33.75'
/** 拡大の段階の上限。Protomaps の地図は 15 まで。アプリはそれより拡大するとき、15 を引き伸ばす */
const MAP_MAX_ZOOM = 15
const BUILDS = 'https://build-metadata.protomaps.dev/builds.json'
const BUILD_URL = (key: string) => `https://build.protomaps.com/${key}`

function pmtilesCommand(): string {
  if (process.env.PMTILES) return process.env.PMTILES
  try {
    execFileSync('go-pmtiles', ['version'], { stdio: 'ignore' })
    return 'go-pmtiles'
  } catch {
    const gopath = execFileSync('go', ['env', 'GOPATH'], { encoding: 'utf8' }).trim()
    const path = join(gopath, 'bin', 'go-pmtiles')
    if (existsSync(path)) return path
    throw new Error('go-pmtiles がない。`go install github.com/protomaps/go-pmtiles@v1.31.2` で入れる')
  }
}

/** いちばん新しい地図の版（例：20261228.pmtiles） */
async function latestBuild(): Promise<string> {
  const builds = (await (await fetch(BUILDS)).json()) as { key: string }[]
  const last = builds.at(-1)
  if (!last) throw new Error('地図の版の一覧が空')
  return last.key
}

async function main(argv: string[]): Promise<void> {
  const dryRun = argv.includes('--dry-run')
  const buildIndex = argv.indexOf('--build')
  const key = buildIndex >= 0 ? `${argv[buildIndex + 1]}.pmtiles` : await latestBuild()
  const outDir = join(repoRoot(), 'public', 'map')
  const out = join(outDir, 'fukuoka.pmtiles')
  mkdirSync(outDir, { recursive: true })
  console.log(`地図の版 ${key}・範囲 ${MAP_BBOX}・拡大 ${MAP_MAX_ZOOM} まで`)
  const args = ['extract', BUILD_URL(key), dryRun ? '/dev/null' : out, `--bbox=${MAP_BBOX}`, `--maxzoom=${MAP_MAX_ZOOM}`]
  if (dryRun) args.push('--dry-run')
  execFileSync(pmtilesCommand(), args, { stdio: 'inherit' })
  if (!dryRun) console.log(`書き出しました：${out}（${(statSync(out).size / 1024 / 1024).toFixed(1)}MB）`)
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
