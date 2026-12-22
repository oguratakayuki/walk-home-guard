/**
 * 記録モード（#21）で、記録中に付けるラベル。ボタンを押した時刻から、区間と印を作る。
 *
 * - **区間**（移動の手段）：「徒歩」「待つ」「バス」「電車」「車」「自転車」。どれかを押すと、前の区間をその時刻で閉じ、
 *   新しい区間を始める。普段の行動の登録（#57）の「移動の区切りと手段」と同じ形（ADR-006 の ③）にして、
 *   あとから区間を直す画面（#57）でも、そのまま使えるようにする
 * - **印**（その場で起きたこと）：「信号で停止」「声をかけられた」「立ち話」「走った」。始まりと終わりが同じ時刻のラベル
 *
 * 書き出しは、正解ラベルと同じ CSV（`name,startSec,endSec`。recordingFiles.ts）。name は、CSV で困らないよう
 * 英字の ID にする（`transport:bus`・`event:signal_stop`）。画面の文字は ui/analysis/labels.ts。
 */
import type { Label } from './SensorSource.ts'

/** 移動の手段の区間 */
export const TRANSPORT_SEGMENTS = ['foot', 'wait', 'bus', 'train', 'car', 'bicycle'] as const
/** その場で起きたことの印 */
export const EVENT_MARKS = ['signal_stop', 'talked_to', 'chat', 'ran'] as const

// `(typeof X)[number]` は、配列の要素の型（'foot' | 'wait' | …）。Ruby なら定数の配列の include? で確かめるところを、型で約束する
export type TransportSegment = (typeof TRANSPORT_SEGMENTS)[number]
export type EventMark = (typeof EVENT_MARKS)[number]

const SEGMENT_PREFIX = 'transport:'
const MARK_PREFIX = 'event:'

/** ラベルの name を、区間か印かに分けて読む。どちらでもなければ null（ほかの用途の正解ラベル） */
export function parseLabelName(name: string): { segment: TransportSegment } | { mark: EventMark } | null {
  const segment = TRANSPORT_SEGMENTS.find((s) => name === SEGMENT_PREFIX + s)
  if (segment) return { segment }
  const mark = EVENT_MARKS.find((m) => name === MARK_PREFIX + m)
  return mark ? { mark } : null
}

/** 記録中に押されたボタンから、区間と印を作る */
export class LabelTimeline {
  /** 閉じた区間と、印（押された順） */
  private readonly done: Label[] = []
  /** 今の区間。まだなければ null */
  private open: { segment: TransportSegment; startSec: number } | null = null

  /** 今の区間の手段。まだなければ null */
  get current(): TransportSegment | null {
    return this.open?.segment ?? null
  }

  /** 区間のボタン：前の区間を t で閉じ、新しい区間を始める。今と同じ手段なら何もしない（押し直し） */
  switchTo(segment: TransportSegment, t: number): void {
    if (this.open?.segment === segment) return
    this.close(t)
    this.open = { segment, startSec: t }
  }

  /** 印のボタン */
  mark(mark: EventMark, t: number): void {
    this.done.push({ name: MARK_PREFIX + mark, startSec: t, endSec: t })
  }

  /** 今の区間を t で閉じる（記録を止めたとき）。区間がなければ何もしない */
  close(t: number): void {
    if (this.open === null) return
    // 押した直後に別の手段を押したなど、長さ 0 の区間は残さない
    if (t > this.open.startSec) this.done.push({ name: SEGMENT_PREFIX + this.open.segment, startSec: this.open.startSec, endSec: t })
    this.open = null
  }

  /** ここまでのラベル（始まりの順）。今の区間は、nowSec までとして含める */
  labels(nowSec: number): Label[] {
    const all = [...this.done]
    if (this.open !== null && nowSec > this.open.startSec) {
      all.push({ name: SEGMENT_PREFIX + this.open.segment, startSec: this.open.startSec, endSec: nowSec })
    }
    return all.toSorted((a, b) => a.startSec - b.startSec)
  }
}
