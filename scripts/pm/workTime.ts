/**
 * Issue ごとの作業時間を、Claude Code の会話の記録から求める（#75）。
 *
 * 求めるもの（PM 決定 2026-12-20：案 B。2026-12-23 に #85 の案 A・D を足した）：
 * | 項目 | 求め方 |
 * |---|---|
 * | AI の作業時間 | PM の発言から、Claude の返答が終わるまでの時間の合計 |
 * | PM の対応時間（実績(h)） | Claude の返答が終わってから、PM が次に発言するまでの時間の合計。境目（既定 30分）を超える間は、30分で切って数える（#85 案 A） |
 * | 人なら(h) | AI の作業時間 × HUMAN_PER_AI（#85 案 D）。見積もり（人が作った場合の時間）と比べる値 |
 * | リードタイム | 着手からマージ（Issue が閉じた時刻）まで |
 *
 * 30分で切るのは、PR や ADR を GitHub で読む時間が会話の記録に出ず、以前は「離席」としてまるごと 0 になっていたため
 * （#58 で、66分の確認が 0h）。本当に離席していた間も 30分は数えてしまうが、0 にするより実際に近い。
 * 30分を超える会話の外の時間（外での実機の確認など）は、PM が自分で足す。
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
  /** 30分を超えて、30分で切った間の数（会話の外で長く使った時間を、PM が足すかを決めるため） */
  cappedGaps: number
}

/** PM の対応時間で、1つの間を数える上限の既定値（ミリ秒）。30分 */
export const DEFAULT_IDLE_MS = 30 * 60 * 1000

/**
 * AI の作業時間を「人が作った場合の時間」に直す係数（#85 案 D）。
 *
 * #75 より前の 11件（#7・#6・#44・#8・#9・#10・#11・#63・#56・#70・#12）の「人なら(h)」（PR を出すときの AI の判断）を、
 * 同じ期間の会話の記録から求めた AI の作業時間で割った倍率の **中央値**（24.4）。合計どうしの比（13.8）を使わないのは、
 * 期間に別の作業が混じった Issue（#7・#56）や、計算の重い Issue（#9）の AI の時間が大きく、全体を引っぱるため。
 * 倍率は 5〜41 と広く、真ん中の半分は 11〜29。1件ごとの「人なら」は、この幅の分だけ外れうる（docs/pm/estimation.md）
 */
export const HUMAN_PER_AI = 24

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
    // PM の発言：前の作業を締める（PM の対応時間は、下の pmGaps で数える）
    closeTurn()
    promptAt = e.t
    lastReplyAt = null
  }
  closeTurn()
  const gaps = pmGaps(inRange, from, to, idleMs)
  // reduce で足し合わせる。Ruby の gaps.sum { _1.end - _1.start }
  const pmMs = gaps.reduce((sum, g) => sum + (g.end - g.start), 0)
  return { aiMs, pmMs, leadMs: to - from, cappedGaps: gaps.filter((g) => g.capped).length }
}

/**
 * PM の対応時間の1つの間。Claude の返答が終わってから、PM が次に発言するまで。
 * end は、上限（30分）で切ったあとの終わり。capped は、上限で切ったか（本当の間は 30分より長い）
 */
export interface PmGap {
  start: number
  end: number
  capped: boolean
}

/**
 * 着手（from）からマージ（to）までの、PM の対応時間の間を並べる。足すと summarizeWorkTime の pmMs になる。
 * 間を時刻の区間で返すのは、Issue どうしの重なりを除くため（#144。スプリントの合計は unionPmTime）
 */
export function pmGaps(events: readonly TranscriptEvent[], from: number, to: number, idleMs = DEFAULT_IDLE_MS): PmGap[] {
  const inRange = [...events].filter((e) => e.t >= from && e.t <= to).sort((a, b) => a.t - b.t)
  const gaps: PmGap[] = []
  let lastReplyAt: number | null = null
  for (const e of inRange) {
    if (e.kind === 'assistant') {
      lastReplyAt = e.t
      continue
    }
    if (lastReplyAt !== null) {
      const gap = e.t - lastReplyAt
      // 上限で切って数える。Ruby の [gap, idle_ms].min
      gaps.push({ start: lastReplyAt, end: lastReplyAt + Math.min(gap, idleMs), capped: gap > idleMs })
    }
    lastReplyAt = null
  }
  return gaps
}

