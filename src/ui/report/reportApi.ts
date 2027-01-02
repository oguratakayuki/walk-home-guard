/**
 * 投稿と共有の接続先を、1か所で決める（#200・ADR-012）。画面は、ここの reportApi だけを使う。
 *
 * 環境変数 VITE_REPORT_API（ビルドのときに決まる。.env や `VITE_REPORT_API=mock npm run build`）で選ぶ。
 * 選べる名前は createReportApi.ts。Rails でいえば、config.active_job.queue_adapter を環境ごとに決めるのと同じ役目。
 */
import type { ReportApi } from '../../core/hazardReport.ts'
import { createReportApi, isMockKind } from './createReportApi.ts'

// import.meta.env は、Vite がビルドのときに埋める値（.env の VITE_ で始まるもの）
const kind: string | undefined = import.meta.env.VITE_REPORT_API

/** アプリで使う接続先。見守りとルートの画面で同じものを使う（モックの「自分の投稿」を共有するため） */
export const reportApi: ReportApi = createReportApi(kind)

/** 今の接続先が、外に送らないモックか（画面に「見本の API なので、端末の外には送っていません」と出すため） */
export const reportApiIsMock = isMockKind(kind)
