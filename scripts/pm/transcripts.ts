/**
 * Claude Code の会話の記録を読む部分と、Issue の作業の期間（着手〜マージ）の決め方（#75・#144）。
 * record-work-time.ts（Issue ごと）と sprint-status.ts（スプリントの合計）の両方が使う。
 *
 * 会話の中身は読み取るだけで、時刻と発言の種類のほかは使わない。計算は workTime.ts。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { repoRoot } from '../lib/repoRoot.ts'
import { parseTranscriptLine, type TranscriptEvent } from './workTime.ts'

/** このリポジトリの会話の記録があるディレクトリ。Claude Code は、場所の / や . を - に置き換えた名前で保存する */
export function transcriptDir(): string {
  const cwd = repoRoot()
  return join(homedir(), '.claude', 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-'))
}

/** 会話の記録の、数える行（PM の発言と Claude の返答）を全部読む */
export function readEvents(dir = transcriptDir()): TranscriptEvent[] {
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

/** Issue の、作業の期間を決めるのに使う値（gh issue view / list の --json closedAt,comments） */
export interface IssueTimes {
  closedAt: string | null
  comments: { body: string; createdAt: string }[]
}

/** 着手の時刻：Issue の最初の「着手」で始まるコメント。なければ null */
export function startedAt(issue: IssueTimes): number | null {
  const marker = issue.comments.find((c) => c.body.startsWith('着手'))
  return marker ? Date.parse(marker.createdAt) : null
}
