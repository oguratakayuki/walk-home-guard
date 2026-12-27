/**
 * 解析ビューに出すものを、0.5秒ごとの判定の結果（PipelineTick）から組み立てる。
 *
 * - グラフの系列：異常スコア・ならしたスコア・音と動きのまとまりごとのスコア・警戒レベル・特徴量と z スコア
 * - イベント履歴：キャリブレーションの終わり・レベルの変化・乗り物の乗り降り・警戒を休む／再開する・正解の区間
 * - 正解の区間ごとの反応：区間が始まってから、何秒で Lv.1・Lv.2 になったか
 *
 * React にもブラウザにも依存しない純粋な関数だけを置き、tests/unit/timeline.test.ts と
 * tests/integration/analysis-view.test.ts で確かめる。
 */
import { ALERT_DEFAULTS, type AlertLevel, MAX_LOG_RATIO, MIN_LOG_RATIO } from '../../core/alertLevel.ts'
import type { PipelineTick } from '../../core/pipeline.ts'
import type { Label } from '../../sensors/SensorSource.ts'
import type { Point } from './chartGeometry.ts'

/**
 * スコアのグラフの縦軸は log10(d² / 閾値)。0 が閾値ちょうど、1 が閾値の 10倍。
 * 警戒レベルの状態機械と同じ範囲で切り詰める（グラフに見えている値が、判定に使われた値になるように）
 */
export const SCORE_RANGE: readonly [number, number] = [MIN_LOG_RATIO, MAX_LOG_RATIO]

/** スコアのグラフに引く横線（状態機械の既定の倍率を対数にしたもの） */
export const SCORE_LINES = [
  { value: Math.log10(ALERT_DEFAULTS.lv1Ratio), label: 'Lv.1（閾値）' },
  { value: Math.log10(ALERT_DEFAULTS.lv2Ratio), label: `Lv.2（閾値の${ALERT_DEFAULTS.lv2Ratio}倍）` },
  { value: Math.log10(ALERT_DEFAULTS.downRatio), label: `下げる（閾値の${ALERT_DEFAULTS.downRatio}倍）` },
] as const

/** d² を、閾値に対する比の対数にする（グラフの縦軸の単位）。キャリブレーション中は値なし */
export function logRatio(d2: number, threshold: number, calibrating: boolean): number | null {
  if (calibrating) return null
  return Math.min(MAX_LOG_RATIO, Math.max(MIN_LOG_RATIO, Math.log10(d2 / threshold)))
}

/** スコアのグラフの系列 */
export interface ScoreSeries {
  /** 全体の d²（9つの特徴量をまとめて、相関も考えて求めたもの） */
  raw: Point[]
  /** 状態機械がならした値（これが閾値の線を続けて超えるとレベルが上がる） */
  smoothed: Point[]
  /**
   * 音・動きのまとまりの d²（Lv.2 の「音と動きの両方」の判定に使うもの）。
   * 状態機械の既定（音は大きさと急な変化だけ #120、動きは傾きなし #113）と同じまとまりを描く
   */
  audio: Point[]
  motion: Point[]
}

export function scoreSeries(ticks: readonly PipelineTick[]): ScoreSeries {
  const group = (tick: PipelineTick, name: string): Point => {
    const g = tick.anomaly.groups.find((x) => x.name === name)
    return { t: tick.t, v: g ? logRatio(g.d2, g.threshold, tick.anomaly.calibrating) : null }
  }
  // `(tick) => ({ ... })` と丸かっこで囲むと、アロー関数が「オブジェクトを返す」と読まれる（{ だけだと関数の本体になる）
  return {
    raw: ticks.map((tick) => ({ t: tick.t, v: logRatio(tick.anomaly.d2, tick.anomaly.threshold, tick.anomaly.calibrating) })),
    smoothed: ticks.map((tick) => ({ t: tick.t, v: tick.alert.level === null ? null : tick.alert.smoothed })),
    audio: ticks.map((tick) => group(tick, ALERT_DEFAULTS.audioGroup)),
    motion: ticks.map((tick) => group(tick, ALERT_DEFAULTS.motionGroup)),
  }
}

/** 警戒レベルの系列。キャリブレーション中は値なし */
export function levelSeries(ticks: readonly PipelineTick[]): Point[] {
  return ticks.map((tick) => ({ t: tick.t, v: tick.alert.level }))
}

/** 特徴量 index 番目の、生の値と z スコアの系列（index は featureVector.ts の FEATURES の順） */
export function featureSeries(ticks: readonly PipelineTick[], index: number): { value: Point[]; z: Point[] } {
  return {
    value: ticks.map((tick) => ({ t: tick.t, v: tick.x[index] })),
    z: ticks.map((tick) => ({ t: tick.t, v: tick.anomaly.calibrating ? null : tick.anomaly.z[index] })),
  }
}

/**
 * イベント履歴の1行。
 * `kind` の値で種類を見分ける（判別可能なユニオン型）。`if (e.kind === 'level')` の中では e.from・e.to が使える
 */
