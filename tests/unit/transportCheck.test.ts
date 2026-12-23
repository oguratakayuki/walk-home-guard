/**
 * 区間ごとの移動手段の答え合わせ（src/ui/analysis/transportCheck.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #90）
 * - 記録モードのラベルの区間（transport:…）ごとに、移動手段の判定が期待どおりだった割合・初めて合うまでの秒数・
 *   乗り物と判定された秒数・速さの最大が求まる（#90 の完了の条件を、記録を開くだけで確かめるため）
 * - 「待つ」「徒歩」では、unknown（判定の材料がまだない）も合っているとみなす（警戒の側が徒歩と同じに扱うため。ADR-006）
 * - 自転車は期待を決めない。印（event:…）やほかの名前のラベルは集計しない
 * - 区間の終わりの時刻（＝次の区間の始まり）の判定は、次の区間だけに数える
 *
 * 単体テスト：判定の結果（PipelineTick）のうち、移動手段だけを持つ偽物を手で作って渡す。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { PipelineTick } from '../../src/core/pipeline.ts'
import type { TransportMode } from '../../src/core/transport.ts'
import { transportChecks } from '../../src/ui/analysis/transportCheck.ts'

/** 移動手段だけを持つ、判定の結果の偽物。この関数は transport しか読まない */
const tick = (t: number, mode: TransportMode, speedKmh: number | null = null) =>
  ({ t, transport: { t, mode, by: 'speed', movingByVehicle: mode === 'vehicle', speedMps: speedKmh === null ? null : speedKmh / 3.6 } }) as unknown as PipelineTick

/** from から to の手前まで 0.5秒ごとに、mode(t) の判定を作る */
const ticks = (from: number, to: number, mode: (t: number) => TransportMode, speedKmh: number | null = null) => {
  const out: PipelineTick[] = []
  for (let t = from; t < to; t += 0.5) out.push(tick(t, mode(t), speedKmh))
  return out
}

describe('transportChecks：区間ごとの移動手段の答え合わせ', () => {
  it('バスの区間：乗り物になるまでの秒数と、合っていた割合', () => {
    // 10秒から乗り物。区間は 0〜20秒（判定 40個のうち 20個が乗り物）
    const result = transportChecks(ticks(0, 20, (t) => (t >= 10 ? 'vehicle' : 'foot'), 30), [{ name: 'transport:bus', startSec: 0, endSec: 20 }])
    assert.equal(result.length, 1)
    assert.equal(result[0].expected, 'vehicle')
    assert.equal(result[0].ticks, 40)
    assert.equal(result[0].matchRate, 0.5)
    assert.equal(result[0].firstMatchSec, 10)
    assert.equal(result[0].vehicleSec, 10)
    assert.ok(Math.abs((result[0].maxSpeedKmh ?? 0) - 30) < 1e-9)
  })

  it('降りて歩く区間：「徒歩」になるまでの秒数（#90 の「30秒以内」）。unknown は合っているとみなす', () => {
    // 区間は 100〜160秒。降りてから 25秒は乗り物のまま、そのあと徒歩
    const all = ticks(100, 160, (t) => (t < 125 ? 'vehicle' : 'foot'))
    const [check] = transportChecks(all, [{ name: 'transport:foot', startSec: 100, endSec: 160 }])
    assert.equal(check.firstMatchSec, 25)
    assert.equal(check.vehicleSec, 25)
    assert.equal(check.maxSpeedKmh, null) // 速さが届いていない

    const [waiting] = transportChecks(ticks(0, 10, () => 'unknown'), [{ name: 'transport:wait', startSec: 0, endSec: 10 }])
    assert.equal(waiting.matchRate, 1)
    assert.equal(waiting.firstMatchSec, 0)
    assert.equal(waiting.vehicleSec, 0)
  })

  it('自転車は期待を決めない（割合は null、乗り物の秒数だけ）。印・ほかのラベルは集計しない', () => {
    const result = transportChecks(ticks(0, 10, () => 'vehicle'), [
      { name: 'transport:bicycle', startSec: 0, endSec: 10 },
      { name: 'event:signal_stop', startSec: 5, endSec: 5 },
      { name: 'scream', startSec: 2, endSec: 4 },
    ])
    assert.equal(result.length, 1)
    assert.equal(result[0].segment, 'bicycle')
    assert.equal(result[0].matchRate, null)
    assert.equal(result[0].firstMatchSec, null)
    assert.equal(result[0].vehicleSec, 10)
  })

  it('区間の境目の判定は、次の区間だけに数える。判定のない区間は割合 null', () => {
    const all = ticks(0, 20, (t) => (t < 10 ? 'foot' : 'vehicle'))
    const [wait, bus, empty] = transportChecks(all, [
      { name: 'transport:wait', startSec: 0, endSec: 10 },
      { name: 'transport:bus', startSec: 10, endSec: 20 },
      { name: 'transport:train', startSec: 30, endSec: 40 },
    ])
    assert.equal(wait.ticks + bus.ticks, all.length)
    assert.equal(wait.vehicleSec, 0)
    assert.equal(bus.matchRate, 1)
    assert.equal(empty.ticks, 0)
    assert.equal(empty.matchRate, null)
  })
})
