/**
 * 【結合テスト】機能14：場所と時間の情報（docs/01-features.md・ADR-008）
 *
 * [実現したい機能]
 * 解析ビューで区・市町村を選ぶと、時間帯 × 手口の件数と、区の平均との比と、出典が見える。
 *
 * [このファイルが担保すること]
 * コミットしてある public/data/ の JSON（アプリがそのまま読むもの）を、画面と同じ関数（src/core/crimeStats.ts）で引いたときに：
 * - どの区も、4つの時間帯 × 7つの手口がすべてそろっている（表に「—」が出ない）
 * - どの行も、細かさと出典を持ち、出典は manifest.json にある（根拠を必ず出せる）
 * - 件数の合計が、出来事の数から何時台・市区町村が不明な分を引いた数と合う（取り込みで出来事を黙って落としていない）
 * - ひったくりの出来事の JSON は、人がねらわれる手口だけ
 *
 * JSON を作り直したら（scripts/data/build-crime-data.ts）、このテストも流す。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { areasOf, bandTable, sourceLine } from '../../src/core/crimeStats.ts'
import { CRIME_KINDS, type CrimeStatsFile, type Incident, type Manifest } from '../../src/core/placeInfo.ts'

const read = <T,>(name: string): T => JSON.parse(readFileSync(new URL(`../../public/data/${name}`, import.meta.url), 'utf8')) as T
const stats = read<CrimeStatsFile>('crime-stats.json')
const manifest = read<Manifest>('manifest.json')
const { incidents } = read<{ incidents: Incident[] }>('crime-incidents.json')

describe('機能14：場所と時間の情報 — 区を選ぶと、時間帯 × 手口の表と出典が出る', () => {
  it('どの区も、4つの時間帯 × 7つの手口がそろっている', () => {
    const areas = areasOf(stats)
    assert.ok(areas.length > 50, `区・市町村が ${areas.length}`)
    for (const area of areas) {
      for (const row of bandTable(stats, area.code)) {
        for (const kind of CRIME_KINDS) assert.ok(row.cells[kind] !== undefined, `${area.name} の ${row.band} の ${kind}`)
      }
    }
  })

  it('どの行も細かさと出典を持ち、出典は manifest.json にある', () => {
    const ids = new Set(manifest.sources.map((s) => s.id))
    for (const cell of stats.cells) {
      assert.ok(ids.has(cell.source))
      assert.equal(cell.granularity, 'municipality')
    }
    assert.match(sourceLine(manifest, stats.cells[0].source), /福岡県.*（2018〜\d{4}年、CC BY）/)
  })

  it('ひったくりの件数の合計と出来事の数が合う。出来事の JSON は、人がねらわれる手口だけ', () => {
    const snatchCount = stats.cells.filter((c) => c.kind === 'snatch').reduce((sum, c) => sum + c.count, 0)
    const unknown = (stats.unknownHour.snatch ?? 0) + (stats.unknownArea.snatch ?? 0)
    assert.equal(snatchCount + unknown, incidents.length)
    assert.ok(incidents.every((i) => i.kind === 'snatch' && i.targetsPerson))
  })
})