/** 重なりを除いた PM の対応時間と、そのうち上限（30分）で切った間の分 */
export interface PmTimeUnion {
  totalMs: number
  cappedMs: number
}

/**
 * いくつかの Issue の間を合わせて、重なりを除いた PM の対応時間を求める（#144）。
 *
 * Issue ごとの実績(h) は、Issue の期間（着手〜マージ）の中の間を足す。
 * 2つの Issue を同じ時間に進めると、同じ間が両方に入る。そのため、Issue ごとの値の和は、PM が使った時間より多くなる
 * （Sprint 1 では、26.88h のうち 3.78h が重なり）。
 * 重なった区間は、同じ会話の同じ間から切り出したものなので、capped も同じになる
 */
export function unionPmTime(gaps: readonly PmGap[]): PmTimeUnion {
  const sorted = [...gaps].sort((a, b) => a.start - b.start)
  let totalMs = 0
  let cappedMs = 0
  // 始まりの順に見て、直前にまとめた区間と重なれば終わりを延ばし、離れていれば新しい区間にする。
  // at(-1) は最後の要素（Ruby の last）。{ ...g } で写すのは、元の gaps を書き換えないため
  const merged: PmGap[] = []
  for (const g of sorted) {
    const last = merged.at(-1)
    if (last && g.start <= last.end) last.end = Math.max(last.end, g.end)
    else merged.push({ ...g })
  }
  for (const g of merged) {
    totalMs += g.end - g.start
    if (g.capped) cappedMs += g.end - g.start
  }
  return { totalMs, cappedMs }
}

/** AI の作業時間（ミリ秒）を、人が作った場合の時間（時間。小数1桁）に直す */
export function toHumanHours(aiMs: number, factor = HUMAN_PER_AI): number {
  return Math.round((aiMs / 3_600_000) * factor * 10) / 10
}

/** ミリ秒を時間に直し、小数2桁に丸める（ボードの数値に入れる形） */
export function toHours(ms: number): number {
  return Math.round((ms / 3_600_000) * 100) / 100
}

/** スプリントの PM の実績を出すための、1つの Issue の材料 */
export interface IssuePmTime {
  /** 着手〜マージの間の、PM の対応時間の間。着手のコメントがなく、期間が分からなければ null */
  gaps: PmGap[] | null
  /** ボードの実績(h)。記録していなければ null */
  actualH: number | null
}

/**
 * スプリントの PM の実績を、Issue どうしの重なりを除いて求める（#144）。
 *
 * - 会話の記録の間は、unionPmTime で重なりを除く
 * - ボードの実績(h) が、会話の記録から求めた値より多い分は、そのまま足す。
 *   PM が手で足した時間（会話の外での注文・実機の確認）と、着手のコメントがなく --from で記録した Issue の分
 *   （--from の時刻は残っていないので、期間が分からない）。これらの重なりは除けない
 * - 実績(h) を記録した Issue が 1つもなければ null（「—」と出す）
 */
export function sprintPmTime(issues: readonly IssuePmTime[]): PmTimeUnion | null {
  const recorded = issues.filter((i) => i.actualH !== null)
  if (recorded.length === 0) return null
  const union = unionPmTime(recorded.flatMap((i) => i.gaps ?? []))
  const extraMs = recorded.reduce((sum, i) => {
    const counted = (i.gaps ?? []).reduce((s, g) => s + (g.end - g.start), 0)
    // ボードの値は小数2桁に丸めてあるので、丸めの差（36秒未満）は足さない
    const extra = (i.actualH ?? 0) * 3_600_000 - counted
    return sum + (extra > 36_000 ? extra : 0)
  }, 0)
  return { totalMs: union.totalMs + extraMs, cappedMs: union.cappedMs }
}
