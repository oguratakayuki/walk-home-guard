/**
 * 記録中のラベル（src/sensors/recordingLabels.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #21）
 * - 区間のボタンを押すと、前の区間をその時刻で閉じ、新しい区間を始める（区間がすき間なく並ぶ。#57 の区間と同じ形）
 * - 今と同じ手段を押し直しても、区間は割れない。長さ 0 の区間（押し間違えてすぐ押し直した）は残さない
 * - 印は、始まりと終わりが同じ時刻のラベルになる
 * - 記録の途中でも、今の区間を「今まで」として含めて書き出せる
 * - 書き出した name から、区間か印かを読み戻せる
 * - テストの場面（#183）：押した時刻の 5秒あとから、決めた長さの区間になる。終わる前にやめた・記録を止めた場面は残さない
 *
 * 単体テスト：時刻を手で渡して、ラベルの並びだけを確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { COUNTDOWN_SEC, LabelTimeline, parseLabelName, sceneLabelName } from '../../src/sensors/recordingLabels.ts'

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
    // 地下鉄と、地下に入る・出る（#185）。地下の判定（#186）の正解に使う
    assert.deepEqual(parseLabelName('transport:subway'), { segment: 'subway' })
    assert.deepEqual(parseLabelName('event:underground_in'), { mark: 'underground_in' })
    assert.deepEqual(parseLabelName('event:underground_out'), { mark: 'underground_out' })
    assert.deepEqual(parseLabelName('event:ran'), { mark: 'ran' })
    assert.equal(parseLabelName('runAndScream'), null)
    assert.equal(parseLabelName('transport:rocket'), null)
  })

  it('テストの場面は、場面と置き場所を読み戻す。知らない場面・置き場所は null', () => {
    assert.deepEqual(parseLabelName(sceneLabelName('scuffle_bag', 'pocket')), { scene: 'scuffle_bag', placement: 'pocket' })
    assert.deepEqual(parseLabelName('scene:approach_pass:hand'), { scene: 'approach_pass', placement: 'hand' })
    assert.equal(parseLabelName('scene:dance:pocket'), null)
    assert.equal(parseLabelName('scene:scuffle_arm:head'), null)
  })
})

describe('LabelTimeline：テストの場面（#183）', () => {
  it('押した時刻の 5秒あとから決めた長さを場面にする。終わりの時刻を過ぎるまではラベルにしない', () => {
    // RSpec なら：let(:timeline) { LabelTimeline.new } で、時刻を進めながら labels を見るところ
    const timeline = new LabelTimeline()
    const pending = timeline.beginScene('scuffle_arm', 'pocket', 10, 100)
    assert.equal(pending.startSec, 100 + COUNTDOWN_SEC)
    assert.equal(pending.endSec, 115)
    // 途中：まだラベルではなく、待っている場面として見える
    assert.deepEqual(timeline.labels(110), [])
    assert.equal(timeline.pendingScene(110)?.scene, 'scuffle_arm')
    // 終わりを過ぎた：ラベルになり、待っている場面は消える
    assert.deepEqual(timeline.labels(116), [{ name: 'scene:scuffle_arm:pocket', startSec: 105, endSec: 115 }])
    assert.equal(timeline.pendingScene(116), null)
  })

  it('終わる前にやめた場面・記録を止めた場面は残さない。終わっていた場面は止めても残る', () => {
    const cancelled = new LabelTimeline()
    cancelled.beginScene('scuffle_bag', 'hand', 10, 0)
    cancelled.cancelScene(8)
    assert.deepEqual(cancelled.labels(30), [])

    const stopped = new LabelTimeline()
    stopped.beginScene('approach_stop', 'bag', 20, 0)
    stopped.close(12)
    assert.deepEqual(stopped.labels(40), [])

    // 画面が消えて、終わりの時刻のあとにやっと止めた：場面は終わっていたので残す
    const late = new LabelTimeline()
    late.beginScene('approach_pass', 'pocket', 10, 0)
    late.close(60)
    assert.deepEqual(late.labels(60), [{ name: 'scene:approach_pass:pocket', startSec: 5, endSec: 15 }])
  })

  it('移動の区間と場面は、別々に並ぶ（場面を始めても、今の区間は閉じない）', () => {
    const timeline = new LabelTimeline()
    timeline.switchTo('foot', 0)
    timeline.beginScene('scuffle_push', 'pocket', 10, 20)
    assert.equal(timeline.current, 'foot')
    assert.deepEqual(timeline.labels(40), [
      { name: 'transport:foot', startSec: 0, endSec: 40 },
      { name: 'scene:scuffle_push:pocket', startSec: 25, endSec: 35 },
    ])
  })
})
