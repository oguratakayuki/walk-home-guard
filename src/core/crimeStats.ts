/**
 * 犯罪の集計（② StatsCell）を、エリアと時間帯で引く（#149・ADR-008）。
 *
 * 集計そのものは、ビルドのときに scripts/data/build-crime-data.ts が作り、public/data/crime-stats.json に置く。
 * ここは、読み込んだ JSON を受け取って引くだけ（ファイルを読む・位置を知るのは ui の役目）。
 *
 * あとで足す：
 * - 今いる位置から区を決める（区の境界。最小構成では、解析ビューで区を選ぶ）
 * - 町丁目まで細かく引く（#151。StatsCell.area.town が入る）
 * - 見守り画面に一言出す（#153）・警戒レベルに使う（#112・ADR-007）
 */
import { type Area, CRIME_KINDS, type CrimeKind, type CrimeStatsFile, type Manifest, type StatsCell, TIME_BANDS, type TimeBand } from './placeInfo.ts'

/** 県全体を表すエリアのコード */
export const PREFECTURE_CODE = '40'

/** 集計にあるエリア（県全体を除く）。コードの順 */
export function areasOf(file: CrimeStatsFile): Area[] {
  const byCode = new Map<string, Area>()
  for (const cell of file.cells) if (cell.area.code !== PREFECTURE_CODE) byCode.set(cell.area.code, cell.area)
  // localeCompare で、文字列として並べる。Ruby の sort_by(&:code)
  return [...byCode.values()].sort((a, b) => a.code.localeCompare(b.code))
}

/**
 * エリアの、時間帯 × 手口の表。ない組み合わせ（件数 0 で均した値もない）は undefined。
 * 行は TIME_BANDS の順、列は CRIME_KINDS の順
 */
export function bandTable(file: CrimeStatsFile, areaCode: string): { band: TimeBand; cells: Record<CrimeKind, StatsCell | undefined> }[] {
  const mine = file.cells.filter((c) => c.area.code === areaCode)
  return TIME_BANDS.map(({ id }) => ({
    band: id,
    // Object.fromEntries は [キー, 値] の並びから、オブジェクトを作る。Ruby の to_h
    cells: Object.fromEntries(CRIME_KINDS.map((kind) => [kind, mine.find((c) => c.band === id && c.kind === kind)])) as Record<
      CrimeKind,
      StatsCell | undefined
    >,
  }))
}

/** 出典を1行にする（例：'福岡県 犯罪オープンデータ（2018〜2025年、CC BY 4.0）'）。知らない id ならそのまま */
export function sourceLine(manifest: Manifest, sourceId: string): string {
  const s = manifest.sources.find((x) => x.id === sourceId)
  if (s === undefined) return sourceId
  const years = s.years.length === 0 ? '' : `${Math.min(...s.years)}〜${Math.max(...s.years)}年、`
  return `${s.name}（${years}${s.license}）`
}
