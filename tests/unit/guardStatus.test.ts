/**
 * 見守り画面に出す文（src/ui/guard/guardStatus.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #15）
 * - 画面の見出しが、判定の結果の段階（準備中 → キャリブレーション → Lv.0〜2）どおりに変わる
 * - キャリブレーションの残りが、切り上げた秒で出る。立ち止まっている間は「進まない」と分かる
 *   （残りが減らないのに理由が書いていないと、壊れたように見えるため）
 * - センサーが止まったことを、どの段階でも、いちばん上で知らせる（止まると判定がまったく出なくなるため）
 * - 警戒を休んでいる理由は 1つだけ出し、解除のあとを先にする
 *
 * 単体テスト：判定の結果（PipelineTick）を手で作って渡す。RSpec なら、presenter の spec に近い。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AlertLevel } from '../../src/core/alertLevel.ts'
import type { AudioFeatures } from '../../src/core/audioFeatures.ts'
import type { Activity } from '../../src/core/motionActivity.ts'
import type { MotionFeatures } from '../../src/core/motionFeatures.ts'
import type { PipelineTick } from '../../src/core/pipeline.ts'
import { guardStatus } from '../../src/ui/guard/guardStatus.ts'

interface TickSpec {
  level?: AlertLevel | null
  leftSec?: number
  activity?: Activity
  gated?: boolean
  suppressed?: boolean
}

/**
 * テスト用の判定の結果。level が null ならキャリブレーション中。
 * guardStatus が読まない特徴量は、空のオブジェクトを `as` で型に合わせる
 */
function tick({ level = 0, leftSec = 0, activity = 'walk', gated = false, suppressed = false }: TickSpec = {}): PipelineTick {
  const t = 100
  return {
    t,
    audio: { t } as AudioFeatures,
    motion: { t } as MotionFeatures,
    x: [],
    activity,
    rawActivity: activity,
    transport: { t, mode: 'foot', by: 'motion', movingByVehicle: false, speedMps: null },
    placed: false,
    anomaly: {
      t,
      calibrating: level === null,
      calibrationLeftSec: leftSec,
      d2: 0,
      pValue: 1,
      threshold: 10,
      z: [],
      baselineUpdated: true,
      lateLearned: 0,
      groups: [],
    },
    alert: { t, level, changed: false, smoothed: 0, audioRecent: false, motionRecent: false, suppressed, gated, handling: false },
  }
}

const HEALTHY = { t: 100, audioStalled: false, motionStalled: false }

describe('guardStatus：見出しは判定の段階どおり', () => {
  it('判定の結果がまだなければ「準備しています」', () => {
    assert.equal(guardStatus(null, null).title, '準備しています')
    assert.equal(guardStatus(null, null).tone, 'idle')
  })

  it('Lv.0〜2 は、レベルの名前と色分けを出す', () => {
    assert.deepEqual(
      ([0, 1, 2] as const).map((level) => {
        const s = guardStatus(tick({ level }), HEALTHY)
        return [s.title, s.tone]
      }),
      [
        ['Lv.0 見守り中', 'lv0'],
        ['Lv.1 注意', 'lv1'],
        ['Lv.2 警戒', 'lv2'],
      ],
    )
  })
})

describe('guardStatus：キャリブレーションの残り', () => {
  it('歩いている間は、残りを切り上げた秒で出す', () => {
    const s = guardStatus(tick({ level: null, leftSec: 42.5 }), HEALTHY)
    assert.equal(s.title, '周りの状態を覚えています')
    assert.equal(s.detail, '歩いている間に覚えます。残り約 43秒')
  })

  it('立ち止まっている間は「進まない」と書く（残りが減らない理由）', () => {
    const s = guardStatus(tick({ level: null, leftSec: 60, activity: 'still' }), HEALTHY)
    assert.match(s.detail, /止まっている間は進みません/)
    assert.match(s.detail, /残り約 60秒/)
  })
})

describe('guardStatus：気づいてほしいこと', () => {
  it('センサーが止まったら、どの段階でも知らせる（音・動きの順）', () => {
    const stalled = { t: 100, audioStalled: true, motionStalled: true }
    for (const t of [null, tick({ level: null, leftSec: 10 }), tick({ level: 2 })]) {
      const { notices } = guardStatus(t, stalled)
      assert.match(notices[0], /マイク/)
      assert.match(notices[1], /動きのセンサー/)
    }
  })

  it('警戒を休んでいる理由は 1つだけ。解除のあとを、乗り物の中より先にする', () => {
    assert.deepEqual(guardStatus(tick({ gated: true }), HEALTHY).notices, ['乗り物の中か、しばらく止まっているので、警戒を上げていません'])
    assert.deepEqual(guardStatus(tick({ gated: true, suppressed: true }), HEALTHY).notices, ['解除したので、しばらく警戒を上げません'])
    assert.deepEqual(guardStatus(tick(), HEALTHY).notices, [])
  })
})
