/**
 * 警戒レベルを上げてよいか（src/core/risePolicy.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #56・#93、ADR-006）
 * - 歩いた・走った・もみ合ったあと 2分までは、立ち止まっていても上げてよい（信号で立ち止まったところをつかまれる場面）
 * - 2分を過ぎて止まったまま（長く座っている）・一度も歩いていない間は上げない
 * - 移動手段が乗り物の間、乗り物で動いているようなとき（乗った直後）は上げない
 * - 大きな揺れなら、乗り物の中でも、すぐに上げてよい（見逃さないことを優先）
 * - 移動手段が「分からない」は、歩きと同じに扱う（乗り物とみなして見逃すほうが困る）
 *
 * 単体テスト：今の動きと移動手段（motionActivity.ts・transport.ts の結果）を手で作って渡す。移動手段をどう決めたかには依存しないことも、
 * この形で担保する（RSpec でいえば、collaborator を double にして、このクラスの方針だけを spec にする形）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Activity } from '../../src/core/motionActivity.ts'
import { RisePolicy } from '../../src/core/risePolicy.ts'
import type { TransportMode, TransportState } from '../../src/core/transport.ts'

/** [秒数, 動き, 移動手段, 乗り物で動いているか] の並びを 0.5秒ごとに流し、上げてよいかの並びを返す */
function run(plan: [number, Activity, TransportMode?, boolean?][]) {
  const policy = new RisePolicy()
  const results: { t: number; allowed: boolean }[] = []
  let t = 0
  for (const [sec, activity, transport = 'foot', movingByVehicle = false] of plan) {
    for (let i = 0; i < sec * 2; i++, t += 0.5) {
      const state: TransportState = { t, mode: transport, by: 'speed', movingByVehicle, speedMps: null }
      results.push({ t, allowed: policy.push(t, activity, state) })
    }
  }
  return results
}

const at = (results: { t: number; allowed: boolean }[], t: number) => results.find((r) => r.t === t)!.allowed

describe('RisePolicy：歩いたあとの猶予（2分）', () => {
  it('歩いたあと 2分までは、立ち止まっていても上げてよい', () => {
    const results = run([
      [30, 'walk'],
      [120, 'still'],
    ])
    assert.ok(results.every((r) => r.allowed))
  })

  it('2分を過ぎて止まったままなら、上げない（長く座っている）。歩き出せば、すぐにまた上げてよい', () => {
    const results = run([
      [30, 'walk'],
      [150, 'still'],
      [1, 'walk'],
    ])
    // 最後に歩いたのは 29.5秒。そこから 120秒
    assert.equal(at(results, 149.5), true)
    assert.equal(at(results, 150), false)
    assert.equal(results.at(-1)!.allowed, true)
  })

  it('一度も歩いていなければ、上げない（座ったまま見守りを始めた）', () => {
    assert.ok(run([[30, 'still']]).every((r) => !r.allowed))
  })
})

describe('RisePolicy：移動手段', () => {
  it('移動手段が乗り物の間は、歩いたばかりでも上げない', () => {
    const results = run([
      [30, 'walk'],
      [30, 'smallShake', 'vehicle', true],
      [30, 'still', 'vehicle', false], // 停車中
    ])
    assert.ok(results.filter((r) => r.t >= 30).every((r) => !r.allowed))
  })

  it('乗った直後、移動手段が決まる前でも、乗り物で動いているようなら上げない（走行音で上がらない）', () => {
    const results = run([
      [30, 'walk'],
      [5, 'smallShake', 'foot', true],
    ])
    assert.ok(results.filter((r) => r.t >= 30).every((r) => !r.allowed))
  })

  it('大きな揺れなら、乗り物の中でも上げてよい（車内でつかまれる場面を見逃さない）', () => {
    const results = run([
      [30, 'walk'],
      [30, 'smallShake', 'vehicle', true],
      [2, 'largeShake', 'vehicle', true],
    ])
    assert.ok(results.filter((r) => r.t >= 60).every((r) => r.allowed))
  })

  it('移動手段が「分からない」（見守りを始めた直後）は、歩きと同じに扱う', () => {
    const results = run([[5, 'walk', 'unknown']])
    assert.ok(results.every((r) => r.allowed))
  })
})
