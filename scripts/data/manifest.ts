/**
 * 【開発用】public/data/manifest.json（出典の一覧）に、1つの出典を書き込む（#187）。
 *
 * 公開データごとに、取り込む道具が別にある（build-crime-data.ts・build-rail-data.ts）。
 * どの道具も、同じ id の行だけを置き換え、ほかの出典は残す（まるごと書き直すと、ほかの道具の出典が消える）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Manifest, SourceInfo } from '../../src/core/placeInfo.ts'

/** 同じ id があれば置き換え、なければ足す。並びは id の順にする（作り直しても差分が出ないように） */
export function upsertSource(manifest: Manifest, source: SourceInfo): Manifest {
  const others = manifest.sources.filter((s) => s.id !== source.id)
  return { sources: [...others, source].sort((a, b) => a.id.localeCompare(b.id)) }
}

export function writeSource(path: string, source: SourceInfo): void {
  const current: Manifest = existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as Manifest) : { sources: [] }
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, JSON.stringify(upsertSource(current, source), null, 2) + '\n')
}
