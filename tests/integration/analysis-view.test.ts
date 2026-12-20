/**
 * 【結合テスト】機能11：解析ビュー（docs/01-features.md）
 *
 * [実現したい機能]
 * 解析ビューでシナリオを選んで再生すると、異常スコアの推移と閾値の線・警戒レベル・イベント履歴が出る。
 * - 異常の区間（正解の帯）に入ると、ならしたスコアが閾値の線を超えて上がる様子が見える
 * - 普通に歩くだけなら、スコアは閾値の線の下にとどまり、履歴は「キャリブレーション終了」だけ
 * - 履歴は、正解の区間の始まり → レベルの変化の順に並び、反応の速さ（何秒で Lv.1・Lv.2）が出る
 * - 電車に乗ると、乗り物の乗り降りが履歴に出て、その間はレベルが変わらない
 *
 * [このファイルが担保すること]
 * 合成シナリオを、画面と同じ経路（PlaybackSource → detect → DetectionPipeline）で流し、
 * 画面が使う関数（src/ui/analysis/timeline.ts）に渡したときに、上の4つが成り立つ。
 * グラフが実際に画面に描かれるかは、開発サーバで目で確かめる（PR に画像を付ける）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ALERT_DEFAULTS } from '../../src/core/alertLevel.ts'
import { type ScenarioName, synthesizeScenario } from '../../src/sensors/synthetic.ts'
import type { Point } from '../../src/ui/analysis/chartGeometry.ts'
import { buildEvents, describeEvent, labelReactions, scoreSeries } from '../../src/ui/analysis/timeline.ts'
import { between, runScenario } from './scenario.ts'

/** 画面と同じものを組み立てる：ならしたスコア・イベント履歴（時刻と文）・正解の区間ごとの反応 */
async function analyze(name: ScenarioName) {
  const { ticks } = await runScenario(name)
  const labels = synthesizeScenario(name).labels
  return {
    smoothed: scoreSeries(ticks).smoothed,
    events: buildEvents(ticks, labels),
    history: buildEvents(ticks, labels).map((e) => `${e.t}秒 ${describeEvent(e)}`),
    reactions: labelReactions(ticks, labels),
  }
}

/** 時刻が [from, to] の点の、値の最大（null は除く） */
const maxOf = (points: Point[], from: number, to: number) =>
  Math.max(...between(points, from, to).flatMap((p) => (p.v === null ? [] : [p.v])))

const LV1_LINE = Math.log10(ALERT_DEFAULTS.lv1Ratio)
const LV2_LINE = Math.log10(ALERT_DEFAULTS.lv2Ratio)

describe('機能11：解析ビュー — 急に走り出し、叫び声（70〜90秒が異常の区間）', () => {
  it('区間の前は閾値の線の下、区間に入ると Lv.2 の線を超える', async () => {
    const { smoothed } = await analyze('suddenRunAndScream')
    assert.ok(maxOf(smoothed, 62, 69.5) < LV1_LINE)
    assert.ok(maxOf(smoothed, 70, 90) >= LV2_LINE)
  })

  it('履歴は「キャリブレーション終了 → 区間の始まり → Lv.2」の順で、2秒で Lv.2 に届く', async () => {
    const { history, reactions } = await analyze('suddenRunAndScream')
    assert.deepEqual(history, [
      '62秒 キャリブレーション終了（普段の状態を覚えた）。Lv.0 で見守り開始',
      '70秒 正解の区間「runAndScream」が始まる（70〜90秒）',
      '72秒 Lv.0 → Lv.2（上がった）',
    ])
    assert.deepEqual(
      reactions.map((r) => [r.label.name, r.lv1DelaySec, r.lv2DelaySec]),
      [['runAndScream', 2, 2]],
    )
  })
})

describe('機能11：解析ビュー — 普通に歩くだけ', () => {
  it('スコアはずっと閾値の線の下で、履歴はキャリブレーション終了だけ', async () => {
    const { smoothed, history } = await analyze('normalWalk')
    assert.ok(maxOf(smoothed, 0, 90) < LV1_LINE)
    assert.deepEqual(history, ['62秒 キャリブレーション終了（普段の状態を覚えた）。Lv.0 で見守り開始'])
  })
})

describe('機能11：解析ビュー — 声を出さずにもみ合う（85〜95秒）', () => {
  it('反応は「Lv.1 まで 2秒・Lv.2 は届かず」（音がないので Lv.2 にはしない）', async () => {
    const { reactions } = await analyze('silentStruggle')
    assert.deepEqual(
      reactions.map((r) => [r.label.name, r.lv1DelaySec, r.lv2DelaySec]),
      [['struggle', 2, null]],
    )
  })
})

describe('機能11：解析ビュー — 電車に乗る', () => {
  it('乗り物に乗った・降りたが履歴に出て、その間にレベルは変わらない', async () => {
    const { events } = await analyze('trainRide')
    // find は最初に条件を満たすもの（Ruby の find）。kind で絞ってから inVehicle を見る
    const boarded = events.find((e) => e.kind === 'vehicle' && e.inVehicle)
    const alighted = events.find((e) => e.kind === 'vehicle' && !e.inVehicle)
    assert.ok(boarded && alighted, '乗り降りの両方が履歴にある')
    assert.deepEqual(
      events.filter((e) => e.kind === 'level'),
      [],
    )
  })
})
