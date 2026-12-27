/**
 * ボード（GitHub Projects）と Issue を読む部分（gh を呼ぶ）。/daily・/planning・/retro のスクリプトが使う（#142）。
 *
 * 読むだけで、ボードや Issue は変えない。計算の部分は daily.ts・sprint.ts（テストあり）。
 */
import { execFileSync } from 'node:child_process'
import type { BoardItem, Comment, Iteration } from './daily.ts'

export const OWNER = 'oguratakayuki'
export const REPO = `${OWNER}/walk-home-guard`
const PROJECT_ID = 'PVT_kwHOAD6kAM4BwLET'

export function run(command: string, args: string[]): string {
  return execFileSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

export function ghJson<T>(...args: string[]): T {
  return JSON.parse(run('gh', args)) as T
}

/** 端末の時計での今日（'YYYY-MM-DD'）。toISOString は UTC なので使わない */
export function localToday(): string {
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

interface ItemNode {
  content: { number?: number; title?: string; state?: string } | null
  fieldValues: { nodes: FieldValue[] }
}

interface ProjectData {
  data: {
    node: {
      field: { configuration: { iterations: Iteration[]; completedIterations: Iteration[] } }
      items: { nodes: ItemNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }
    }
  }
}

/** 1回に読む項目の数。GitHub の GraphQL は 100 までしか返さないので、続きは endCursor から読む */
const PAGE_SIZE = 100

/**
 * ボードのスプリント（Iteration）と、すべての項目。
 * gh project item-list の JSON は、日本語の項目名が壊れることがあるので、GraphQL で直接読む
 */
export function readBoard(): { iterations: Iteration[]; items: BoardItem[] } {
  const nodes: ItemNode[] = []
  let iterations: Iteration[] = []
  let after: string | null = null
  // do...while は Ruby の begin ... end while。最初の1回は必ず読む
  do {
    const cursor = after === null ? '' : `, after: "${after}"`
    const query = `query {
      node(id: "${PROJECT_ID}") { ... on ProjectV2 {
        field(name: "Iteration") { ... on ProjectV2IterationField { configuration { iterations { id title startDate duration } completedIterations { id title startDate duration } } } }
        items(first: ${PAGE_SIZE}${cursor}) {
          pageInfo { hasNextPage endCursor }
          nodes {
            content { ... on Issue { number title state } }
            fieldValues(first: 20) { nodes {
              ... on ProjectV2ItemFieldSingleSelectValue { name field { ... on ProjectV2FieldCommon { name } } }
              ... on ProjectV2ItemFieldNumberValue { number field { ... on ProjectV2FieldCommon { name } } }
              ... on ProjectV2ItemFieldIterationValue { title field { ... on ProjectV2FieldCommon { name } } }
            } }
          }
        }
      } }
    }`
    const node: ProjectData['data']['node'] = ghJson<ProjectData>('api', 'graphql', '-f', `query=${query}`).data.node
    // 終わったスプリントは、GitHub では別の一覧（completedIterations）に入る。開始日の順に、1つにまとめる
    const { iterations: upcoming, completedIterations } = node.field.configuration
    iterations = [...completedIterations, ...upcoming].toSorted((a, b) => a.startDate.localeCompare(b.startDate))
    nodes.push(...node.items.nodes)
    after = node.items.pageInfo.hasNextPage ? node.items.pageInfo.endCursor : null
  } while (after !== null)

  const items = nodes.flatMap((n): BoardItem[] => {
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
        humanH: value('人なら(h)')?.number ?? null,
        aiH: value('AI の作業時間(h)')?.number ?? null,
        iteration: value('Iteration')?.title ?? null,
      },
    ]
  })
  return { iterations, items }
}

// ---- Issue・PR ----

export interface IssueSummary {
  number: number
  title: string
  url: string
}

export function issuesWithLabel(label: string, state: 'open' | 'all' = 'open'): IssueSummary[] {
  return ghJson<IssueSummary[]>('issue', 'list', '--repo', REPO, '--state', state, '--label', label, '--json', 'number,title,url')
}

/**
 * スプリントの Issue（ラベル type: sprint、題名「Sprint n（…」）と、そのコメント。
 * デイリーは開いているものだけ、プランニング・振り返りは閉じたもの（前のスプリント）も探す
 */
export function sprintIssue(sprintTitle: string, state: 'open' | 'all'): (IssueSummary & { comments: Comment[] }) | null {
  const found = issuesWithLabel('type: sprint', state).find((issue) => issue.title.startsWith(`${sprintTitle}（`))
  if (!found) return null
  const { comments } = ghJson<{ comments: Comment[] }>('issue', 'view', String(found.number), '--repo', REPO, '--json', 'comments')
  return { ...found, comments }
}
