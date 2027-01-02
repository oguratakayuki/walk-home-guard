/**
 * 解析ビューに出す日本語の名前と説明。
 *
 * `Record<ScenarioName, ...>` は「ScenarioName のすべての値をキーに持つオブジェクト」の型。
 * synthetic.ts にシナリオを足して、ここに書き忘れると、型チェック（npm run build）で失敗する。
 * Ruby なら、キーの抜けをテストで確かめるところを、型で約束している。
 */
import type { Activity } from '../../core/motionActivity.ts'
import { type EventMark, parseLabelName, type Placement, type TestScene, type TransportSegment } from '../../sensors/recordingLabels.ts'
import type { ScenarioName } from '../../sensors/synthetic.ts'

export const SCENARIO_LABELS: Record<ScenarioName, { title: string; expect: string }> = {
  normalWalk: { title: '普通に歩くだけ', expect: 'ずっと Lv.0（誤検知の確認）' },
  suddenRunAndScream: { title: '急に走り出し、叫び声（70秒〜）', expect: 'Lv.2 まで上がる' },
  hornWhileWalking: { title: '歩いている途中でクラクション（70秒〜）', expect: '音だけなので Lv.1 止まり' },
  quietRun: { title: '静かに走り出す（70秒〜）', expect: '動きだけなので Lv.1 止まり' },
  stopAtSignal: { title: '信号で 40秒立ち止まる（70秒〜）', expect: '上がらない' },
  longWaitThenWalk: { title: '駅で 4分待ってから歩く', expect: '歩き出しても上がらない' },
  trainRide: { title: '電車に乗る', expect: '乗っている間は上がらない' },
  busRide: { title: 'バスに乗る', expect: '乗っている間は上がらない' },
  busWaitAndRide: { title: 'バスを待って乗る（位置の速さつき）', expect: '待っている間は乗り物の中にならず、乗っている間は上がらない' },
  switchHolding: { title: '手 → ポケット → 手 → ポケットと持ち替えて歩く', expect: '初めての持ち替えで Lv.1 が約45秒。Lv.2 にはならない' },
  swingWalk: { title: '手に持って腕を振って歩く（70秒〜、位置の速さつき）', expect: 'もみ合いにせず「歩く」。持ち替えの Lv.1 のあと Lv.0 に戻る' },
  grabbedAfterStop: { title: '立ち止まったところをつかまれ、叫ぶ', expect: 'Lv.2 まで上がる' },
  swingWalkThenLoud: { title: '腕を振って歩き出した直後に、大きな声（位置の速さつき）', expect: 'Lv.1 止まり。Lv.2 にしない' },
  grabbedWhileWalking: { title: '歩いている途中でつかまれ、叫ぶ（速さは歩く速さのまま）', expect: 'Lv.2 まで上がる' },
  silentStruggle: { title: '立ち止まったところを、声を出さずにもみ合う', expect: 'Lv.1 以上（見逃さない）' },
  deskBump: { title: '机に置いたスマホに、物が当たる', expect: '置いてあるので上げない（Lv.0 のまま）' },
}

/** 特徴量の名前（featureVector.ts の FEATURES の name）→ 画面の名前と単位 */
export const FEATURE_LABELS: Record<string, { title: string; unit: string }> = {
  snrDb: { title: '音の大きさ（静かなときとの差）', unit: 'dB' },
  centroidHz: { title: '音の高さの重心', unit: 'Hz' },
  highRatio: { title: '高い音（2kHz 以上）の割合', unit: '' },
  fluxDb: { title: '音の急な増え方', unit: 'dB' },
  accelStd: { title: '揺れの大きさ', unit: 'm/s²' },
  jerkMax: { title: '揺れの急な変化', unit: 'm/s³' },
  stepHz: { title: '歩行のリズム', unit: '歩/秒' },
  gyroMean: { title: '回転の速さ', unit: '度/秒' },
  pitchChangeDeg: { title: '傾きの変化', unit: '度' },
}

export const ACTIVITY_LABELS: Record<Activity, string> = {
  walk: '歩く',
  run: '走る',
  still: '揺れない',
  smallShake: '小さな揺れ',
  largeShake: '大きな揺れ',
}

/** 記録モード（#21）の区間の名前 */
export const TRANSPORT_SEGMENT_LABELS: Record<TransportSegment, string> = {
  foot: '徒歩',
  wait: '待つ',
  bus: 'バス',
  train: '電車',
  subway: '地下鉄',
  car: '車',
  bicycle: '自転車',
}

/** 記録モード（#21）の印の名前 */
export const EVENT_MARK_LABELS: Record<EventMark, string> = {
  signal_stop: '信号で停止',
  talked_to: '声をかけられた',
  chat: '立ち話',
  ran: '走った',
  underground_in: '地下に入る',
  underground_out: '地下から出る',
}

/** 記録モードのテストの場面の名前（#183） */
export const TEST_SCENE_LABELS: Record<TestScene, string> = {
  scuffle_arm: 'もみ合い：腕を引かれる',
  scuffle_bag: 'もみ合い：バッグを引き合う',
  scuffle_push: 'もみ合い：押される',
  approach_stop: '後ろから近づいて止まる',
  approach_pass: '後ろから来て追い越す',
}

/** スマホの置き場所の名前 */
export const PLACEMENT_LABELS: Record<Placement, string> = {
  pocket: 'ポケット',
  hand: '手',
  bag: 'バッグ',
}

/** ラベルの name（transport:bus など）を、画面の名前にする。記録モードのラベルでなければ、そのまま */
export function labelTitle(name: string): string {
  const parsed = parseLabelName(name)
  if (parsed === null) return name
  // 'segment' in parsed で、区間か印か場面かを見分ける（型も絞り込まれる）
  if ('segment' in parsed) return TRANSPORT_SEGMENT_LABELS[parsed.segment]
  if ('mark' in parsed) return EVENT_MARK_LABELS[parsed.mark]
  return `${TEST_SCENE_LABELS[parsed.scene]}（${PLACEMENT_LABELS[parsed.placement]}）`
}
