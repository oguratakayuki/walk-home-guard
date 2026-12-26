/**
 * ローカル LLM（Ollama）に依頼の文面を渡し、答えをファイルに書く（docs/pm/scrum.md の「実装を渡すとき」、#87）。
 *
 * 使い方
 *   OLLAMA_URL=http://<PC の名前>:11434 node scripts/llm/ask-llm.ts <タスク> <モデル> <依頼.md> <答え.md>
 *   node scripts/llm/ask-llm.ts --mark <タスク> accepted|rejected [理由]   … Claude が確かめた結果を残す
 *
 * - OLLAMA_URL は環境変数（家の PC の名前・IP はリポジトリに書かない。.claude/settings.local.json）
 * - 渡す前に、届くか（/api/tags）を確かめる
 * - 答えは少しずつ届く（ストリーミング）。届くたびに答えのファイルと、状態のファイル（.llm/status/<タスク>.json。
 *   コミットしない）を書き直す。2分届かなければ「止まった」、30分で終わらなければ「時間切れ」として止める
 * - 考えた過程（thinking）が届くモデルでは、<答え>.reasoning.md に分けて書く
 * - ローカル LLM はファイルを直接書き換えない。答えを取り込むのは Claude（scrum.md）
 * - 最大の長さは環境変数 MAX_TOKENS（既定 24000）
 *
 * 状態の判断と答えの読み方は llmTask.ts（テストあり）。ここは外の世界（ネットワーク・ファイル）に触れる部分。
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { repoRoot } from '../lib/repoRoot.ts'
import { isValidTaskName, judgeState, LLM_LIMITS, type LlmTaskState, type LlmTaskStatus, readNdjson } from './llmTask.ts'

const ROOT = repoRoot()
const STATUS_DIR = join(ROOT, '.llm', 'status')

function statusPath(task: string): string {
  return join(STATUS_DIR, `${task}.json`)
}

function writeStatus(status: LlmTaskStatus): void {
  mkdirSync(STATUS_DIR, { recursive: true })
  writeFileSync(statusPath(status.task), `${JSON.stringify(status, null, 2)}\n`)
}

function fail(message: string): never {
  console.error(message)
  process.exit(1)
}

/** --mark：Claude が確かめた結果（採用・不採用）を、状態のファイルに残す */
function mark(task: string, state: string, note: string | undefined): void {
  if (state !== 'accepted' && state !== 'rejected') fail('accepted か rejected を指定する')
  let status: LlmTaskStatus
  try {
    status = JSON.parse(readFileSync(statusPath(task), 'utf8')) as LlmTaskStatus
  } catch {
    fail(`タスク ${task} の状態のファイルがない`)
  }
  writeStatus({ ...status, state, note: note ?? status.note })
  console.log(`${task}：${state === 'accepted' ? '採用' : '不採用'}`)
}

async function ask(task: string, model: string, promptFile: string, answerFile: string): Promise<void> {
  const base = process.env.OLLAMA_URL ?? fail('環境変数 OLLAMA_URL がない（.claude/settings.local.json に置く）')
  const maxTokens = Number(process.env.MAX_TOKENS ?? 24000)
  const prompt = readFileSync(promptFile, 'utf8')

  // 届くか・モデルがあるかを先に確かめる（家の外では届かない）
  try {
    const tags = await fetch(`${base}/api/tags`, { signal: AbortSignal.timeout(5000) })
    const { models } = (await tags.json()) as { models: { name: string }[] }
    if (!models.some((m) => m.name === model || m.name === `${model}:latest`)) fail(`モデル ${model} がない（${models.map((m) => m.name).join('、')}）`)
  } catch {
    fail('Ollama に届かない（家の外か、PC が止まっている）')
  }

  const now = () => new Date().toISOString()
  const status: LlmTaskStatus = {
    task,
    model,
    state: 'running',
    startedAt: now(),
    lastChunkAt: now(),
    chars: 0,
    answerPath: relative(ROOT, answerFile),
  }
  writeStatus(status)

  const controller = new AbortController()
  let stoppedAs: LlmTaskState | null = null
  // 10秒ごとに、止まっていないか・時間切れでないかを見る
  const watchdog = setInterval(() => {
    const state = judgeState(status, Date.now())
    if (state === 'stalled' || state === 'timeout') {
      stoppedAs = state
      controller.abort()
    }
  }, 10_000)

  let answer = ''
  let reasoning = ''
  let lastWriteMs = 0
  const flush = (force = false) => {
    // 届くたびに書くと多すぎるので、2秒ごと（と最後）に書く
    if (!force && Date.now() - lastWriteMs < 2000) return
    lastWriteMs = Date.now()
    writeFileSync(answerFile, answer)
    if (reasoning !== '') writeFileSync(`${answerFile}.reasoning.md`, reasoning)
    writeStatus(status)
  }

  try {
    const response = await fetch(`${base}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, prompt, stream: true, options: { num_predict: maxTokens } }),
      signal: controller.signal,
    })
    if (!response.ok || response.body === null) throw new Error(`応答が ${response.status}`)
    const decoder = new TextDecoder()
    let rest = ''
    // for await で、届いたかたまりを順に読む（Ruby の each で、届くたびにブロックが呼ばれるのに近い）
    for await (const bytes of response.body) {
      const read = readNdjson(rest + decoder.decode(bytes, { stream: true }))
      rest = read.rest
      for (const object of read.objects as { response?: string; thinking?: string; error?: string }[]) {
        if (object.error) throw new Error(object.error)
        answer += object.response ?? ''
        reasoning += object.thinking ?? ''
      }
      status.lastChunkAt = now()
      status.chars = answer.length
      flush()
    }
    status.state = 'done'
  } catch (error) {
    status.state = stoppedAs ?? 'failed'
    status.note = stoppedAs === 'stalled' ? '2分届かなかった' : stoppedAs === 'timeout' ? '30分で終わらなかった' : error instanceof Error ? error.message : String(error)
  } finally {
    clearInterval(watchdog)
    flush(true)
  }
  const minutes = ((Date.parse(status.lastChunkAt) - Date.parse(status.startedAt)) / 60_000).toFixed(1)
  console.log(`${task}：${status.state}（${minutes}分・${status.chars}字）→ ${status.answerPath}`)
  if (status.state !== 'done') process.exit(1)
}

const args = process.argv.slice(2)
if (args[0] === '--mark') {
  const [, task, state, note] = args
  if (!task || !isValidTaskName(task)) fail('タスクの名前（英数字・ハイフン・下線）を指定する')
  mark(task, state ?? '', note)
} else {
  const [task, model, promptFile, answerFile] = args
  if (!task || !model || !promptFile || !answerFile) fail('使い方：node scripts/llm/ask-llm.ts <タスク> <モデル> <依頼.md> <答え.md>')
  if (!isValidTaskName(task)) fail('タスクの名前は、英数字・ハイフン・下線だけにする')
  console.log(`上限：止まった ${LLM_LIMITS.stallMs / 60_000}分・時間切れ ${LLM_LIMITS.timeoutMs / 60_000}分`)
  await ask(task, model, promptFile, answerFile)
}
