/**
 * 解析ビューの系列とイベント履歴の組み立て（src/ui/analysis/timeline.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #12）
 * - スコアのグラフの縦軸（log10(d² / 閾値)）が、警戒レベルの状態機械と同じ範囲で切り詰められる
 *   （グラフに見えている値が、判定に使われた値と同じになる）
 * - キャリブレーション中は値なし（null）にして、グラフの線を途切れさせる
 * - 音・動きの線は、Lv.2 の判定に使うまとまり（音は大きさと急な変化だけ、動きは傾きなし）を描く（#113・#120）
 * - イベント履歴が、変わったところだけを拾い、原因 → 結果の順に並ぶ
 *   （正解の区間 → キャリブレーション → 乗り物 → 休む／再開 → レベル）
 * - 正解の区間ごとに、何秒で Lv.1・Lv.2 になったかを求められる
 *
 * 単体テスト：判定の結果（PipelineTick）を手で作って渡す。合成シナリオを流したときの履歴は、
 * 結合テスト tests/integration/analysis-view.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { ALERT_DEFAULTS, type AlertLevel, MAX_LOG_RATIO, MIN_LOG_RATIO } from '../../src/core/alertLevel.ts'
import type { AudioFeatures } from '../../src/core/audioFeatures.ts'
import type { MotionFeatures } from '../../src/core/motionFeatures.ts'
import type { PipelineTick } from '../../src/core/pipeline.ts'
import { buildEvents, describeEvent, labelReactions, levelSeries, logRatio, SCORE_LINES, scoreSeries } from '../../src/ui/analysis/timeline.ts'

interface TickSpec {
  level?: AlertLevel | null
  d2?: number
  gated?: boolean
  inVehicle?: boolean
  handling?: boolean
}

/**
 * テスト用の判定の結果。level が null ならキャリブレーション中。閾値は 10 にする。
 * 音・動きの特徴量は、ここで確かめる関数が読まないので、空のオブジェクトを `as` で型に合わせる
 */
function tick(t: number, { level = 0, d2 = 5, gated = false, inVehicle = false, handling = false }: TickSpec = {}): PipelineTick {
  const calibrating = level === null
  return {
    t,
    audio: { t } as AudioFeatures,
    motion: { t } as MotionFeatures,
    x: [1, 2],
    activity: inVehicle ? 'smallShake' : 'walk',
    rawActivity: inVehicle ? 'smallShake' : 'walk',
    transport: { t, mode: inVehicle ? 'vehicle' : 'foot', by: 'motion', movingByVehicle: inVehicle, speedMps: null },
    placed: false,
    anomaly: {
      t,
      calibrating,
      calibrationLeftSec: calibrating ? 1 : 0,
      d2: calibrating ? 0 : d2,
      pValue: 1,
      threshold: 10,
      z: [0.5, -1],
      baselineUpdated: true,
      lateLearned: 0,
      groups: [
        // 全部のまとまり（audio・motion）は、Lv.2 に使うまとまりと違う値にして、グラフがどちらを描くかを見分ける
        { name: 'audio', d2: calibrating ? 0 : d2 * 8, threshold: 10 },
        { name: 'audioLoud', d2: calibrating ? 0 : d2 * 2, threshold: 10 },
        { name: 'motion', d2: calibrating ? 0 : d2 * 8, threshold: 10 },
        { name: 'motionWithoutTilt', d2: calibrating ? 0 : d2 / 2, threshold: 10 },
      ],
    },
    alert: { t, level, changed: false, smoothed: 0.25, audioRecent: false, motionRecent: false, suppressed: false, gated, handling },
  }
}

describe('logRatio：d² を閾値に対する比の対数にする', () => {
  it('閾値ちょうどは 0、10倍は 1', () => {
    assert.equal(logRatio(10, 10, false), 0)
    assert.equal(logRatio(100, 10, false), 1)
  })

  it('状態機械と同じ範囲で切り詰める（d² = 0 でも −∞ にならない）', () => {
    assert.equal(logRatio(0, 10, false), MIN_LOG_RATIO)
    assert.equal(logRatio(1e9, 10, false), MAX_LOG_RATIO)
  })

  it('キャリブレーション中は null（線を引かない）', () => {
    assert.equal(logRatio(10, 10, true), null)
  })
})

describe('SCORE_LINES：閾値の横線', () => {
  it('状態機械の既定の倍率（1倍・3倍・0.5倍）を対数にした位置に引く', () => {
    assert.deepEqual(
      SCORE_LINES.map((l) => l.value),
      [Math.log10(ALERT_DEFAULTS.lv1Ratio), Math.log10(ALERT_DEFAULTS.lv2Ratio), Math.log10(ALERT_DEFAULTS.downRatio)],
    )
  })
})

