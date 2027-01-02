/**
 * 接続先の名前から、接続先を作る（#200・ADR-012）。名前は reportApi.ts が環境変数 VITE_REPORT_API から読む。
 *
 * - mock（既定。指定なし・空も）：どこにも送らない（mockReportApi.ts）
 * - http：サーバを立てたときに作る。今は選ぶと止まる（知らないうちに外へ送らないため）
 *
 * 環境変数を読む所（reportApi.ts）と分けるのは、Node のテストでこちらだけを確かめるため
 * （import.meta.env は Vite がビルドのときに埋める値で、Node には無い）。
 */
import type { ReportApi } from '../../core/hazardReport.ts'
import { createMockReportApi } from './mockReportApi.ts'

/** 外に送らないモックを選ぶ名前か */
export function isMockKind(kind: string | undefined): boolean {
  return kind === undefined || kind === '' || kind === 'mock'
}

export function createReportApi(kind: string | undefined): ReportApi {
  if (isMockKind(kind)) return createMockReportApi()
  if (kind === 'http') throw new Error('HTTP 版の接続先はまだありません（ADR-012。サーバを立てるときに作る）')
  throw new Error(`知らない接続先：${kind}（mock か http）`)
}
