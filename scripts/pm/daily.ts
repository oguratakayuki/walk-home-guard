/**
 * デイリー（/daily、docs/pm/scrum.md）で使う、状態のまとめ方。gh・git を呼ぶ部分は daily-status.ts。
 *
 * ここには、入力（ボードの項目・コメントなど）から、文字列や数値を作る関数だけを置く。
 * 外の世界に触れないので、テスト（tests/unit/daily.test.ts）で答えを確かめられる。
 */

/** ボードのスプリント（Iteration）。startDate は 'YYYY-MM-DD'、duration は日数 */
export interface Iteration {
  id: string
  title: string
  startDate: string
  duration: number
}

/** ボードの項目のうち、デイリーで見るもの */
export interface BoardItem {
  number: number
  title: string
  /** Issue が開いているか */
  open: boolean
  status: string | null
  /** 見積もり(h)（人なら） */
  estimateH: number | null
  /** 実績(h)（PM の時間） */
  actualH: number | null
  /** 人なら(h)（AI の作業時間 × 24。見積もりと比べる値、#85）。プランニング・振り返りで使う */
  humanH?: number | null
  /** AI の作業時間(h) */
  aiH?: number | null
  /** 入っているスプリントの title。入っていなければ null */
  iteration: string | null
}

export interface Comment {
  body: string
  createdAt: string
}

/** デイリーの記録のコメントの見出し。/daily は、この見出しでコメントを書き、前回の記録を見つける */
export const DAILY_HEADING = '## デイリー'

/** 日付（'YYYY-MM-DD'）に日数を足す。時差でずれないよう、UTC の 0時として計算する */
export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}

/** today を含むスプリント。なければ null。日付は文字列のまま比べる（'YYYY-MM-DD' は辞書順と日付順が同じ） */
export function currentIteration(iterations: Iteration[], today: string): Iteration | null {
  return iterations.find((it) => it.startDate <= today && today < addDays(it.startDate, it.duration)) ?? null
}

/** スプリントの残りの日数（今日を含む） */
export function daysLeft(iteration: Iteration, today: string): number {
  const end = addDays(iteration.startDate, iteration.duration)
  return Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
}

/** 前回のデイリーの記録の時刻。まだなければ null */
export function lastDailyAt(comments: Comment[]): string | null {
  const dailies = comments.filter((c) => c.body.startsWith(DAILY_HEADING))
  // 時刻（ISO 8601）は文字列の順と時刻の順が同じなので、最後の1つを取る。Ruby の max_by(&:created_at)
  return dailies.map((c) => c.createdAt).toSorted().at(-1) ?? null
}

/** スプリントの項目を、Status ごとに数える（Done・In Review・In Progress・Ready ほか） */
export function countByStatus(items: BoardItem[]): Record<string, number> {
  const counts: Record<string, number> = {}
  for (const item of items) {
    const key = item.status ?? '（なし）'
    counts[key] = (counts[key] ?? 0) + 1
  }
  return counts
}

/** 見積もり・実績などの合計（null は 0 として足す）。小数の誤差（20.959999…）が出ないよう、小数 2桁に丸める */
export function sumHours(items: BoardItem[], key: 'estimateH' | 'actualH' | 'humanH' | 'aiH'): number {
  return Math.round(items.reduce((sum, item) => sum + (item[key] ?? 0), 0) * 100) / 100
}
