/**
 * 記録中のラベル（src/sensors/recordingLabels.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #21）
 * - 区間のボタンを押すと、前の区間をその時刻で閉じ、新しい区間を始める（区間がすき間なく並ぶ。#57 の区間と同じ形）
 * - 今と同じ手段を押し直しても、区間は割れない。長さ 0 の区間（押し間違えてすぐ押し直した）は残さない
 * - 印は、始まりと終わりが同じ時刻のラベルになる
 * - 記録の途中でも、今の区間を「今まで」として含めて書き出せる
 * - 書き出した name から、区間か印かを読み戻せる
 *
 * 単体テスト：時刻を手で渡して、ラベルの並びだけを確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { LabelTimeline, parseLabelName } from '../../src/sensors/recordingLabels.ts'

describe('LabelTimeline：区間', () => {
  it('徒歩 → 待つ → バス → 徒歩 と押すと、すき間なく区間が並ぶ。止めたときに最後の区間を閉じる', () => {
    const timeline = new LabelTimeline()
    timeline.switchTo('foot', 0)
    timeline.switchTo('wait', 120)
    timeline.switchTo('bus', 300)
    timeline.switchTo('foot', 900)
    timeline.close(1000)
    assert.deepEqual(timeline.labels(1000), [
      { name: 'transport:foot', startSec: 0, endSec: 120 },
      { name: 'transport:wait', startSec: 120, endSec: 300 },
      { name: 'transport:bus', startSec: 300, endSec: 900 },
      { name: 'transport:foot', startSec: 900, endSec: 1000 },
    ])
    assert.equal(timeline.current, null)
  })

  it('同じ手段を押し直しても割れない。すぐに別の手段に押し直した長さ 0 の区間は残さない', () => {
    const timeline = new LabelTimeline()
    timeline.switchTo('bus', 10)
    timeline.switchTo('bus', 20)
    timeline.switchTo('train', 30)
    timeline.switchTo('car', 30)
    assert.deepEqual(timeline.labels(40), [
      { name: 'transport:bus', startSec: 10, endSec: 30 },
      { name: 'transport:car', startSec: 30, endSec: 40 },
    ])
    assert.equal(timeline.current, 'car')
  })
})

describe('LabelTimeline：印と、記録の途中の書き出し', () => {
  it('印は長さ 0 のラベル。区間と合わせて、始まりの順に並ぶ。今の区間は「今まで」として含める', () => {
    const timeline = new LabelTimeline()
    timeline.switchTo('foot', 0)
    timeline.mark('signal_stop', 50)
    timeline.mark('talked_to', 70)
    assert.deepEqual(timeline.labels(80), [
      { name: 'transport:foot', startSec: 0, endSec: 80 },
      { name: 'event:signal_stop', startSec: 50, endSec: 50 },
      { name: 'event:talked_to', startSec: 70, endSec: 70 },
    ])
  })
})

describe('parseLabelName：name から区間か印かを読む', () => {
  it('区間・印・それ以外（合成データの正解ラベル）を見分ける', () => {
    assert.deepEqual(parseLabelName('transport:train'), { segment: 'train' })
    assert.deepEqual(parseLabelName('event:ran'), { mark: 'ran' })
    assert.equal(parseLabelName('runAndScream'), null)
    assert.equal(parseLabelName('transport:rocket'), null)
  })
})
