/**
 * テストの場面ごとの答え合わせ（src/ui/analysis/sceneCheck.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #183）
 * - 記録モードのテストの場面（scene:…）ごとに、「大きな揺れ」の秒数（見直す前と後）・最高の警戒レベル・
 *   Lv.1 / Lv.2 になるまでの秒数・接近センサーが検知するまでの秒数が求まる（友人とのテストの記録を、開くだけで読むため）
 * - もみ合いの場面で Lv.1 に届かなければ「見逃し」。接近の場面は見逃しにしない（警戒レベルを上げる決まりがまだないため）
 * - 区間の外の接近の知らせ・「検知なし」の知らせは数えない。場面でないラベルは集計しない
 *
 * 単体テスト：判定の結果（PipelineTick）のうち、使う項目だけを持つ偽物を手で作って渡す。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AlertLevel } from '../../src/core/alertLevel.ts'
import type { PipelineTick } from '../../src/core/pipeline.ts'
import type { Activity } from '../../src/core/motionActivity.ts'
import { sceneChecks } from '../../src/ui/analysis/sceneCheck.ts'

/** 動き・警戒レベルだけを持つ、判定の結果の偽物。この関数は activity・rawActivity・alert.level しか読まない */
const tick = (t: number, activity: Activity, level: AlertLevel | null, rawActivity: Activity = activity) =>
  ({ t, activity, rawActivity, alert: { t, level } }) as unknown as PipelineTick

/** from から to まで（to を含む）0.5秒ごとに、f(t) の判定を作る */
const ticks = (from: number, to: number, f: (t: number) => [Activity, AlertLevel | null, Activity?]) => {
  const out: PipelineTick[] = []
  for (let t = from; t <= to; t += 0.5) {
    const [activity, level, raw] = f(t)
    out.push(tick(t, activity, level, raw))
  }
  return out
}

describe('sceneChecks：テストの場面ごとの答え合わせ', () => {
  it('もみ合い：大きな揺れの秒数と、Lv.1・Lv.2 になるまでの秒数', () => {
    // 場面は 10〜20秒。12秒から大きな揺れ、13秒で Lv.1、16秒で Lv.2
    const all = ticks(0, 30, (t) => [t >= 12 && t < 20 ? 'largeShake' : 'walk', t >= 16 ? 2 : t >= 13 ? 1 : 0])
    const [check] = sceneChecks(all, [{ name: 'scene:scuffle_arm:pocket', startSec: 10, endSec: 20 }])
    assert.equal(check.scene, 'scuffle_arm')
    assert.equal(check.placement, 'pocket')
    assert.equal(check.largeShakeSec, 8) // 12〜19.5秒の 16個 × 0.5秒
    assert.equal(check.maxLevel, 2)
    assert.equal(check.lv1DelaySec, 3)
    assert.equal(check.lv2DelaySec, 6)
    assert.equal(check.missed, false)
  })

  it('もみ合いで Lv.1 に届かなければ見逃し。見直し（#120）で消えた「大きな揺れ」も見える', () => {
    // 見直す前は大きな揺れだが、回転のくり返しで「歩く」に戻された（バッグを前後に引き合う場面を想定）
    const all = ticks(0, 10, () => ['walk', 0, 'largeShake'])
    const [check] = sceneChecks(all, [{ name: 'scene:scuffle_bag:hand', startSec: 0, endSec: 10 }])
    assert.equal(check.largeShakeSec, 0)
    assert.equal(check.rawLargeShakeSec, 10.5) // 0〜10秒（両端を含む）の 21個
    assert.equal(check.maxLevel, 0)
    assert.equal(check.lv1DelaySec, null)
    assert.equal(check.missed, true)
  })

  it('接近：区間の中で初めて「検知」が届くまでの秒数。区間の外・「検知なし」は数えない。接近は見逃しにしない', () => {
    const all = ticks(0, 40, () => ['walk', 0])
    const proximity = [
      { t: 5, device: 'switchbot-presence', state: 'present' as const }, // 区間の前
      { t: 22, device: 'switchbot-presence', state: 'absent' as const },
      { t: 27, device: 'switchbot-presence', state: 'present' as const },
    ]
    const [check] = sceneChecks(all, [{ name: 'scene:approach_stop:pocket', startSec: 20, endSec: 40 }], proximity)
    assert.equal(check.proximityDelaySec, 7)
    assert.equal(check.missed, false)

    const [none] = sceneChecks(all, [{ name: 'scene:approach_pass:bag', startSec: 30, endSec: 40 }])
    assert.equal(none.proximityDelaySec, null)
  })

  it('覚えている途中（レベルが null）だけなら、最高は null。場面でないラベルは集計しない', () => {
    const all = ticks(0, 10, () => ['largeShake', null])
    const result = sceneChecks(all, [
      { name: 'transport:foot', startSec: 0, endSec: 10 },
      { name: 'event:ran', startSec: 3, endSec: 3 },
      { name: 'scene:scuffle_push:pocket', startSec: 0, endSec: 10 },
    ])
    assert.equal(result.length, 1)
    assert.equal(result[0].maxLevel, null)
    assert.equal(result[0].missed, true)
  })
})
