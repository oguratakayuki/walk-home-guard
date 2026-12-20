/**
 * Spike #25：画面オフでの計測の記録を、途切れの要約にする。
 *
 * 試験の画面（spike-25.html）は、マイクの音を 0.5秒ずつ数え（音の時計）、そのたびに1件を記録する。
 * 画面を消している間に、
 * - 音のかたまりが届き続けたか（数・届かなかった時間）
 * - 届いたのがその場か、画面をつけたあとにまとめてか（遅れ。検知はその場で動かないと意味がない）
 * - 加速度のイベントが届き続けたか（1秒あたりの数）
 * - タイマー（setInterval）が動き続けたか
 * を数える。
 *
 * ブラウザの API を使わない純粋な関数なので、Node のテストで確かめられる（tests/unit/backgroundSummary.test.ts）。
 * Spike のための一時的なコード。結果を ADR に残したら、記録モード（#21）に取り込むか消す。
 */

/** 音のかたまり（0.5秒）ごとの記録 */
export interface BlockRecord {
  /** 何個目のかたまりか（0 から）。音の時計では seq × 0.5秒 */
  seq: number
  /** 画面側（メインスレッド）に届いた時刻（ミリ秒、Date.now） */
  wall: number
  /** このかたまりの音の大きさ（dBFS） */
  rmsDb: number
  /** 前のかたまりが届いてから、このかたまりが届くまでの加速度のイベントの数 */
  motion: number
  /** 届いたときに画面が見えていたか（document.visibilityState が 'visible'） */
  visible: boolean
}

export interface Session {
  /**
   * 'pwa'（Chrome）・'native'（アプリ版）・'native-fgs'（アプリ版＋フォアグラウンドサービス）。
   * 末尾の '-visible' は、画面を消しても WebView を止めない（案 A）
   */
  mode: string
  /** 開始の時刻（ミリ秒、Date.now）。音の時計の 0秒にあたる */
  startedAt: number
  blocks: BlockRecord[]
  /** タイマー（1秒ごと）が動いた時刻（ミリ秒） */
  ticks: number[]
  /** 画面が見える・見えなくなった時刻と状態 */
  visibility: { wall: number; visible: boolean }[]
  /** AudioContext の状態が変わった時刻と、変わったあとの状態（'running'・'suspended' など） */
  audioStates: { wall: number; state: string }[]
}

export interface PeriodSummary {
  /** この期間の長さ（秒） */
  durationSec: number
  /** 音のかたまりの数。期待する数は durationSec / 0.5 */
  audioBlocks: number
  /** 音のかたまりが届いた割合（0〜1） */
  audioCoverage: number
  /** 届いたかたまりの、音の時計に対する遅れの最大（秒）。その場で処理できていれば 1秒未満 */
  maxLagSec: number
  /** 音のかたまりが届かなかった、いちばん長い時間（秒） */
  maxAudioGapSec: number
  /** 加速度のイベントの、1秒あたりの数（平均） */
  motionRateHz: number
  /** 加速度のイベントが1つも届かなかった、いちばん長い時間（秒） */
  maxMotionGapSec: number
  /** タイマーが動いた回数。期待する数は durationSec（1秒ごと） */
  ticks: number
}

export interface SessionSummary {
  mode: string
  /** AudioContext が止められた（running 以外になった）回数 */
  audioSuspensions: number
  total: PeriodSummary
  /** 画面が見えなかった間（画面オフ・別のアプリ）だけの集計。見えない時間がなければ null */
  hidden: PeriodSummary | null
}

const BLOCK_SEC = 0.5

/** 記録を、全体と「画面が見えなかった間」に分けて要約する */
export function summarize(session: Session): SessionSummary {
  const end = Math.max(session.startedAt, session.blocks.at(-1)?.wall ?? 0, session.ticks.at(-1) ?? 0)
  const hiddenRanges = hiddenIntervals(session, end)
  return {
    mode: session.mode,
    audioSuspensions: session.audioStates.filter((s) => s.state !== 'running').length,
    total: summarizePeriod(session, [[session.startedAt, end]]),
    hidden: hiddenRanges.length > 0 ? summarizePeriod(session, hiddenRanges) : null,
  }
}