describe('scoreSeries・levelSeries：グラフの系列', () => {
  const ticks = [tick(0, { level: null }), tick(0.5, { d2: 100 }), tick(1, { level: 1, d2: 10 })]

  it('全体・音・動きの d² を、それぞれの閾値に対する比の対数にする。音・動きは Lv.2 に使うまとまり（#113・#120）。キャリブレーション中は null', () => {
    const s = scoreSeries(ticks)
    assert.deepEqual(s.raw.map((p) => p.v), [null, 1, 0])
    assert.deepEqual(s.audio.map((p) => p.v), [null, Math.log10(20), Math.log10(2)])
    assert.deepEqual(s.motion.map((p) => p.v), [null, Math.log10(5), Math.log10(0.5)])
  })

  it('ならした値は、状態機械の値そのまま。キャリブレーション中は null', () => {
    assert.deepEqual(scoreSeries(ticks).smoothed.map((p) => p.v), [null, 0.25, 0.25])
  })

  it('警戒レベルは、キャリブレーション中は null、そのあとは 0〜2', () => {
    assert.deepEqual(levelSeries(ticks).map((p) => p.v), [null, 0, 1])
  })
})

describe('buildEvents：イベント履歴', () => {
  it('キャリブレーションの終わりと、レベルが変わった時刻だけを拾う', () => {
    const ticks = [tick(0, { level: null }), tick(0.5), tick(1), tick(1.5, { level: 1 }), tick(2, { level: 2 }), tick(2.5, { level: 2 }), tick(3, { level: 1 })]
    assert.deepEqual(buildEvents(ticks, []), [
      { t: 0.5, kind: 'calibrated' },
      { t: 1.5, kind: 'level', from: 0, to: 1 },
      { t: 2, kind: 'level', from: 1, to: 2 },
      { t: 3, kind: 'level', from: 2, to: 1 },
    ])
  })

  it('乗り物の乗り降りと、上げるのを休む／再開するを拾う。キャリブレーション中の「休む」は出さない', () => {
    const ticks = [
      tick(0, { level: null, gated: true }),
      tick(0.5),
      tick(1, { inVehicle: true, gated: true }),
      tick(1.5, { inVehicle: true, gated: true }),
      tick(2),
    ]
    assert.deepEqual(
      buildEvents(ticks, []).map((e) => `${e.t}:${e.kind}`),
      ['0.5:calibrated', '1:vehicle', '1:gate', '2:vehicle', '2:gate'],
    )
  })

  it('キャリブレーションが終わった時点で休んでいれば（乗り物の中で見守りを始めた）、そこで「休む」を出す', () => {
    const ticks = [tick(0, { level: null, gated: true }), tick(0.5, { gated: true })]
    assert.deepEqual(
      buildEvents(ticks, []).map((e) => `${e.t}:${e.kind}`),
      ['0.5:calibrated', '0.5:gate'],
    )
  })

  it('スマホを操作し始めた・やめたところを拾い、同じ時刻のレベルの変化より前に並べる（#103）', () => {
    const ticks = [tick(0), tick(0.5, { handling: true, level: 1 }), tick(1, { handling: true, level: 1 }), tick(1.5, { level: 1 })]
    assert.deepEqual(
      buildEvents(ticks, []).map((e) => `${e.t}:${e.kind}`),
      ['0:calibrated', '0.5:handling', '0.5:level', '1.5:handling'],
    )
    assert.match(describeEvent({ t: 0.5, kind: 'handling', handling: true }), /スマホを操作中とみなした/)
  })

  it('同じ時刻なら、正解の区間 → レベルの順（原因 → 結果）に並ぶ', () => {
    const ticks = [tick(0), tick(1, { level: 1 })]
    const events = buildEvents(ticks, [{ name: 'runAndScream', startSec: 1, endSec: 3 }])
    assert.deepEqual(
      events.map((e) => `${e.t}:${e.kind}`),
      ['0:calibrated', '1:label', '1:level'],
    )
  })

  it('画面に出す文にできる', () => {
    assert.equal(describeEvent({ t: 1, kind: 'level', from: 0, to: 2 }), 'Lv.0 → Lv.2（上がった）')
    assert.equal(describeEvent({ t: 3, kind: 'label', name: 'grabbed', endSec: 5 }), '正解の区間「grabbed」が始まる（3〜5秒）')
  })
})

describe('labelReactions：正解の区間ごとの反応の速さ', () => {
  const label = { name: 'runAndScream', startSec: 1, endSec: 3 }

  it('区間が始まってから、Lv.1 以上・Lv.2 になるまでの秒数', () => {
    const ticks = [tick(0.5), tick(1), tick(1.5, { level: 1 }), tick(2, { level: 2 }), tick(2.5, { level: 2 })]
    assert.deepEqual(labelReactions(ticks, [label]), [{ label, lv1DelaySec: 0.5, lv2DelaySec: 1 }])
  })

  it('区間の中で届かなければ null（区間のあとで上がっても、反応とみなさない）', () => {
    const ticks = [tick(1), tick(2, { level: 1 }), tick(3.5, { level: 2 })]
    assert.deepEqual(labelReactions(ticks, [label]), [{ label, lv1DelaySec: 1, lv2DelaySec: null }])
  })
})
