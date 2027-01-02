/**
 * 利用者が「危ないと思った場所」の投稿と共有の形（#200・#154・ADR-012）。
 *
 * 今はモックだけで、どこにも送らない。将来サーバを立てたとき、ここで決めた形が、そのままサーバの受け取る形になる。
 * そのため、正確な位置と時刻は、この形に入れない。
 *
 * | 元の値 | 送る形 | 理由 |
 * |----|----|----|
 * | 位置（緯度経度） | 約100m の区画の中心（cellOf） | 正確な位置から、居場所と毎日の道が分かるため |
 * | 時刻 | 日付と時間帯（朝・昼・夕・夜） | 何時何分まで分かると、その人を特定しやすいため |
 * | 何があったか | 種類から選ぶ（HAZARD_KINDS） | 自由に書けると、人や店の名前が書き込まれるため |
 *
 * 画面は ReportApi（投稿する・周りの投稿を取る）だけを知る。中身（モック・将来の HTTP 版）は src/ui/report/ で差し替える。
 * API の形は docs/api/hazard-reports.openapi.json に書く。ずれは tests/unit/hazardReportSchema.test.ts が確かめる。
 */
import type { LatLon } from './geo.ts'
import { TIME_BANDS, timeBandOf, type TimeBand } from './placeInfo.ts'

/** 何があったか。選ぶだけにする（自由に書く欄は作らない。PM 2027-01-02） */
export const HAZARD_KINDS = ['dark', 'deserted', 'followed', 'approached', 'other'] as const
// (typeof HAZARD_KINDS)[number] は、配列の中身の文字列のどれか、という型（placeInfo.ts の CrimeKind と同じ書き方）
export type HazardKind = (typeof HAZARD_KINDS)[number]

export const HAZARD_KIND_LABELS: Record<HazardKind, string> = {
  dark: '暗い',
  deserted: '人通りがない',
  followed: 'つけられた',
  approached: '声をかけられた',
  other: 'その他',
}

/**
 * 区画の大きさ（度）。0.001度は、南北に約111m、福岡（北緯33.6度）の東西に約93m。
 * 区画の中心に丸めるので、本当の位置とのずれは、最大で約70m（対角の半分）になる
 */
export const CELL_DEG = 0.001

/** 区画。中心の緯度経度を、小数 3桁（CELL_DEG の細かさ）で持つ */
export interface ReportCell {
  lat: number
  lon: number
}

/** 区画の中心に丸める。Math.floor で区画の南西の角を求め、半分足して中心にする */
export function cellOf(at: LatLon): ReportCell {
  const center = (deg: number) => {
    const corner = Math.floor(deg / CELL_DEG) * CELL_DEG
    // 小数の誤差（0.1 + 0.2 = 0.30000000000000004 のようなもの）を、toFixed で小数 4桁に切る
    return Number((corner + CELL_DEG / 2).toFixed(4))
  }
  return { lat: center(at.latitude), lon: center(at.longitude) }
}

/** 区画の中心を、地図に描く位置にする */
export function cellCenter(cell: ReportCell): LatLon {
  return { latitude: cell.lat, longitude: cell.lon }
}

/** 投稿する（POST /reports の本文） */
export interface PostReportRequest {
  kind: HazardKind
  cell: ReportCell
  /** 端末の時刻での日付（YYYY-MM-DD） */
  date: string
  band: TimeBand
}

/** 投稿の結果（POST /reports の応答） */
export interface PostReportResponse {
  id: string
  status: 'accepted'
}

/** 周りの投稿を取る条件（GET /reports の問い合わせ）。中心も区画に丸めてから送る */
export interface NearbyReportsQuery {
  cell: ReportCell
  radiusM: number
}

/** 共有された投稿の1つ */
export interface SharedReport {
  id: string
  kind: HazardKind
  cell: ReportCell
  date: string
  band: TimeBand
  /** 見本（モックの固定の応答）なら true。画面に「見本」と出し、本当の情報と取り違えないようにする */
  sample: boolean
}

/** 周りの投稿（GET /reports の応答） */
export interface NearbyReportsResponse {
  reports: SharedReport[]
}

/**
 * 投稿と共有の接続先。画面はこの形だけを知る（中身はモック・将来の HTTP 版）。
 * Ruby でいえば、ActiveJob の queue_adapter のように、同じ呼び方のまま中身を差し替える
 */
export interface ReportApi {
  post(request: PostReportRequest): Promise<PostReportResponse>
  nearby(query: NearbyReportsQuery): Promise<NearbyReportsResponse>
}

/**
 * 端末で押したときの値（正確な位置と時刻）から、送る形を作る。丸めるのは、必ずここ（端末の中）で行う。
 *
 * @param offsetMin 端末の時刻の、UTC からのずれ（分）。日本なら 540。テストで時刻帯に左右されないよう、呼ぶ側が渡す
 */
export function toPostRequest(kind: HazardKind, at: LatLon, atMs: number, offsetMin: number): PostReportRequest {
  // UTC の時刻にずれを足し、getUTC〜 で読むと、その時刻帯での日付と何時台になる
  const local = new Date(atMs + offsetMin * 60_000)
  const date = local.toISOString().slice(0, 10)
  return { kind, cell: cellOf(at), date, band: timeBandOf(local.getUTCHours()) }
}

const BANDS: readonly string[] = TIME_BANDS.map((b) => b.id)

/** unknown が、文字列をキーに持つ入れ物か（型の絞り込み。as を使わずに中を読むため） */
function isRecord(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x)
}

function parseCell(x: unknown, where: string): ReportCell {
  if (!isRecord(x) || typeof x.lat !== 'number' || typeof x.lon !== 'number') throw new Error(`${where}：区画の形が違う`)
  return { lat: x.lat, lon: x.lon }
}

/**
 * サーバ（今はモック）の応答を確かめて、型のついた値にする。形が違えば投げる。
 * fetch の応答は unknown なので、ここを通してから画面に渡す（Rails の strong parameters に近い役目）
 */
export function parsePostResponse(x: unknown): PostReportResponse {
  if (!isRecord(x) || typeof x.id !== 'string' || x.status !== 'accepted') throw new Error('投稿の応答の形が違う')
  return { id: x.id, status: 'accepted' }
}

export function parseNearbyResponse(x: unknown): NearbyReportsResponse {
  if (!isRecord(x) || !Array.isArray(x.reports)) throw new Error('周りの投稿の応答の形が違う')
  const reports = x.reports.map((r: unknown, i: number): SharedReport => {
    const where = `reports[${i}]`
    if (!isRecord(r)) throw new Error(`${where}：形が違う`)
    const { id, kind, date, band, sample } = r
    if (typeof id !== 'string') throw new Error(`${where}：id がない`)
    // includes は、配列の中にあるか（Ruby の include?）。知らない種類は、画面で出せないので受け取らない
    if (typeof kind !== 'string' || !(HAZARD_KINDS as readonly string[]).includes(kind)) throw new Error(`${where}：知らない種類 ${String(kind)}`)
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`${where}：日付の形が違う`)
    if (typeof band !== 'string' || !BANDS.includes(band)) throw new Error(`${where}：知らない時間帯 ${String(band)}`)
    if (typeof sample !== 'boolean') throw new Error(`${where}：sample がない`)
    return { id, kind: kind as HazardKind, cell: parseCell(r.cell, where), date, band: band as TimeBand, sample }
  })
  return { reports }
}
