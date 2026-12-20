/**
 * Issue ごとの作業時間を、Claude Code の会話の記録から求める（#75）。
 *
 * 求めるもの（PM 決定 2026-12-20：案 B）：
 * | 項目 | 求め方 |
 * |---|---|
 * | AI の作業時間 | PM の発言から、Claude の返答が終わるまでの時間の合計 |
 * | PM の対応時間（実績(h)） | Claude の返答が終わってから、PM が次に発言するまでの時間の合計。境目（既定 30分）を超える間は、離席とみなして数えない |
 * | リードタイム | 着手からマージ（Issue が閉じた時刻）まで |
 *
 * 会話の外で使った時間（実機での確認・GitHub での PR の確認など）は、この記録には出ない。PM が自分で足す。
 *
 * ```
 * 着手                                                                 マージ
 *  │ PM ─▶ AI の作業 ─▶ │ PM の確認（数える）│ PM ─▶ AI │ 離席（数えない）│ PM ─▶ AI │
 *  ├─────────────────── リードタイム ──────────────────────────────────────────┤
 * ```
 *
 * ここには計算だけを置く（ファイル・GitHub に触れない）。読み書きは record-work-time.ts。
 */

/** 会話の記録の1行から取り出す、時刻と発言の種類 */
export interface TranscriptEvent {
  /** 時刻（ミリ秒） */
  t: number
  /** human：PM が打った発言 ／ assistant：Claude の返答（途中のツールの呼び出しも含む） */
  kind: 'human' | 'assistant'
}

export interface WorkTime {
  aiMs: number
  pmMs: number
  leadMs: number
  /** 離席とみなして数えなかった間の数（PM に「本当に離席だったか」を確かめてもらうため） */
  idleGaps: number
}

/** 離席とみなす境目の既定値（ミリ秒）。30分 */
export const DEFAULT_IDLE_MS = 30 * 60 * 1000

/**
 * 会話の記録（JSONL）の1行を、TranscriptEvent にする。数えないもの（ツールの結果・hook の知らせ・
 * サブエージェントの記録など）は null。
 *
 * PM が打った発言には turnOrigin: 'human' が付く。ツールの結果・スキルの読み込み・hook の知らせは
 * 同じ type: 'user' でも、この印がない
 */
export function parseTranscriptLine(line: string): TranscriptEvent | null {
  let entry: Record<string, unknown>
  try {
    entry = JSON.parse(line)
  } catch {
    return null // 書きかけの行など。数えない
  }
  // typeof で型を絞り込む。ここを通ると timestamp は string として扱える
  if (typeof entry.timestamp !== 'string' || entry.isSidechain === true) return null
  const t = Date.parse(entry.timestamp)
  if (Number.isNaN(t)) return null
  if (entry.type === 'user' && entry.turnOrigin === 'human') return { t, kind: 'human' }
  if (entry.type === 'assistant') return { t, kind: 'assistant' }
  return null
}

/**
 * 着手（from）からマージ（to）までの、AI の作業時間・PM の対応時間・リードタイムを求める。
 * events は、複数のセッションの記録を混ぜてよい（時刻の順に並べ直す）
 */
export function summarizeWorkTime(events: readonly TranscriptEvent[], from: number, to: number, idleMs = DEFAULT_IDLE_MS): WorkTime {
  // [...events] で写してから並べる（sort は元の配列を並べ替えてしまうため）。Ruby の events.sort_by(&:t)
  const inRange = [...events].filter((e) => e.t >= from && e.t <= to).sort((a, b) => a.t - b.t)
  let aiMs = 0
  let pmMs = 0
  let idleGaps = 0
  // 今の発言の時刻と、それへの最後の返答の時刻。
  // AI は、PM の発言を受けてから「着手」のコメントを書くので、最初の作業は着手の時刻から数える（#77）
  let promptAt: number | null = from
  let lastReplyAt: number | null = null

  // 1つの発言への作業を締める：AI の作業時間を足す
  const closeTurn = () => {
    if (promptAt !== null && lastReplyAt !== null) aiMs += lastReplyAt - promptAt
  }

  for (const e of inRange) {
    if (e.kind === 'assistant') {
      if (promptAt !== null) lastReplyAt = e.t
      continue
    }
    // PM の発言：前の作業を締め、返答が終わってからこの発言までを、PM の対応時間に足す
    closeTurn()
    if (lastReplyAt !== null) {
      const gap = e.t - lastReplyAt
      if (gap <= idleMs) pmMs += gap
      else idleGaps += 1
    }
    promptAt = e.t
    lastReplyAt = null
  }
  closeTurn()
  return { aiMs, pmMs, leadMs: to - from, idleGaps }
}

/** ミリ秒を時間に直し、小数2桁に丸める（ボードの数値に入れる形） */
export function toHours(ms: number): number {
  return Math.round((ms / 3_600_000) * 100) / 100
}
