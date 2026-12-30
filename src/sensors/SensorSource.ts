/**
 * 入力の共通の形（SensorSource）。
 *
 * マイク・加速度センサー・録音の再生・合成データ・将来の BLE センサーは、どれもこの形で
 * イベントを流す。受け取る側（特徴量の計算）は、入力が何かを気にしなくてよい。
 * Ruby でいえば、同じメソッド（start / stop）を持つクラスを差し替えるダックタイピングを、
 * 型で約束したもの。
 */
import type { AudioFeatures } from '../core/audioFeatures.ts'
import type { HandlingSample } from '../core/handling.ts'
import type { ProximitySample } from '../core/proximity.ts'
import type { GnssSample, MotionSample, PositionSample, PressureSample, SpeedSample } from '../core/signals.ts'

/** 音のかたまり。マイクからは一定の長さ（例：1024 サンプル）ずつ届く */
export interface AudioChunk {
  kind: 'audio'
  /** かたまりの先頭のサンプルの時刻（秒） */
  t: number
  sampleRate: number
  /** -1〜1 の値。Float32Array は数値だけを詰めた配列で、普通の配列より軽い */
  samples: Float32Array
}

export interface MotionEvent extends MotionSample {
  kind: 'motion'
}

/**
 * 移動の速さ（GPS が直接はかった値。#82）。1秒ごとくらいに届く。緯度経度は持たない（ADR-003 の ①）
 */
export interface SpeedEvent extends SpeedSample {
  kind: 'speed'
}

/**
 * スマホの操作の知らせ（#103）：画面へのタッチ・このアプリが前に出た（visible）・裏に回った（hidden。画面を消したときも）。
 * 操作中かは、記録・解析ビューに残す（core/handling.ts）。Lv.2 の「動き」から傾きの変化を外すのは、#113 からいつも
 */
export interface HandlingEvent extends HandlingSample {
  kind: 'handling'
}

/**
 * 求め済みの音の特徴量（0.5秒分）。記録モード（#21）の記録を再生するときだけ流れる（生の音を残さないため）。
 * t は特徴量のまとまりの終わりの時刻
 */
export interface AudioFeaturesEvent {
  kind: 'audioFeatures'
  t: number
  features: AudioFeatures
}

/**
 * 入力が生きていることの知らせ。一定の間隔で流す。
 * 外部の BLE センサーで、接続が途切れたこと（知らせが来なくなったこと）を検知するために使う。
 */
export interface HeartbeatEvent {
  kind: 'heartbeat'
  t: number
}

/**
 * 入力から流れてくるイベント。
 *
 * `kind` の値で種類を見分ける「判別可能なユニオン型」。
 * `if (event.kind === 'audio')` と書くと、その中では TypeScript が event を AudioChunk として扱い、
 * event.samples を使えるようになる（型の絞り込み）。Ruby の case/in のパターンマッチに近い。
 */
/**
 * 接近センサーの知らせ（#37・ADR-009）。外付けのセンサー（今は SwitchBot 人感センサーPro）が、後ろの人を検知しているか。
 * いつも届くとは限らない。届かない間は、core/proximity.ts の proximityAt が「分からない」とする
 */
export interface ProximityEvent extends ProximitySample {
  kind: 'proximity'
}

/**
 * 位置（緯度経度）の知らせ（#185）。**記録モードだけ**で流す（DeviceSource の recordPosition）。見守りでは流さない（ADR-003 の追記）
 */
export interface PositionEvent extends PositionSample {
  kind: 'position'
}

/** 気圧の知らせ（#185）。アプリ版（Android のコード）だけ。1秒に 1回 */
export interface PressureEvent extends PressureSample {
  kind: 'pressure'
}

/** 衛星の受かり方の知らせ（#185）。アプリ版だけ。位置を求めている間、1秒に 1回 */
export interface GnssEvent extends GnssSample {
  kind: 'gnss'
}

export type SensorEvent =
  | AudioChunk
  | AudioFeaturesEvent
  | MotionEvent
  | SpeedEvent
  | HandlingEvent
  | ProximityEvent
  | PositionEvent
  | PressureEvent
  | GnssEvent
  | HeartbeatEvent

export type SensorListener = (event: SensorEvent) => void

export interface SensorSource {
  /** 画面やログに出す名前（例：'synthetic:suddenRunAndScream'） */
  readonly name: string
  /**
   * 計測（再生）を始める。イベントは時刻の順に listener へ渡す。
   * 戻り値の Promise は、入力が終わったとき（再生の終わり・stop() の呼び出し）に完了する。
   */
  start(listener: SensorListener): Promise<void>
  /** 計測（再生）を止める。何度呼んでもよい */
  stop(): void
}

/** 異常の区間の正解ラベル。評価（反応の速さ・見逃し）に使う */
export interface Label {
  name: string
  startSec: number
  endSec: number
}

/**
 * 録った（または合成した）データ一式。
 *
 * 合成データ（synthetic.ts）も、将来の録音ファイル（WAV ＋ CSV）も、この形にそろえる。
 * 再生は PlaybackSource が共通で受け持つ。
 */
export interface Recording {
  durationSec: number
  sampleRate: number
  /** 生の音。記録モードで生の音を残さなかったときは空（長さ 0）で、audioFeatures を使う */
  audio: Float32Array
  /** 求め済みの音の特徴量（#21）。あれば、生の音の代わりにこれを流す */
  audioFeatures?: AudioFeatures[]
  motion: MotionSample[]
  /** 移動の速さ（#82）。ないときは、位置が取れなかった場合と同じに扱う（動きだけで判定する） */
  speed?: SpeedSample[]
  /** スマホの操作の知らせ（#103）。ないとき（#103 より前の記録・合成データ）は、操作していないとみなす */
  handling?: HandlingSample[]
  /** 接近センサーの知らせ（#37）。ないとき（#37 より前の記録・センサーを使わなかった記録）は、ずっと「分からない」 */
  proximity?: ProximitySample[]
  /** 位置（緯度経度。#185）。記録モードの #185 より前の記録・合成データにはない */
  position?: PositionSample[]
  /** 気圧（#185）。端末に気圧のセンサーがない・ブラウザ版の記録にはない */
  pressure?: PressureSample[]
  /** 衛星の受かり方（#185） */
  gnss?: GnssSample[]
  labels: Label[]
}
