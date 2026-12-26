/**
 * デイリー（/daily）の材料を集めて、Markdown で出す（docs/pm/scrum.md の「デイリー」の ① 読む）。
 *
 * 使い方（/daily のスキルが呼ぶ）
 *   node scripts/pm/daily-status.ts
 *
 * 集めるもの
 * - 今のスプリント（ボードの Iteration）と、その項目の Status・見積もり・実績
 * - スプリントの Issue（ラベル type: sprint）と、前回のデイリーの記録の時刻
 * - 前回のデイリーから（なければ直近 24時間）のコミット（すべてのブランチ）
 * - 開いている PR・CI・APK の期限（実機で試すもの）
 * - ラベル「PM の判断待ち」「担当：ローカル LLM」の Issue
 * - ローカル LLM（Ollama）に届くか。OLLAMA_URL は環境変数（家の IP はリポジトリに書かない）
 * - ローカル LLM に渡したタスクの状態（.llm/status/*.json。ask-llm.ts が書く。コミットしない）
 *
 * 読むだけで、ボードや Issue は変えない。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { repoRoot } from '../lib/repoRoot.ts'
import { describeTask, type LlmTaskStatus } from '../llm/llmTask.ts'
import {
  type BoardItem,
  type Comment,
  countByStatus,
  currentIteration,
  daysLeft,
  type Iteration,
  lastDailyAt,
  sumHours,
} from './daily.ts'

const OWNER = 'oguratakayuki'
const REPO = `${OWNER}/walk-home-guard`
const PROJECT_ID = 'PVT_kwHOAD6kAM4BwLET'

function run(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function ghJson<T>(...args: string[]): T {
  return JSON.parse(run('gh', args)) as T
}

/** 端末の時計での今日（'YYYY-MM-DD'）。toISOString は UTC なので使わない */
function localToday(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// ---- ボード ----

interface FieldValue {
  name?: string
  number?: number
  title?: string
  field?: { name: string }
}

interface ProjectData {
  data: {
    node: {
      field: { configuration: { iterations: Iteration[] } }
      items: { nodes: { content: { number?: number; title?: string; state?: string } | null; fieldValues: { nodes: FieldValue[] } }[] }
    }
  }
}

/** gh project item-list の JSON は、日本語の項目名が壊れることがあるので、GraphQL で直接読む */
function readBoard(): { iterations: Iteration[]; items: BoardItem[] } {
  const query = `query {
    node(id: "${PROJECT_ID}") { ... on ProjectV2 {
      field(name: "Iteration") { ... on ProjectV2IterationField { configuration { iterations { id title startDate duration } } } }
      items(first: 100) { nodes {
        content { ... on Issue { number title state } }
        fieldValues(first: 20) { nodes {
          ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } }
          ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { name } } }
          ... on ProjectV2ItemFieldIterationValue { title field { ... on ProjectV2FieldCommon { name } } }
        } }
      } }
    } }
  }`
  const result = ghJson<ProjectData>('api', 'graphql', '-f', `query=${query}`)
  const node = result.data.node
  const items = node.items.nodes.flatMap((n): BoardItem[] => {
    if (n.content?.number === undefined) return [] // 下書き・PR は数えない
    const value = (name: string) => n.fieldValues.nodes.find((v) => v.field?.name === name)
    return [
      {
        number: n.content.number,
        title: n.content.title ?? '',
        open: n.content.state === 'OPEN',
        status: value('Status')?.name ?? null,
        estimateH: value('見積もり(h)')?.number ?? null,
        actualH: value('実績(h)')?.number ?? null,
        iteration: value('Iteration')?.title ?? null,
      },
    ]
  })
  return { iterations: node.field.configuration.iterations, items }
}

// ---- Issue・PR ----

interface IssueSummary {
  number: number
  title: string
  url: string
}

function issuesWithLabel(label: string): IssueSummary[] {
  return ghJson<IssueSummary[]>('issue', 'list', '--repo', REPO, '--state', 'open', '--label', label, '--json', 'number,title,url')
}

function sprintIssue(sprintTitle: string): (IssueSummary & { comments: Comment[] }) | null {
  const found = issuesWithLabel('type: sprint').find((issue) => issue.title.startsWith(`${sprintTitle}（`))
  if (!found) return null
  const { comments } = ghJson<{ comments: Comment[] }>('issue', 'view', String(found.number), '--repo', REPO, '--json', 'comments')
  return { ...found, comments }
}

interface PullRequest {
  number: number
  title: string
  isDraft: boolean
  headRefName: string
  statusCheckRollup: { name?: string; conclusion?: string; status?: string }[]
}

/** PR のブランチの、最新の APK（Android の CI）の成果物と期限 */
function latestApk(branch: string): string {
  const runs = ghJson<{ databaseId: number; conclusion: string; status: string }[]>(
    'run', 'list', '--repo', REPO, '--branch', branch, '--workflow', 'android.yml', '--limit', '1', '--json', 'databaseId,conclusion,status',
  )
  if (runs.length === 0) return 'APK なし'
  const [latest] = runs
  if (latest.status !== 'completed') return 'APK をビルド中'
  if (latest.conclusion !== 'success') return `APK のビルドが失敗（${latest.conclusion}）`
  const { artifacts } = ghJson<{ artifacts: { id: number; expires_at: string }[] }>(
    'api', `repos/${REPO}/actions/runs/${latest.databaseId}/artifacts`,
  )
  if (artifacts.length === 0) return 'APK なし'
  const apk = artifacts[0]
  return `APK https://github.com/${REPO}/actions/runs/${latest.databaseId}/artifacts/${apk.id}（期限 ${apk.expires_at.slice(0, 10)}）`
}

function checksText(pr: PullRequest): string {
  const checks = pr.statusCheckRollup
  if (checks.length === 0) return 'CI なし'
  if (checks.some((c) => c.status && c.status !== 'COMPLETED')) return 'CI 実行中'
  const failed = checks.filter((c) => c.conclusion && !['SUCCESS', 'SKIPPED', 'NEUTRAL'].includes(c.conclusion))
  return failed.length === 0 ? 'CI 通過' : `CI 失敗：${failed.map((c) => c.name).join('、')}`
}

// ---- ローカル LLM ----

async function ollamaStatus(): Promise<string> {
  const base = process.env.OLLAMA_URL
  if (!base) return '環境変数 OLLAMA_URL がない（渡せない）'
  try {
    const response = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(3000) })
    if (!response.ok) return `届いたが、応答が ${response.status}`
    const { models } = (await response.json()) as { models: { name: string }[] }
    return `届く（モデル ${models.length}個：${models.map((m) => m.name).join('、')}）`
  } catch {
    // 家の外では届かない。URL は書かない（家の IP を出さないため）
    return '届かない（家の外か、PC が止まっている）'
  }
}

