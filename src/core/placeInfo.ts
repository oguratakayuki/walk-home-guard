/**
 * 場所と時間の情報の、共通の形（#149・ADR-008）。出来事・集計・場所の3つにそろえる。
 *
 * 公開データ（今は福岡県警の犯罪オープンデータ）は、ビルドのときに scripts/data/ がこの形にして、public/data/ に JSON で置く。
 * アプリは、その JSON を読み、この形のまま使う。新しい出典やエリアの細かさを足しても、形は変えない。
 *
 * | 形 | 1つが表すもの |
 * |----|----|
 * | Incident（出来事） | 1件の犯罪 |
 * | StatsCell（集計） | エリア × 時間帯 × 手口 |
 * | Place（場所） | 位置のある点（交番・24時間の店など）。形だけ。中身は #17 で入れる |
 *
 * どの形も「細かさ」と「出典」を持つ。画面では「県警のデータ（2018〜2025年）では…」と、根拠つきで出すため。
 * 利用者の位置は、どこにも送らない（このファイルは、データを引くだけ）。
 */

/** どこまで細かく分かっているか。位置のない集計（PDF など）は prefecture として入れる（#152） */
export type Granularity = 'town' | 'municipality' | 'prefecture'

/** 手口。人がねらわれるのは snatch（ひったくり）だけ */
export const CRIME_KINDS = ['snatch', 'bicycle', 'motorcycle', 'car', 'carBreakIn', 'parts', 'vending'] as const
// (typeof CRIME_KINDS)[number] は、配列の中身の文字列のどれか、という型。Ruby の CRIME_KINDS.include? を型でする
export type CrimeKind = (typeof CRIME_KINDS)[number]

export const CRIME_KIND_LABELS: Record<CrimeKind, string> = {
  snatch: 'ひったくり',
  bicycle: '自転車盗',
  motorcycle: 'オートバイ盗',
  car: '自動車盗',
  carBreakIn: '車上ねらい',
  parts: '部品ねらい',
  vending: '自動販売機ねらい',
}

/** 人がねらわれる手口か（物だけがねらわれる手口と分けて見るため） */
export function targetsPerson(kind: CrimeKind): boolean {
  return kind === 'snatch'
}

/** エリア。code は市区町村コード（6桁）。県全体は '40'。町丁目まで分かれば town（#151 で使う） */
export interface Area {
  code: string
  name: string
  town?: string
}

/** 出典。id で manifest.json の1行を指す */
export interface SourceInfo {
  id: string
  name: string
  /** 何年のデータか（ファイルの年。届け出た年でまとめてあるので、前の年の暮れの日付も入る） */
  years: number[]
  url: string
  license: string
  /** 取り込んだ日（YYYY-MM-DD） */
  fetchedAt: string
  /** 年ごとのページ（年で別のデータとして公開されているとき）。ライセンスの書き方も年で違うことがある */
  datasets?: { year: number; url: string; license: string }[]
}

/** 出典の一覧（public/data/manifest.json） */
export interface Manifest {
  sources: SourceInfo[]
}

/** ① 出来事：1件の犯罪 */
export interface Incident {
  kind: CrimeKind
  targetsPerson: boolean
  /** YYYY-MM-DD。分からなければ null */
  date: string | null
  /** 何時台（0〜23）。分からなければ null */
  hour: number | null
  /** 曜日（0 が日曜）。日付がなければ null */
  weekday: number | null
  area: Area
  /** 場所の種類（'道路上'・'その他'・'駐車（輪）場' など、元のデータの言葉のまま） */
  placeType: string
  granularity: Granularity
  source: string
}

/**
 * 時間帯。何時台から何時台までか（end は含む）。夜は日をまたぐ。
 * 夕方は短い（3時間）が、帰り道の時間なので分けて見る。比べるときは「1時間あたり」にそろえる
 */
export const TIME_BANDS = [
  { id: 'morning', label: '朝（5〜9時台）', start: 5, end: 9 },
  { id: 'day', label: '昼（10〜15時台）', start: 10, end: 15 },
  { id: 'evening', label: '夕（16〜18時台）', start: 16, end: 18 },
  { id: 'night', label: '夜（19〜翌4時台）', start: 19, end: 4 },
] as const
export type TimeBand = (typeof TIME_BANDS)[number]['id']

/** 何時台から、時間帯を決める */
export function timeBandOf(hour: number): TimeBand {
  // 夜（19時台以上）の判定に 24 以上が入らないよう、先に範囲を確かめる
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) throw new Error(`何時台が 0〜23 でない：${hour}`)
  // find は、条件に合う最初の1つ。日をまたぐ帯（start > end）は「start 以上か end 以下」。Ruby の find
  const band = TIME_BANDS.find((b) => (b.start <= b.end ? hour >= b.start && hour <= b.end : hour >= b.start || hour <= b.end))
  if (band === undefined) throw new Error(`何時台が 0〜23 でない：${hour}`)
  return band.id
}

/** 時間帯の長さ（時間）。夜は 19〜23時台と 0〜4時台で 10時間 */
export function bandHours(band: TimeBand): number {
  const b = TIME_BANDS.find((x) => x.id === band)
  if (b === undefined) throw new Error(`知らない時間帯：${band}`)
  return b.start <= b.end ? b.end - b.start + 1 : 24 - b.start + b.end + 1
}

/** ② 集計：エリア × 時間帯 × 手口 */
export interface StatsCell {
  area: Area
  band: TimeBand
  kind: CrimeKind
  /** 件数（何年分かの合計） */
  count: number
  /** 何年分か */
  years: number
  /** 1年あたりの件数を、件数の少ないエリアほど県の平均に寄せて見積もった値（経験ベイズ。empiricalBayes.ts） */
  smoothedPerYear: number
  /** 均した値の、県のエリアの平均との比。1 なら平均と同じ。人口・人通りで割っていないので、人の多い区ほど大きく出る */
  ratioToAverage: number
  granularity: Granularity
  source: string
}

/** ② 集計のファイル（public/data/crime-stats.json） */
export interface CrimeStatsFile {
  /** 何時台が分からず、時間帯に入れられなかった件数（手口ごと） */
  unknownHour: Partial<Record<CrimeKind, number>>
  /** 市区町村が分からず、区に入れられなかった件数（手口ごと） */
  unknownArea: Partial<Record<CrimeKind, number>>
  cells: StatsCell[]
}

/** ③ 場所：位置のある点。形だけ決める（中身は #17 で OpenStreetMap から入れる） */
export interface Place {
  kind: 'koban' | 'store24h' | 'station'
  lat: number
  lon: number
  name?: string
  granularity: Granularity
  source: string
}
