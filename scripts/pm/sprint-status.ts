/**
 * プランニング（/planning）と振り返り（/retro）の材料を集めて、Markdown で出す（#142、docs/pm/scrum.md）。
 *
 * 使い方（スキルが呼ぶ）
 *   node scripts/pm/sprint-status.ts                 今日を含むスプリントを対象にする
 *   node scripts/pm/sprint-status.ts "Sprint 2"      対象のスプリントを名前で選ぶ
 *
 * 出すもの
 * - 対象より前のスプリント（直近 3つ）と対象のスプリントの数字の表（終わった数・見積もり・人なら・PM の実績・PM が使えた時間）
 *   - PM の実績は、Issue ごとの値の和と、会話の記録から Issue どうしの重なりを除いた値の両方を出す（#144）
 * - 対象と、その前のスプリントの、見積もりと人なら(h) の差が大きい Issue
 * - 対象のスプリントの Issue と、終わらなかった Issue
 * - 次のスプリント以降に入っている、開いている Issue（プランニングの候補）
 *
 * 読むだけで、ボードや Issue は変えない。計算は sprint.ts（テストあり）。
 */
import { ghJson, issuesWithLabel, localToday, readBoard, REPO, sprintIssue } from './board.ts'
import { type BoardItem, currentIteration, type Iteration } from './daily.ts'
import { biggestGaps, previousIterations, type SprintNumbers, sprintNumbers, velocityTable } from './sprint.ts'
import { type IssueTimes, readEvents, startedAt } from './transcripts.ts'
import { type PmTimeUnion, pmGaps, sprintPmTime, type TranscriptEvent } from './workTime.ts'

/** 表に出す、終わったスプリントの数（古いものは容量の目安にしないため） */
const HISTORY = 3

const line = (item: BoardItem): string =>
  `- #${item.number} [${item.status ?? '（なし）'}] ${item.title}（見積もり ${item.estimateH ?? '—'}h・人なら ${item.humanH ?? '—'}h・PM ${item.actualH ?? '—'}h）`

function gapLines(s: SprintNumbers): string[] {
  const gaps = biggestGaps(s.done)
  if (gaps.length === 0) return [`- ${s.title}：（見積もりと人なら(h) の両方がある Issue がない）`]
  return gaps.map((g) => `- ${s.title} #${g.item.number} ${g.item.title}：見積もり ${g.item.estimateH}h → 人なら ${g.item.humanH}h（${g.ratio}倍）`)
}

/** 閉じた Issue の、作業の期間を決める値（番号 → 値）。一度にまとめて読む（Issue ごとに gh を呼ぶと遅いため） */
function closedIssueTimes(): Map<number, IssueTimes> {
  const list = ghJson<(IssueTimes & { number: number })[]>(
    'issue', 'list', '--repo', REPO, '--state', 'closed', '--limit', '500', '--json', 'number,closedAt,comments',
  )
  return new Map(list.map((i) => [i.number, i]))
}

/**
 * 終わった Issue の期間（着手〜マージ）の中の、PM の対応時間を、重なりを除いて足す（#144、workTime.ts の sprintPmTime）。
 * 会話の記録がなければ、重なりを除けないので null（表では「—」）
 */
function pmUnionOf(done: BoardItem[], times: Map<number, IssueTimes>, events: TranscriptEvent[]): PmTimeUnion | null {
  if (events.length === 0) return null
  return sprintPmTime(
    done.map((item) => {
      const issue = times.get(item.number)
      const from = issue ? startedAt(issue) : null
      const gaps = issue?.closedAt && from !== null ? pmGaps(events, from, Date.parse(issue.closedAt)) : null
      return { gaps, actualH: item.actualH ?? null }
    }),
  )
}

/** 会話の記録を読む。この Mac にないとき（ほかの場所で動かしたとき）は、重なりなしの列を「—」にする */
function eventsOrEmpty(): TranscriptEvent[] {
  try {
    return readEvents()
  } catch {
    return []
  }
}

function main(): void {
  const today = localToday()
  const { iterations, items } = readBoard()
  const name = process.argv[2]
  const target = name ? iterations.find((it) => it.title === name) : currentIteration(iterations, today)
  if (!target) {
    console.log(name ? `「${name}」というスプリントがボードにない` : '今日を含むスプリントがない（ボードの Iteration を足す）')
    return
  }

  // スプリントの Issue とイベントの Issue は、作業ではないので数えない
  const sprintIssues = issuesWithLabel('type: sprint', 'all')
  const excluded = [...sprintIssues, ...issuesWithLabel('type: event', 'all')].map((i) => i.number)
  // デイリーの記録は、どのスプリントの Issue に書いたかによらず、見出しの日付でスプリントに分ける（sprint.ts）
  const comments = sprintIssues.flatMap((i) => sprintIssue(i.title.split('（')[0], 'all')?.comments ?? [])
  const times = closedIssueTimes()
  const events = eventsOrEmpty()
  const numbersOf = (it: Iteration) => {
    const base = sprintNumbers(it, items, comments, excluded)
    return sprintNumbers(it, items, comments, excluded, pmUnionOf(base.done, times, events))
  }

  const past = previousIterations(iterations, target, HISTORY).map(numbersOf)
  const now = numbersOf(target)

  const later = iterations.filter((it) => it.startDate > target.startDate).map((it) => it.title)
  const candidates = items.filter((item) => item.open && item.iteration !== null && later.includes(item.iteration))
  const unplanned = items.filter((item) => item.open && item.iteration === null && !excluded.includes(item.number))

  const lines = [
    `# スプリントの材料（${today}・対象 ${target.title}：${target.startDate} から ${target.duration}日）`,
    '',
    // ボードの Iteration を設定するときに使う（gh project item-edit --iteration-id）
    `Iteration の id：${iterations.map((it) => `${it.title} ${it.id}`).join('・')}`,
    '',
    '## 数字（終わった Issue の合計。スプリントとイベントの Issue は除く）',
    '',
    velocityTable([...past, now]),
    '',
    '- 見積もり：着手の前の見積もり（人なら）。人なら：AI の作業時間 × 24（#85）。PM の実績：Issue ごとの実績(h) の和',
    '- 重なりなし：同じ時間に進めた Issue の重なりを除いた PM の実績。かっこの中は、そのうち 30分を超えて 30分で切った間（席を離れた時間も入る）',
    '- PM が使えた時間：デイリーで聞いた「使える時間」の合計。デイリーをしなかった日は入らない。**容量はこの値で決める**（#144）',
    '',
    '## 見積もりと人なら(h) の差が大きい Issue',
    '',
    ...[...past.slice(-1), now].flatMap(gapLines),
    '',
    `## ${target.title} の Issue`,
    '',
    ...(now.done.length + now.notDone.length === 0 ? ['（なし）'] : [...now.done, ...now.notDone].map(line)),
    '',
    `## 終わらなかった Issue（${target.title}）`,
    '',
    ...(now.notDone.length === 0 ? ['（なし）'] : now.notDone.map(line)),
    '',
    '## 次のスプリント以降に入っている Issue（候補）',
    '',
    ...(candidates.length === 0 ? ['（なし）'] : candidates.map((item) => `${line(item)}［${item.iteration}］`)),
    '',
    `スプリントに入っていない、開いている Issue：${unplanned.length}件（gh issue list で見る）`,
  ]
  console.log(lines.join('\n'))
}

main()
