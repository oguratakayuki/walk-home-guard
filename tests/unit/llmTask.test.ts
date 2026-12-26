/**
 * ローカル LLM に渡したタスクの状態の判断（scripts/llm/llmTask.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #87、docs/pm/scrum.md の「止まったら分かる」）
 * - 答えが 2分届かなければ「止まった」、始めてから 30分で「時間切れ」と判断する。
 *   スクリプトが落ちて状態のファイルが running のまま残っても、デイリーで気づける
 * - 終わった状態（確認待ち・採用・不採用・失敗）は、時間が経ってもそのまま
 * - ストリーミングの答え（NDJSON）が行の途中で切れて届いても、次に回して正しく読める
 * - タスクの名前は、ファイル名にして安全な文字だけ
 *
 * Ollama を呼ぶ部分（ask-llm.ts）は、外の PC に依存するのでテストしない（デイリーの daily-status.ts と同じ考え方）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { describeTask, isValidTaskName, judgeState, type LlmTaskStatus, readNdjson } from '../../scripts/llm/llmTask.ts'

const START = Date.parse('2026-12-23T10:00:00Z')
const at = (minutes: number) => new Date(START + minutes * 60_000).toISOString()

const status = (overrides: Partial<LlmTaskStatus> = {}): LlmTaskStatus => ({
  task: 'issue-90-check',
  model: 'qwen3.6:27b',
  state: 'running',
  startedAt: at(0),
  lastChunkAt: at(5),
  chars: 3400,
  answerPath: 'docs/pm/llm-log/issue-90/answer.md',
  ...overrides,
})

describe('judgeState：止まった・時間切れの判断', () => {
  it('最後に届いてから 2分以内なら実行中、2分を超えたら止まった', () => {
    assert.equal(judgeState(status(), START + 7 * 60_000), 'running')
    assert.equal(judgeState(status(), START + 7.1 * 60_000), 'stalled')
  })

  it('届き続けていても、始めてから 30分を超えたら時間切れ', () => {
    assert.equal(judgeState(status({ lastChunkAt: at(30.5) }), START + 30.6 * 60_000), 'timeout')
  })

  it('終わった状態は、時間が経っても変わらない', () => {
    for (const state of ['done', 'accepted', 'rejected', 'failed'] as const) {
      assert.equal(judgeState(status({ state }), START + 999 * 60_000), state)
    }
  })
})

describe('describeTask：デイリーに出す1行', () => {
  it('状態・かかった分・字数を出す。実行中は今まで、終わったものは最後に届いた時刻まで', () => {
    assert.equal(describeTask(status(), START + 6 * 60_000), 'issue-90-check（qwen3.6:27b）：実行中・6分・3,400字')
    assert.equal(describeTask(status({ state: 'done' }), START + 60 * 60_000), 'issue-90-check（qwen3.6:27b）：確認待ち・5分・3,400字')
    assert.equal(describeTask(status({ state: 'failed', note: '応答が 500' }), START), 'issue-90-check（qwen3.6:27b）：失敗・5分・3,400字（応答が 500）')
  })
})

describe('readNdjson：少しずつ届く答えを読む', () => {
  it('改行で終わった行だけを読み、途中の行は次に回す。次のかたまりとつなげると読める', () => {
    const first = readNdjson('{"response":"こん"}\n{"respo')
    assert.deepEqual(first.objects, [{ response: 'こん' }])
    assert.equal(first.rest, '{"respo')
    const second = readNdjson(`${first.rest}nse":"にちは","done":true}\n\n`)
    assert.deepEqual(second.objects, [{ response: 'にちは', done: true }])
    assert.equal(second.rest, '')
  })
})

describe('isValidTaskName：タスクの名前', () => {
  it('英数字・ハイフン・下線だけ。パスの区切りや空は不可', () => {
    assert.ok(isValidTaskName('issue-90_check2'))
    assert.ok(!isValidTaskName('../secret'))
    assert.ok(!isValidTaskName(''))
    assert.ok(!isValidTaskName('日本語'))
  })
})
