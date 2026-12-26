/**
 * 【開発用】compare-recordings.ts だけが使う。アプリには入らない。
 *
 * 記録を流した結果（0.5秒ごとの警戒レベル）を、比べやすい数字にまとめる（#115）。
 * 読み込み・パイプラインに流すのは compare-recordings.ts。ここは計算だけで、ファイルも画面も触らない（テストできるように）。
 *
 * #91・#103・#113 のたびに、記録ごとの Lv.2 の回数・秒数・区間を、手元のスクリプトで数え直していた。
 * 数え方（まとまりのつなぎ方・ラベルの割り当て）がそのたびに少しずつ違うと、前後で比べられないので、ここで1つに決める。
 */
import type { HandlingSample } from '../../src/core/handling.ts'
import { parseLabelName } from '../../src/sensors/recordingLabels.ts'
import type { Label } from '../../src/sensors/SensorSource.ts'
import { labelTitle } from '../../src/ui/analysis/labels.ts'

/** 判定の周期（秒）。src/core/pipeline.ts の BLOCK_SEC と同じ。1回の判定を、この秒数として数える */
export const TICK_SEC = 0.5

/** 間がこの秒数以内なら、同じまとまり（1回）とみなす。一瞬 Lv.1 に下がっても、PM から見れば同じ1回の警告なので */
export const MERGE_GAP_SEC = 10

/** まとめるのに要る、1回の判定の値。PipelineTick の一部（level はキャリブレーションの間 null） */
export interface LevelTick {
  t: number
  level: number | null
}

/** 警戒レベルが続いた区間（1回の警告） */
export interface Episode {
  startSec: number
  endSec: number
  /** その区間の中で、レベルが条件を満たしていた秒数 */
  sec: number
  /** 区間の始まりのラベル（徒歩・待つ・電車 など） */
  label: string
}

/** ラベルごとの内訳 */
export interface LabelBreakdown {
  label: string
  /** ラベルの区間の長さ（秒）。ラベルの外は、判定の数から求める */
  sec: number
  lv1PlusSec: number
  lv2Sec: number
}

export interface RecordingSummary {
  /** キャリブレーションが終わった時刻（秒）。終わらなければ null */
  calibratedAtSec: number | null
  lv1PlusSec: number
  lv2Sec: number
  lv2Episodes: Episode[]
  byLabel: LabelBreakdown[]
}

/** ラベルがないところの名前 */
export const NO_LABEL = '-'

/**
 * 時刻 t の区間のラベルの、画面の名前（徒歩・待つ・電車 など。解析ビューと同じ）。
 * 区間（transport:）のラベルだけを見る。印（信号で停止 など）は一瞬なので、内訳の行にしない
 */
export function labelAt(labels: readonly Label[], t: number): string {
  const found = labels.find((l) => l.startSec <= t && t < l.endSec && isSegment(l.name))
  return found ? labelTitle(found.name) : NO_LABEL
}

/** 区間のラベルか（印ではないか）。'segment' in で、parseLabelName の結果が区間か印かを見分ける */
function isSegment(name: string): boolean {
  const parsed = parseLabelName(name)
  return parsed !== null && 'segment' in parsed
}

/**
 * 条件を満たす判定を、間が MERGE_GAP_SEC 以内ならつないで、区間にする。
 * Ruby なら ticks.select { ... }.slice_when { |a, b| b.t - a.t > MERGE_GAP_SEC } に近い
 */
export function episodes(ticks: readonly LevelTick[], minLevel: number, labels: readonly Label[]): Episode[] {
  const result: Episode[] = []
  for (const tick of ticks) {
    if ((tick.level ?? 0) < minLevel) continue
    const last = result.at(-1)
    if (last && tick.t - last.endSec <= MERGE_GAP_SEC) {
      last.endSec = tick.t
      last.sec += TICK_SEC
    } else {
      result.push({ startSec: tick.t, endSec: tick.t, sec: TICK_SEC, label: labelAt(labels, tick.t) })
    }
  }
  return result
}