export type TimelineEvent =
  | { t: number; kind: 'calibrated' }
  | { t: number; kind: 'level'; from: AlertLevel; to: AlertLevel }
  | { t: number; kind: 'vehicle'; inVehicle: boolean }
  | { t: number; kind: 'gate'; gated: boolean }
  | { t: number; kind: 'handling'; handling: boolean }
  | { t: number; kind: 'label'; name: string; endSec: number }

/**
 * イベント履歴を、時刻の順に返す。前の 0.5秒から変わったところだけを拾う。
 * 同じ時刻のイベントは、正解の区間 → キャリブレーション → 乗り物 → 休む／再開 → 操作 → レベル の順に並べる（原因 → 結果の順）
 */
export function buildEvents(ticks: readonly PipelineTick[], labels: readonly Label[]): TimelineEvent[] {
  const events: TimelineEvent[] = labels.map((l) => ({ t: l.startSec, kind: 'label', name: l.name, endSec: l.endSec }))
  let previous: PipelineTick | undefined
  for (const tick of ticks) {
    const level = tick.alert.level
    const before = previous?.alert.level ?? null // `?.` は Ruby の &.（previous が undefined なら undefined）
    if (level !== null && before === null) {
      events.push({ t: tick.t, kind: 'calibrated' })
    } else if (level !== null && before !== null && level !== before) {
      events.push({ t: tick.t, kind: 'level', from: before, to: level })
    }
    const inVehicle = tick.transport.mode === 'vehicle'
    if (inVehicle !== (previous?.transport.mode === 'vehicle')) {
      events.push({ t: tick.t, kind: 'vehicle', inVehicle })
    }
    // キャリブレーション中は休む／再開を出さない（まだ警戒していないので）。
    // 前がキャリブレーション中なら「休んでいなかった」とみなし、終わった時点で休んでいれば「休む」を出す
    const wasGated = before !== null && (previous?.alert.gated ?? false)
    if (level !== null && tick.alert.gated !== wasGated) {
      events.push({ t: tick.t, kind: 'gate', gated: tick.alert.gated })
    }
    // スマホの操作（#103）：操作し始めた・やめたところ。最初の判定の前は「操作していない」とみなす
    if (tick.alert.handling !== (previous?.alert.handling ?? false)) {
      events.push({ t: tick.t, kind: 'handling', handling: tick.alert.handling })
    }
    previous = tick
  }
  const order: Record<TimelineEvent['kind'], number> = { label: 0, calibrated: 1, vehicle: 2, gate: 3, handling: 4, level: 5 }
  // 時刻 → 種類の順に並べる。Ruby の sort_by { |e| [e.t, ORDER[e.kind]] }
  return events.sort((a, b) => a.t - b.t || order[a.kind] - order[b.kind])
}

/** イベントを、画面に出す1行の文にする */
export function describeEvent(e: TimelineEvent): string {
  // switch で kind を見ると、それぞれの case の中で e の型が絞り込まれる
  switch (e.kind) {
    case 'calibrated':
      return 'キャリブレーション終了（普段の状態を覚えた）。Lv.0 で見守り開始'
    case 'level':
      return `Lv.${e.from} → Lv.${e.to}（${e.to > e.from ? '上がった' : '下がった'}）`
    case 'vehicle':
      return e.inVehicle ? '乗り物の中とみなした' : '乗り物から降りたとみなした'
    case 'gate':
      return e.gated ? '歩いて移動していないので、レベルを上げるのを休む' : 'レベルを上げるのを再開'
    case 'handling':
      return e.handling ? 'スマホを操作中とみなした' : 'スマホの操作が終わったとみなした'
    case 'label':
      return `正解の区間「${e.name}」が始まる（${e.t}〜${e.endSec}秒）`
  }
}

/** 正解の区間ごとの反応。届かなかったレベルは null */
export interface LabelReaction {
  label: Label
  /** 区間が始まってから Lv.1 以上・Lv.2 になるまでの秒数 */
  lv1DelaySec: number | null
  lv2DelaySec: number | null
}

/**
 * 正解の区間ごとに、区間が始まってから区間の終わりまでに、Lv.1 以上・Lv.2 になるまでの秒数を求める。
 * 反応の速さ（docs/05-math.md の 5）を、画面で一目で見るため
 */
export function labelReactions(ticks: readonly PipelineTick[], labels: readonly Label[]): LabelReaction[] {
  return labels.map((label) => {
    const inside = ticks.filter((tick) => tick.t >= label.startSec && tick.t <= label.endSec)
    const first = (min: AlertLevel) => inside.find((tick) => (tick.alert.level ?? 0) >= min)
    const delay = (tick: PipelineTick | undefined) => (tick ? tick.t - label.startSec : null)
    return { label, lv1DelaySec: delay(first(1)), lv2DelaySec: delay(first(2)) }
  })
}