/** 画面が見えなかった時間の区間 [始まり, 終わり]（ミリ秒）の一覧 */
export function hiddenIntervals(session: Session, end: number): [number, number][] {
  const ranges: [number, number][] = []
  let hiddenSince: number | null = null
  for (const change of session.visibility) {
    if (!change.visible && hiddenSince === null) hiddenSince = change.wall
    if (change.visible && hiddenSince !== null) {
      ranges.push([hiddenSince, change.wall])
      hiddenSince = null
    }
  }
  if (hiddenSince !== null) ranges.push([hiddenSince, end])
  return ranges
}

/**
 * いくつかの区間をまとめて要約する。
 *
 * 音のかたまりは、音の時計（startedAt + seq × 0.5秒）がどの区間に入るかで数える。
 * 画面オフの間に音は取れていて、画面をつけたときにまとめて届いた場合も、ここで「届いた」に数え、
 * 遅れ（maxLagSec）が大きく出る
 */
function summarizePeriod(session: Session, ranges: [number, number][]): PeriodSummary {
  // 区間は「始まりを含み、終わりを含まない」。境目ちょうどの記録を、隣の区間と二重に数えない
  const inRanges = (wall: number) => ranges.some(([from, to]) => wall >= from && wall < to)
  const durationMs = ranges.reduce((sum, [from, to]) => sum + (to - from), 0)
  const durationSec = durationMs / 1000

  const audioTime = (b: BlockRecord) => session.startedAt + (b.seq + 1) * BLOCK_SEC * 1000
  const blocks = session.blocks.filter((b) => inRanges(audioTime(b)))
  const motionEvents = blocks.reduce((sum, b) => sum + b.motion, 0)

  return {
    durationSec,
    audioBlocks: blocks.length,
    audioCoverage: durationSec > 0 ? Math.min(1, blocks.length / (durationSec / BLOCK_SEC)) : 0,
    maxLagSec: Math.max(0, ...blocks.map((b) => (b.wall - audioTime(b)) / 1000)),
    maxAudioGapSec: maxGapSec(
      blocks.map((b) => audioTime(b)),
      ranges,
    ),
    motionRateHz: durationSec > 0 ? motionEvents / durationSec : 0,
    maxMotionGapSec: maxGapSec(
      blocks.filter((b) => b.motion > 0).map((b) => audioTime(b)),
      ranges,
    ),
    ticks: session.ticks.filter(inRanges).length,
  }
}

/**
 * 区間の中で、出来事が1つもなかったいちばん長い時間（秒）。
 * 区間の始まり・終わりと、出来事の時刻のあいだの間隔をすべて調べる
 */
function maxGapSec(times: number[], ranges: [number, number][]): number {
  let max = 0
  for (const [from, to] of ranges) {
    const inside = times.filter((t) => t >= from && t < to).toSorted((a, b) => a - b)
    const points = [from, ...inside, to]
    for (let i = 1; i < points.length; i++) max = Math.max(max, (points[i] - points[i - 1]) / 1000)
  }
  return max
}

/** 要約を、画面に出し、コピーして Issue に貼れる文字にする */
export function formatSummary(summary: SessionSummary): string {
  const line = (label: string, p: PeriodSummary) =>
    [
      `${label}：${p.durationSec.toFixed(0)}秒`,
      `音 ${p.audioBlocks}件（${(p.audioCoverage * 100).toFixed(1)}%）`,
      `音の最大の途切れ ${p.maxAudioGapSec.toFixed(1)}秒`,
      `最大の遅れ ${p.maxLagSec.toFixed(1)}秒`,
      `加速度 ${p.motionRateHz.toFixed(1)}回/秒`,
      `加速度の最大の途切れ ${p.maxMotionGapSec.toFixed(1)}秒`,
      `タイマー ${p.ticks}回`,
    ].join('、')
  return [
    `方法：${summary.mode}（AudioContext が止められた回数：${summary.audioSuspensions}）`,
    line('全体', summary.total),
    summary.hidden ? line('画面オフの間', summary.hidden) : '画面オフの時間なし',
  ].join('\n')
}
