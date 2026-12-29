/**
 * プランニング（/planning）と振り返り（/retro）で使う、スプリントの数字のまとめ方（#142、docs/pm/scrum.md）。
 * gh を呼ぶ部分は sprint-status.ts。ここは入力から数字と文字列を作るだけで、tests/unit/sprint.test.ts で確かめる。
 *
 * 容量を決めるのに見る数字
 * - 終わった Issue の数と、見積もり(h)・人なら(h) の合計（AI の作業の量。ベロシティ）
 * - PM の実績(h) の合計（PM の時間を、どれだけ使ったか）
 * - PM の実績の、Issue どうしの重なりを除いた合計と、そのうち 30分で切った間（#144。会話の記録から sprint-status.ts が求める）
 * - PM が使えた時間の合計（デイリーで聞いた「使える時間」）
 */
import { addDays, type BoardItem, type Comment, DAILY_HEADING, type Iteration, sumHours } from './daily.ts'
import { type PmTimeUnion, toHours } from './workTime.ts'

/** 1つのスプリントの数字 */
export interface SprintNumbers {
  title: string
  /** 終わった Issue（Status が Done） */
  done: BoardItem[]
  /** 終わらなかった Issue（Done 以外。次のスプリントへ持ち越すか決める） */
  notDone: BoardItem[]
  /** 終わった Issue の合計。値のある Issue が 1つもなければ null（「—」と出す。0h と区別する） */
  estimateH: number | null
  humanH: number | null
  aiH: number | null
  actualH: number | null
  /**
   * 重なりを除いた PM の実績と、そのうち 30分で切った間（席を離れた時間も入りうる分）。会話の記録がなければ null。
   * Issue ごとの実績(h) の和は、2つの Issue を同じ時間に進めると、同じ時間を2回数える（#144）
   */
  pmUnionH: number | null
  pmCappedH: number | null
  /** デイリーで聞いた、PM が使えた時間の合計と、デイリーをした日数 */
  availableH: number
  dailyDays: number
}

/** 「4h 以上」のように上限がない答えは、その数（4h）として数える */
const AVAILABLE_PATTERN = /^- 使える時間：(\d+(?:\.\d+)?)h/m