/** 記録1本の結果をまとめる */
export function summarize(ticks: readonly LevelTick[], labels: readonly Label[]): RecordingSummary {
  const secAtLeast = (xs: readonly LevelTick[], n: number) => xs.filter((x) => (x.level ?? 0) >= n).length * TICK_SEC
  // ラベルの名前ごとに判定を分ける（Ruby の group_by）。同じ名前のラベルが何回出ても、1行にまとめる
  const groups = new Map<string, LevelTick[]>()
  for (const tick of ticks) {
    const name = labelAt(labels, tick.t)
    groups.set(name, [...(groups.get(name) ?? []), tick])
  }
  const byLabel = [...groups].map(([label, xs]) => ({
    label,
    sec: xs.length * TICK_SEC,
    lv1PlusSec: secAtLeast(xs, 1),
    lv2Sec: secAtLeast(xs, 2),
  }))
  return {
    calibratedAtSec: ticks.find((x) => x.level !== null)?.t ?? null,
    lv1PlusSec: secAtLeast(ticks, 1),
    lv2Sec: secAtLeast(ticks, 2),
    lv2Episodes: episodes(ticks, 2, labels),
    byLabel,
  }
}

/** 画面をつけたあと、消したとみなすまでの秒数（#103 で使った近似） */
export const APPROX_VISIBLE_SEC = 3

/**
 * handling.csv がない記録（#103 より前）で、スマホを触った時刻を近似する。
 * ラベルのボタンを押した時刻と、記録の終わり（止めるボタン）を「触った」とみなし、そのとき画面をつけて、3秒後に消したとする
 */
export function approximateHandling(labels: readonly Label[], durationSec: number): HandlingSample[] {
  // Set で同じ時刻を1つにする（Ruby の uniq）
  const touches = [...new Set([...labels.map((l) => l.startSec), durationSec])].sort((a, b) => a - b)
  return touches
    .flatMap((t): HandlingSample[] => [
      { t, action: 'visible' },
      { t, action: 'touch' },
      { t: t + APPROX_VISIBLE_SEC, action: 'hidden' },
    ])
    .sort((a, b) => a.t - b.t)
}

/** 秒を、小数1桁までの文字列にする（0.5秒きざみなので、それで足りる） */
const sec = (s: number) => `${Number(s.toFixed(1))}秒`

/** まとめを、ターミナルに出す行にする。before を渡すと、今（before）との差も出す */
export function formatSummary(name: string, summary: RecordingSummary, before?: RecordingSummary): string[] {
  const diff = (now: number, was: number | undefined) => (was === undefined || was === now ? '' : `（今 ${sec(was)}）`)
  const lines = [
    `■ ${name}　キャリブレーションの終わり ${summary.calibratedAtSec === null ? 'なし' : sec(summary.calibratedAtSec)}`,
    `  Lv.2：${summary.lv2Episodes.length}回・${sec(summary.lv2Sec)}${diff(summary.lv2Sec, before?.lv2Sec)}　Lv.1 以上：${sec(summary.lv1PlusSec)}${diff(summary.lv1PlusSec, before?.lv1PlusSec)}`,
  ]
  for (const e of summary.lv2Episodes) {
    lines.push(`    Lv.2 ${e.startSec.toFixed(0)}〜${e.endSec.toFixed(0)}秒（${sec(e.sec)}、${e.label}）`)
  }
  for (const b of summary.byLabel) {
    const was = before?.byLabel.find((x) => x.label === b.label)
    lines.push(`  ${b.label.padEnd(3, '　')} ${sec(b.sec).padStart(8)}　Lv.2 ${sec(b.lv2Sec)}${diff(b.lv2Sec, was?.lv2Sec)}　Lv.1 以上 ${sec(b.lv1PlusSec)}${diff(b.lv1PlusSec, was?.lv1PlusSec)}`)
  }
  return lines
}
