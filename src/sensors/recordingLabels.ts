/**
 * 記録モード（#21）で、記録中に付けるラベル。ボタンを押した時刻から、区間と印を作る。
 *
 * - **区間**（移動の手段）：「徒歩」「待つ」「バス」「電車」「地下鉄」「車」「自転車」。どれかを押すと、前の区間をその時刻で閉じ、
 *   新しい区間を始める。普段の行動の登録（#57）の「移動の区切りと手段」と同じ形（ADR-006 の ③）にして、
 *   あとから区間を直す画面（#57）でも、そのまま使えるようにする
 * - **印**（その場で起きたこと）：「信号で停止」「声をかけられた」「立ち話」「走った」「地下に入る」「地下から出る」。
 *   始まりと終わりが同じ時刻のラベル。地下に入る・出るは、地下の判定（#186）の正解にする
 * - **テストの場面**（#183）：友人に頼む、もみ合い・後ろからの接近のテスト。長さを先に決めた区間で、スマホの置き場所も持つ
 *   - 押してから COUNTDOWN_SEC 秒あとに始まり、決めた長さで終わる。押す揺れと、スマホをしまう揺れを、場面の外にするため
 *   - 時刻は、押した時刻から計算する。画面が消えて音が遅れても、ラベルはずれない
 *   - name は `scene:<場面>:<置き場所>`（例：`scene:scuffle_bag:pocket`）
 *
 * 書き出しは、正解ラベルと同じ CSV（`name,startSec,endSec`。recordingFiles.ts）。name は、CSV で困らないよう
 * 英字の ID にする（`transport:bus`・`event:signal_stop`）。画面の文字は ui/analysis/labels.ts。
 */
import type { Label } from './SensorSource.ts'

/** 移動の手段の区間 */
export const TRANSPORT_SEGMENTS = ['foot', 'wait', 'bus', 'train', 'subway', 'car', 'bicycle'] as const
/** その場で起きたことの印 */
export const EVENT_MARKS = ['signal_stop', 'talked_to', 'chat', 'ran', 'underground_in', 'underground_out'] as const
/** テストの場面（#183）。scuffle_ はもみ合い、approach_ は後ろからの接近 */
export const TEST_SCENES = ['scuffle_arm', 'scuffle_bag', 'scuffle_push', 'approach_stop', 'approach_pass'] as const
/** スマホの置き場所 */
export const PLACEMENTS = ['pocket', 'hand', 'bag'] as const
/** 場面の長さの選択肢（秒） */
export const SCENE_DURATIONS_SEC = [10, 20, 30] as const
/** 「始める」を押してから、場面が始まるまでの秒数（スマホをしまう時間） */
export const COUNTDOWN_SEC = 5

// `(typeof X)[number]` は、配列の要素の型（'foot' | 'wait' | …）。Ruby なら定数の配列の include? で確かめるところを、型で約束する
export type TransportSegment = (typeof TRANSPORT_SEGMENTS)[number]
export type EventMark = (typeof EVENT_MARKS)[number]
export type TestScene = (typeof TEST_SCENES)[number]
export type Placement = (typeof PLACEMENTS)[number]

/** 待っている（または進んでいる）テストの場面 */
export interface PendingScene {
  scene: TestScene
  placement: Placement
  startSec: number
  endSec: number
}

/** 場面がもみ合いか（scuffle_ で始まる） */
export function isScuffle(scene: TestScene): boolean {
  return scene.startsWith('scuffle_')
}

const SEGMENT_PREFIX = 'transport:'
const MARK_PREFIX = 'event:'
const SCENE_PREFIX = 'scene:'

export type ParsedLabel = { segment: TransportSegment } | { mark: EventMark } | { scene: TestScene; placement: Placement }

/** テストの場面のラベルの name */
export function sceneLabelName(scene: TestScene, placement: Placement): string {
  return `${SCENE_PREFIX}${scene}:${placement}`
}

/** ラベルの name を、区間・印・テストの場面に分けて読む。どれでもなければ null（ほかの用途の正解ラベル） */
export function parseLabelName(name: string): ParsedLabel | null {
  const segment = TRANSPORT_SEGMENTS.find((s) => name === SEGMENT_PREFIX + s)
  if (segment) return { segment }
  const mark = EVENT_MARKS.find((m) => name === MARK_PREFIX + m)
  if (mark) return { mark }
  // 'scene:scuffle_bag:pocket' を ':' で 3つに分ける（Ruby の name.split(':', 3)）
  const [prefix, sceneText, placementText] = name.split(':')
  if (prefix + ':' !== SCENE_PREFIX) return null
  const scene = TEST_SCENES.find((s) => s === sceneText)
  const placement = PLACEMENTS.find((p) => p === placementText)
  return scene && placement ? { scene, placement } : null
}

/** 記録中に押されたボタンから、区間と印を作る */
export class LabelTimeline {
  /** 閉じた区間と、印（押された順） */
  private readonly done: Label[] = []
  /** 今の区間。まだなければ null */
  private open: { segment: TransportSegment; startSec: number } | null = null
  /** 待っている・進んでいるテストの場面。終わりの時刻を過ぎたら、ラベルにする */
  private scene: PendingScene | null = null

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

  /** 今のテストの場面。なければ null。t を渡すと、その時刻までに終わった場面をラベルにしてから答える */
  pendingScene(t: number): PendingScene | null {
    this.settleScene(t)
    return this.scene
  }

  /**
   * テストの場面の「始める」（#183）。t は押した時刻。COUNTDOWN_SEC 秒あとから durationSec 秒を場面にする。
   * 前の場面が終わっていなければ、前の場面はやめる（ラベルを残さない）
   */
  beginScene(scene: TestScene, placement: Placement, durationSec: number, t: number): PendingScene {
    this.settleScene(t)
    const startSec = t + COUNTDOWN_SEC
    this.scene = { scene, placement, startSec, endSec: startSec + durationSec }
    return this.scene
  }

  /** テストの場面をやめる。終わる前なら、ラベルを残さない */
  cancelScene(t: number): void {
    this.settleScene(t)
    this.scene = null
  }

  /** 終わりの時刻を過ぎた場面を、ラベルにする */
  private settleScene(t: number): void {
    if (this.scene === null || t < this.scene.endSec) return
    const { scene, placement, startSec, endSec } = this.scene
    this.done.push({ name: sceneLabelName(scene, placement), startSec, endSec })
    this.scene = null
  }

  /** 今の区間を t で閉じる（記録を止めたとき）。区間がなければ何もしない。終わっていない場面は残さない */
  close(t: number): void {
    this.settleScene(t)
    this.scene = null
    if (this.open === null) return
    // 押した直後に別の手段を押したなど、長さ 0 の区間は残さない
    if (t > this.open.startSec) this.done.push({ name: SEGMENT_PREFIX + this.open.segment, startSec: this.open.startSec, endSec: t })
    this.open = null
  }

  /** ここまでのラベル（始まりの順）。今の区間は、nowSec までとして含める */
  labels(nowSec: number): Label[] {
    this.settleScene(nowSec)
    const all = [...this.done]
    if (this.open !== null && nowSec > this.open.startSec) {
      all.push({ name: SEGMENT_PREFIX + this.open.segment, startSec: this.open.startSec, endSec: nowSec })
    }
    return all.toSorted((a, b) => a.startSec - b.startSec)
  }
}