/** 渡したタスクの状態を、1行ずつ。採用・不採用にしたものは出さない（終わったもの） */
function llmTasks(): string[] {
  const dir = join(repoRoot(), '.llm', 'status')
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((name) => name.endsWith('.json'))
    .map((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as LlmTaskStatus)
    .filter((status) => status.state !== 'accepted' && status.state !== 'rejected')
    .map((status) => `- ${describeTask(status, Date.now())}`)
}

// ---- まとめ ----

async function main(): Promise<void> {
  const today = localToday()
  const lines: string[] = [`# デイリーの材料（${today}）`, '']

  const { iterations, items } = readBoard()
  const sprint = currentIteration(iterations, today)
  let since: string | null = null
  if (sprint) {
    const backlog = items.filter((item) => item.iteration === sprint.title)
    const counts = countByStatus(backlog)
    lines.push(
      `## ${sprint.title}（${sprint.startDate} から ${sprint.duration}日、残り ${daysLeft(sprint, today)}日）`,
      '',
      `Status：${Object.entries(counts).map(([status, n]) => `${status} ${n}`).join('・')}`,
      `見積もり（人なら）${sumHours(backlog, 'estimateH')}h ／ 実績（PM）${sumHours(backlog, 'actualH')}h`,
      '',
      ...backlog.map((item) => `- #${item.number} [${item.status ?? '（なし）'}] ${item.title}`),
      '',
    )
    const issue = sprintIssue(sprint.title)
    if (issue) {
      since = lastDailyAt(issue.comments)
      lines.push(`スプリントの Issue：#${issue.number} ${issue.url}`, `前回のデイリー：${since ?? 'まだない'}`, '')
    } else {
      lines.push(`スプリントの Issue：見つからない（ラベル type: sprint、題名「${sprint.title}（…」）`, '')
    }
  } else {
    lines.push('## 今日を含むスプリントがない（ボードの Iteration を足す）', '')
  }

  const sinceArg = since ?? new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const commits = run('git', ['log', '--all', `--since=${sinceArg}`, '--format=%h %ad %s', '--date=format:%m/%d %H:%M']).trim()
  lines.push(`## ${since ? '前回のデイリーから' : '直近 24時間'}のコミット`, '', commits === '' ? '（なし）' : commits.split('\n').map((l) => `- ${l}`).join('\n'), '')

  const prs = ghJson<PullRequest[]>('pr', 'list', '--repo', REPO, '--state', 'open', '--json', 'number,title,isDraft,headRefName,statusCheckRollup')
  lines.push('## 開いている PR（PM の確認待ち）', '')
  if (prs.length === 0) lines.push('（なし）')
  for (const pr of prs) {
    lines.push(`- #${pr.number}${pr.isDraft ? '（下書き）' : ''} ${pr.title}：${checksText(pr)}、${latestApk(pr.headRefName)}`)
  }
  lines.push('')

  for (const label of ['PM の判断待ち', '担当：ローカル LLM']) {
    const issues = issuesWithLabel(label)
    lines.push(`## ${label}`, '', issues.length === 0 ? '（なし）' : issues.map((i) => `- #${i.number} ${i.title}`).join('\n'), '')
  }

  const tasks = llmTasks()
  lines.push('## ローカル LLM', '', await ollamaStatus(), '', '渡したタスク：', tasks.length === 0 ? '（なし）' : tasks.join('\n'))
  console.log(lines.join('\n'))
}

await main()
