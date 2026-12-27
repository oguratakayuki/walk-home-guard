/**
 * プランニング（/planning）と振り返り（/retro）の材料を集めて、Markdown で出す（#142、docs/pm/scrum.md）。
 *
 * 使い方（スキルが呼ぶ）
 *   node scripts/pm/sprint-status.ts                 今日を含むスプリントを対象にする
 *   node scripts/pm/sprint-status.ts "Sprint 2"      対象のスプリントを名前で選ぶ
 *
 * 出すもの
 * - 対象より前のスプリント（直近 3つ）と対象のスプリントの数字の表（終わった数・見積もり・人なら・PM の実績・PM が使えた時間）
 * - 対象と、その前のスプリントの、見積もりと人なら(h) の差が大きい Issue
 * - 対象のスプリントの Issue と、終わらなかった Issue
 * - 次のスプリント以降に入っている、開いている Issue（プランニングの候補）
 *
 * 読むだけで、ボードや Issue は変えない。計算は sprint.ts（テストあり）。
 */
import { issuesWithLabel, localToday, readBoard, sprintIssue } from './board.ts'
import { type BoardItem, currentIteration, type Iteration } from './daily.ts'
import { biggestGaps, previousIterations, type SprintNumbers, sprintNumbers, velocityTable } from './sprint.ts'

/** 表に出す、終わったスプリントの数（古いものは容量の目安にしないため） */
const HISTORY = 3

const line = (item: BoardItem): string =>
  `- #${item.number} [${item.status ?? '（なし）'}] ${item.title}（見積もり ${item.estimateH ?? '—'}h・人なら ${item.humanH ?? '—'}h・PM ${item.actualH ?? '—'}h）`

function gapLines(s: SprintNumbers): string[] {
  const gaps = biggestGaps(s.done)
  if (gaps.length === 0) return [`- ${s.title}：（見積もりと人なら(h) の両方がある Issue がない）`]
  return gaps.map((g) => `- ${s.title} #${g.item.number} ${g.item.title}：見積もり ${g.item.estimateH}h → 人なら ${g.item.humanH}h（${g.ratio}倍）`)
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
  const numbersOf = (it: Iteration) => sprintNumbers(it, items, comments, excluded)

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
    '- 見積もり：着手の前の見積もり（人なら）。人なら：AI の作業時間 × 24（#85）。PM の実績：PM が使った時間',
    '- PM が使えた時間：デイリーで聞いた「使える時間」の合計。デイリーをしなかった日は入らない',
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