/** デイリーの記録の見出しの日付（「## デイリー 2026-12-27」の 2026-12-27）。なければ null */
function dailyDate(body: string): string | null {
  return body.match(/^## デイリー (\d{4}-\d{2}-\d{2})/)?.[1] ?? null
}

/**
 * デイリーの記録（見出し「## デイリー」のコメント）から、そのスプリントの間に PM が使えた時間を足す。
 * どのスプリントかは、見出しの日付で決める。スプリントの Issue を閉じたあとの記録は、次のスプリントの Issue に
 * 書くことがあるため（Sprint 1 の最終日 12/27 の記録は、#122 に書いた）。
 * 記録の形は .claude/skills/daily/SKILL.md の「4. 残す」（「- 使える時間：3h ／ 外出：…」）
 */
export function availableHours(comments: Comment[], iteration: Iteration): { hours: number; days: number } {
  const end = addDays(iteration.startDate, iteration.duration)
  const dailies = comments.filter((c) => {
    const date = c.body.startsWith(DAILY_HEADING) ? dailyDate(c.body) : null
    // 'YYYY-MM-DD' は文字列の順と日付の順が同じ
    return date !== null && iteration.startDate <= date && date < end
  })
  // match は見つからなければ null。Ruby の String#match と同じ
  const hours = dailies.map((c) => Number(c.body.match(AVAILABLE_PATTERN)?.[1] ?? 0))
  return { hours: Math.round(hours.reduce((sum, h) => sum + h, 0) * 100) / 100, days: dailies.length }
}

/**
 * スプリントの数字をまとめる。スプリントの Issue（type: sprint）とイベントの Issue は、作業ではないので数えない。
 * 時間はどれも「終わった Issue」の合計（終わらなかった Issue の見積もりは、次のスプリントの容量で数える）
 */
export function sprintNumbers(
  iteration: Iteration,
  items: BoardItem[],
  comments: Comment[],
  excluded: number[] = [],
  pmUnion: PmTimeUnion | null = null,
): SprintNumbers {
  const mine = items.filter((item) => item.iteration === iteration.title && !excluded.includes(item.number))
  const done = mine.filter((item) => item.status === 'Done')
  const { hours, days } = availableHours(comments, iteration)
  // 値のある Issue が 1つもなければ null。Ruby の items.any? { _1[key] } ? sum : nil
  const total = (key: 'estimateH' | 'humanH' | 'aiH' | 'actualH') => (done.some((item) => (item[key] ?? null) !== null) ? sumHours(done, key) : null)
  return {
    title: iteration.title,
    done,
    notDone: mine.filter((item) => item.status !== 'Done'),
    estimateH: total('estimateH'),
    humanH: total('humanH'),
    aiH: total('aiH'),
    actualH: total('actualH'),
    // 会話の記録がなければ null（「—」と出す）
    pmUnionH: pmUnion ? toHours(pmUnion.totalMs) : null,
    pmCappedH: pmUnion ? toHours(pmUnion.cappedMs) : null,
    availableH: hours,
    dailyDays: days,
  }
}

/**
 * target より前のスプリント（開始日の順、直近 n個）。プランニングで「前のスプリントの実績」を見るのに使う。
 * 終わったかどうかでは選ばない。スプリントの最終日にプランニングをすると、前のスプリントがまだ終わっていないため
 */
export function previousIterations(iterations: Iteration[], target: Iteration, n: number): Iteration[] {
  return iterations
    .filter((it) => it.startDate < target.startDate)
    .toSorted((a, b) => a.startDate.localeCompare(b.startDate))
    .slice(-n)
}

/** 割り算。どちらかが分からない・分母が 0 なら null（「—」と出す） */
function ratio(a: number | null, b: number | null): number | null {
  return a !== null && b !== null && b > 0 ? Math.round((a / b) * 100) / 100 : null
}

/** 数字を表の1行にする。null は「—」 */
const cell = (v: number | null, unit = '') => (v === null ? '—' : `${v}${unit}`)

/** スプリントの数字を並べた表（Markdown）。容量を決めるときに、前のスプリントと比べる */
export function velocityTable(sprints: SprintNumbers[]): string {
  const rows = sprints.map((s) =>
    [
      s.title,
      `${s.done.length}`,
      `${s.notDone.length}`,
      cell(s.estimateH, 'h'),
      cell(s.humanH, 'h'),
      cell(s.actualH, 'h'),
      s.pmUnionH === null ? '—' : `${s.pmUnionH}h（${s.pmCappedH}h）`,
      s.dailyDays > 0 ? `${s.availableH}h（${s.dailyDays}日）` : '—',
      // 重なりを除いた値があれば、そちらで割る（Issue ごとの和は、同じ時間を2回数えうるため）
      cell(ratio(s.pmUnionH ?? s.actualH, s.dailyDays > 0 ? s.availableH : null)),
      cell(ratio(s.humanH, s.estimateH)),
    ].join(' | '),
  )
  return [
    '| スプリント | 終わった | 終わらなかった | 見積もり | 人なら | PM の実績 | 重なりなし（うち 30分で切った間） | PM が使えた時間 | 実績 ÷ 使えた時間 | 人なら ÷ 見積もり |',
    '|---|---|---|---|---|---|---|---|---|---|',
    ...rows.map((r) => `| ${r} |`),
  ].join('\n')
}

/**
 * 見積もりと人なら(h) の差が大きい Issue（差の大きい順に n件）。振り返りの「予実」で、理由を書く対象にする。
 * 差は倍率（人なら ÷ 見積もり）で見る。1h の Issue の 2h ずれと、10h の Issue の 2h ずれは重さが違うため
 */
export function biggestGaps(done: BoardItem[], n = 3): { item: BoardItem; ratio: number }[] {
  return done
    .flatMap((item) => (item.estimateH && item.humanH ? [{ item, ratio: item.humanH / item.estimateH }] : []))
    // 倍率の対数の大きさで並べる（0.5倍と 2倍を、同じだけずれたとみなす）。Ruby の sort_by { -_1.abs }
    .toSorted((a, b) => Math.abs(Math.log(b.ratio)) - Math.abs(Math.log(a.ratio)))
    .slice(0, n)
    .map((g) => ({ ...g, ratio: Math.round(g.ratio * 100) / 100 }))
}
