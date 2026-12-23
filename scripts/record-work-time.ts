/**
 * Issue の AI の作業時間・PM の対応時間・リードタイムを、Claude Code の会話の記録から求め、
 * Project（ボード）の「AI の作業時間(h)」「実績(h)」「リードタイム(h)」と、AI の作業時間から直した「人なら(h)」に入れる
 * （#75・#85）。計算は workTime.ts。
 *
 * 使い方（マージのあとに Claude Code が呼ぶ。手順は docs/pm/estimation.md）
 *   node scripts/record-work-time.ts <Issue 番号>                 求めて、ボードに入れる
 *   node scripts/record-work-time.ts <Issue 番号> --dry-run       求めるだけ（ボードは変えない）
 *   node scripts/record-work-time.ts <Issue 番号> --from <ISO 時刻> 着手の時刻を指定する（着手のコメントがない Issue）
 *
 * - 着手：Issue の最初の「着手」で始まるコメントの時刻
 * - マージ：Issue が閉じた時刻（PR の Closes #n で、マージと同時に閉じる）
 * - 会話の記録：~/.claude/projects/<このリポジトリの場所を - でつないだ名前>/*.jsonl
 *
 * 会話の中身は読み取るだけで、時刻と発言の種類のほかは使わない。出すのは時間の数値だけ。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { HUMAN_PER_AI, parseTranscriptLine, summarizeWorkTime, type TranscriptEvent, toHours, toHumanHours } from './workTime.ts'

const OWNER = 'oguratakayuki'
const PROJECT_NUMBER = '2'
/** ボードの項目の名前。ID は名前から引く（項目を作り直しても、このファイルを直さずに済むように） */
const FIELDS = { ai: 'AI の作業時間(h)', pm: '実績(h)', lead: 'リードタイム(h)', human: '人なら(h)' }

/** gh を実行して、出力を文字列で返す（Ruby の `gh ...` のバッククォートにあたる） */
function gh(...args: string[]): string {
  return execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function ghJson<T>(...args: string[]): T {
  return JSON.parse(gh(...args)) as T
}

/** このリポジトリの会話の記録があるディレクトリ。Claude Code は、場所の / や . を - に置き換えた名前で保存する */
function transcriptDir(): string {
  const cwd = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
  return join(homedir(), '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
}

function readEvents(dir: string): TranscriptEvent[] {
  if (!existsSync(dir)) throw new Error(`会話の記録が見つからない：${dir}`)
  return readdirSync(dir)
    .filter((name) => name.endsWith('.jsonl'))
    .flatMap((name) => readFileSync(join(dir, name), 'utf8').split('\n'))
    // flatMap で、null（数えない行）を除きながら並べる。Ruby の filter_map
    .flatMap((line) => {
      const e = parseTranscriptLine(line)
      return e ? [e] : []
    })
}

interface IssueTimes {
  closedAt: string | null
  comments: { body: string; createdAt: string }[]
}

function startOf(issue: IssueTimes, fromArg: string | undefined): number {
  if (fromArg) return Date.parse(fromArg)
  const marker = issue.comments.find((c) => c.body.startsWith('着手'))
  if (!marker) throw new Error('「着手」のコメントがない。--from <ISO 時刻> で着手の時刻を指定する')
  return Date.parse(marker.createdAt)
}

/** ボードの、この Issue の行の ID と、項目の名前 → ID */
function boardIds(issueNumber: number) {
  const project = ghJson<{ id: string }>('project', 'view', PROJECT_NUMBER, '--owner', OWNER, '--format', 'json')
  const fields = ghJson<{ fields: { id: string; name: string }[] }>('project', 'field-list', PROJECT_NUMBER, '--owner', OWNER, '--format', 'json')
  const items = ghJson<{ items: { id: string; content: { number?: number } }[] }>(
    'project', 'item-list', PROJECT_NUMBER, '--owner', OWNER, '--format', 'json', '--limit', '500',
  )
  const item = items.items.find((i) => i.content.number === issueNumber)
  if (!item) throw new Error(`#${issueNumber} がボードにない`)
  const fieldId = (name: string) => {
    const field = fields.fields.find((f) => f.name === name)
    if (!field) throw new Error(`ボードに項目「${name}」がない`)
    return field.id
  }
  return { projectId: project.id, itemId: item.id, fieldId }
}

function main(argv: string[]): void {
  const issueNumber = Number(argv[0])
  if (!Number.isInteger(issueNumber)) throw new Error('使い方：node scripts/record-work-time.ts <Issue 番号> [--dry-run] [--from <ISO 時刻>]')
  const dryRun = argv.includes('--dry-run')
  const fromIndex = argv.indexOf('--from')
  const fromArg = fromIndex >= 0 ? argv[fromIndex + 1] : undefined

  const issue = ghJson<IssueTimes>('issue', 'view', String(issueNumber), '--json', 'closedAt,comments')
  if (!issue.closedAt) throw new Error(`#${issueNumber} はまだ閉じていない（マージのあとに呼ぶ）`)
  const from = startOf(issue, fromArg)
  const to = Date.parse(issue.closedAt)
  const time = summarizeWorkTime(readEvents(transcriptDir()), from, to)
  const values = { ai: toHours(time.aiMs), pm: toHours(time.pmMs), lead: toHours(time.leadMs), human: toHumanHours(time.aiMs) }

  console.log(`#${issueNumber}：${new Date(from).toISOString()} → ${issue.closedAt}`)
  console.log(`  ${FIELDS.ai} ${values.ai}／${FIELDS.pm} ${values.pm}／${FIELDS.lead} ${values.lead}`)
  console.log(`  ${FIELDS.human} ${values.human}（AI の作業時間 × ${HUMAN_PER_AI}）`)
  console.log(`  30分を超えて、30分で切った間：${time.cappedGaps} 回（会話の外で長く使ったなら、実績(h) に手で足す）`)
  if (dryRun) return

  const { projectId, itemId, fieldId } = boardIds(issueNumber)
  // Object.entries は [キー, 値] の組の配列。Ruby の hash.each
  for (const [key, name] of Object.entries(FIELDS) as [keyof typeof FIELDS, string][]) {
    gh('project', 'item-edit', '--project-id', projectId, '--id', itemId, '--field-id', fieldId(name), '--number', String(values[key]))
  }
  console.log('  ボードに入れました')
}

try {
  main(process.argv.slice(2))
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
}
