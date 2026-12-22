/**
 * 解析ビューに出す日本語の名前と説明。
 *
 * `Record<ScenarioName, ...>` は「ScenarioName のすべての値をキーに持つオブジェクト」の型。
 * synthetic.ts にシナリオを足して、ここに書き忘れると、型チェック（npm run build）で失敗する。
 * Ruby なら、キーの抜けをテストで確かめるところを、型で約束している。
 */
import type { Activity } from '../../core/motionActivity.ts'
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
  grabbedAfterStop: { title: '立ち止まったところをつかまれ、叫ぶ', expect: 'Lv.2 まで上がる' },
  silentStruggle: { title: '立ち止まったところを、声を出さずにもみ合う', expect: 'Lv.1 以上（見逃さない）' },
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
  still: '止まっている',
  vehicle: '乗り物らしい',
  struggle: 'もみ合いらしい',
}
