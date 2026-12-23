/**
 * ローカル LLM に渡したタスクの状態（docs/pm/scrum.md の「実装を渡すとき」）。Ollama を呼ぶ部分は ask-llm.ts。
 *
 * 状態は、手元のファイル（.llm/status/<タスク>.json。コミットしない）に残し、デイリー（daily-status.ts）で一覧にする。
 * ここには、ファイルの中身から状態を判断する関数と、届いた答えを読む関数だけを置く（tests/unit/llmTask.test.ts）。
 */

/**
 * タスクの状態。
 * - running：答えが届いている途中 ／ done：答えが届き終わった（Claude の確認待ち）
 * - stalled：2分届かずに止めた ／ timeout：30分で終わらずに止めた ／ failed：届かない・エラー
 * - accepted：Claude が確かめて採用 ／ rejected：不採用（理由を note に）
 */
export type LlmTaskState = 'running' | 'done' | 'stalled' | 'timeout' | 'failed' | 'accepted' | 'rejected'

export interface LlmTaskStatus {
  task: string
  model: string
  state: LlmTaskState
  /** 始めた時刻（ISO 8601） */
  startedAt: string
  /** 最後に答えの一部が届いた時刻（ISO 8601）。止まったかを見る */
  lastChunkAt: string
  /** 届いた答えの文字数 */
  chars: number
  /** 答えのファイル（リポジトリからの相対パス） */
  answerPath: string
  /** 失敗の理由・不採用の理由など */
  note?: string
}

export interface LlmLimits {
  /** これより長く届かなければ「止まった」（ミリ秒）。既定 2分 */
  stallMs: number
  /** これより長くかかれば「時間切れ」（ミリ秒）。既定 30分 */
  timeoutMs: number
}

export const LLM_LIMITS: LlmLimits = { stallMs: 2 * 60_000, timeoutMs: 30 * 60_000 }

/**
 * 今の状態を判断する。running のままのファイルでも、届かなくなっていれば stalled・timeout にする
 * （スクリプトが落ちて、ファイルを書き換えられなかった場合も、デイリーで気づけるように）
 */
export function judgeState(status: Pick<LlmTaskStatus, 'state' | 'startedAt' | 'lastChunkAt'>, nowMs: number, limits: LlmLimits = LLM_LIMITS): LlmTaskState {
  if (status.state !== 'running') return status.state
  if (nowMs - Date.parse(status.startedAt) > limits.timeoutMs) return 'timeout'
  if (nowMs - Date.parse(status.lastChunkAt) > limits.stallMs) return 'stalled'
  return 'running'
}

const STATE_TEXT: Record<LlmTaskState, string> = {
  running: '実行中',
  done: '確認待ち',
  stalled: '止まった',
  timeout: '時間切れ',
  failed: '失敗',
  accepted: '採用',
  rejected: '不採用',
}

/** デイリーに出す1行（例：「issue-90-check（qwen3.6:27b）：実行中・12分・3,400字」） */
export function describeTask(status: LlmTaskStatus, nowMs: number, limits: LlmLimits = LLM_LIMITS): string {
  const state = judgeState(status, nowMs, limits)
  const endMs = state === 'running' ? nowMs : Date.parse(status.lastChunkAt)
  const minutes = Math.max(0, Math.round((endMs - Date.parse(status.startedAt)) / 60_000))
  const note = status.note ? `（${status.note}）` : ''
  return `${status.task}（${status.model}）：${STATE_TEXT[state]}・${minutes}分・${status.chars.toLocaleString('en-US')}字${note}`
}

/**
 * Ollama のストリーミングの答え（1行に1つの JSON。NDJSON[^ndjson]）を、届いた分だけ読む。
 * 行の途中で切れて届くことがあるので、最後の改行のあとは rest として次に回す。
 *
 * [^ndjson]: NDJSON：JSON を1行に1つずつ並べた形式。少しずつ届くデータを、届いた行から読める。
 */
export function readNdjson(buffer: string): { objects: unknown[]; rest: string } {
  const lines = buffer.split('\n')
  // 最後の要素は、改行で終わっていない（途中の）行。Ruby の lines.pop
  const rest = lines.pop() ?? ''
  const objects = lines.filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as unknown)
  return { objects, rest }
}

/** タスクの名前として使える文字か（ファイル名にするので、英数字・ハイフン・下線だけ） */
export function isValidTaskName(name: string): boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(name)
}
