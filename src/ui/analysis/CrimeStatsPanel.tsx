/**
 * 解析ビューの「場所と時間の情報」（#149・ADR-008）。区を選ぶと、時間帯 × 手口の件数と、区の平均との比が表で出る。
 *
 * - データは public/data/ の JSON（ビルドのときに scripts/data/build-crime-data.ts が作る）。開いたときに初めて読む（約 430KB）
 * - 今いる位置から区を決めることは、まだしない（区の境界を入れていない。最小構成）。位置はどこにも送らない
 * - 表の下に、出典（データ名・年・ライセンス）と、読み方の注意を出す
 *
 * あとで足す：町丁目まで（#151）・見守り画面に一言（#153）・警戒レベルに使う（#112）
 */
import { useState } from 'react'
import { areasOf, bandTable, sourceLine } from '../../core/crimeStats.ts'
import { CRIME_KIND_LABELS, CRIME_KINDS, type CrimeStatsFile, type Manifest, TIME_BANDS } from '../../core/placeInfo.ts'

/** 読み込んだデータ。読み込み前は null */
interface Loaded {
  stats: CrimeStatsFile
  manifest: Manifest
}

/** public/data/ の JSON を読む。import.meta.env.BASE_URL は、アプリを置いた場所（GitHub Pages ならリポジトリ名の下）。Rails の asset_path に近い */
async function loadData(): Promise<Loaded> {
  const read = async <T,>(name: string): Promise<T> => {
    const res = await fetch(`${import.meta.env.BASE_URL}data/${name}`)
    if (!res.ok) throw new Error(`${name} を読めませんでした（${res.status}）`)
    return (await res.json()) as T
  }
  const [stats, manifest] = await Promise.all([read<CrimeStatsFile>('crime-stats.json'), read<Manifest>('manifest.json')])
  return { stats, manifest }
}

/** 比の見た目（CSS のクラス）。平均の 2倍以上は強調する */
function ratioClass(ratio: number): string {
  return ratio >= 2 ? 'ratio high' : 'ratio'
}

export function CrimeStatsPanel() {
  const [data, setData] = useState<Loaded | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [areaCode, setAreaCode] = useState<string>('')

  /** 開いたときに読む。<details> の onToggle は、開く・閉じるのたびに呼ばれる */
  const onToggle = (open: boolean) => {
    if (!open || data !== null) return
    loadData()
      .then((loaded) => {
        setData(loaded)
        setAreaCode(areasOf(loaded.stats)[0]?.code ?? '')
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
  }

  const areas = data ? areasOf(data.stats) : []
  const table = data && areaCode ? bandTable(data.stats, areaCode) : []
  const source = data?.stats.cells[0]?.source

  return (
    <details className="detail" onToggle={(e) => onToggle(e.currentTarget.open)}>
      <summary>場所と時間の情報（犯罪のオープンデータ）</summary>
      {error && <p className="note">⚠️ {error}</p>}
      {data === null && error === null && <p className="note">読み込んでいます…</p>}
      {data && (
        <>
          <label className="feature-select">
            区・市町村
            <select value={areaCode} onChange={(e) => setAreaCode(e.target.value)}>
              {areas.map((a) => (
                <option key={a.code} value={a.code}>
                  {a.name}
                </option>
              ))}
            </select>
          </label>
          <div className="crime-table">
            <table className="checks">
              <thead>
                <tr>
                  <th>時間帯</th>
                  {CRIME_KINDS.map((kind) => (
                    <th key={kind}>{CRIME_KIND_LABELS[kind]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.map((row) => (
                  <tr key={row.band}>
                    <th>{TIME_BANDS.find((b) => b.id === row.band)?.label}</th>
                    {CRIME_KINDS.map((kind) => {
                      const cell = row.cells[kind]
                      return (
                        <td key={kind}>
                          {cell === undefined ? (
                            '—'
                          ) : (
                            <>
                              {cell.count}件 <span className={ratioClass(cell.ratioToAverage)}>×{cell.ratioToAverage.toFixed(1)}</span>
                            </>
                          )}
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="note">
            件数は{table[0]?.cells.snatch?.years ?? ''}年分の合計です。「×」は、件数の少ない区ほど県全体の傾向に寄せて見積もった値の、区・市町村の平均との比です。
            人口や人通りで割っていないので、人の多い区ほど大きく出ます。何時台・市区町村が分からない出来事は、表に入れていません。
          </p>
          {source && <p className="note">出典：{sourceLine(data.manifest, source)}。取り込んだ日 {data.manifest.sources.find((s) => s.id === source)?.fetchedAt}</p>}
        </>
      )}
    </details>
  )
}
