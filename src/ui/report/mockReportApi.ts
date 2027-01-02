/**
 * 投稿と共有のモック（#200）。どこにも送らない。
 *
 * - 投稿：いつも成功を返し、アプリを開いている間だけ覚える（閉じたら消える）。一覧に自分の投稿が出るのを確かめるため
 * - 周りの投稿：固定の見本を返す。見本の場所は、問い合わせた区画から決まった距離だけずらして作る
 *   （本当の場所の緯度経度を、コードに書かないため。どこで開いても、周りに見本が出る）
 *
 * 応答は、HTTP 版と同じく parse〜 を通す（形のずれに、モックの間から気づけるように）。
 */
import { distanceM } from '../../core/geo.ts'
import {
  cellCenter,
  cellOf,
  type HazardKind,
  type NearbyReportsQuery,
  parseNearbyResponse,
  parsePostResponse,
  type PostReportRequest,
  type ReportApi,
  type SharedReport,
} from '../../core/hazardReport.ts'
import type { TimeBand } from '../../core/placeInfo.ts'

/** 見本：中心から北へ north m・東へ east m の所 */
const SAMPLES: { north: number; east: number; kind: HazardKind; band: TimeBand; date: string }[] = [
  { north: 250, east: -150, kind: 'dark', band: 'night', date: '2026-12-20' },
  { north: -200, east: 300, kind: 'deserted', band: 'night', date: '2026-12-24' },
  { north: 450, east: 400, kind: 'followed', band: 'evening', date: '2026-12-27' },
  { north: -400, east: -350, kind: 'approached', band: 'night', date: '2026-12-30' },
]

/** 1度あたりの m（南北）。東西は緯度で縮む（cos をかける） */
const M_PER_DEG = 111_320

export function createMockReportApi(): ReportApi {
  // 自分の投稿（アプリを開いている間だけ）
  const mine: SharedReport[] = []
  return {
    async post(request: PostReportRequest) {
      const id = `mock-${mine.length + 1}`
      mine.push({ id, ...request, sample: false })
      return parsePostResponse({ id, status: 'accepted' })
    },
    async nearby(query: NearbyReportsQuery) {
      const center = cellCenter(query.cell)
      const samples = SAMPLES.map((s, i) => ({
        id: `sample-${i + 1}`,
        kind: s.kind,
        cell: cellOf({
          latitude: center.latitude + s.north / M_PER_DEG,
          longitude: center.longitude + s.east / (M_PER_DEG * Math.cos((center.latitude * Math.PI) / 180)),
        }),
        date: s.date,
        band: s.band,
        sample: true,
      }))
      // filter は、条件に合うものだけを残す（Ruby の select）
      const near = [...samples, ...mine].filter((r) => distanceM(center, cellCenter(r.cell)) <= query.radiusM)
      return parseNearbyResponse({ reports: near })
    },
  }
}
