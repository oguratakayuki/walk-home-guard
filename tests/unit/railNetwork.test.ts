/**
 * railNetwork.ts（#187）の部品の仕様。
 *
 * 何を：路線の線をつないで、駅から駅までの線路の形と長さを求めること。
 * 何のために：地下鉄の区間は、位置が当てにならない。線路の形で描き、長さも線路で測るため。
 * 何を担保するか：
 *   - 区間に分かれた線も、頂点が同じならつながる。乗り入れ（別の路線が頂点を共にする）もつながる
 *   - つながらない路線どうしは null（歩いて乗り換える駅）
 *   - 既定では地下鉄だけをつなぐ（地上の駅を、地下鉄の駅として選ばない）
 * 路線と駅は架空（railFixture.ts）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildRailNetwork, railPath, stationsNear } from '../../src/core/railNetwork.ts'
import { ORIGIN, RAIL } from './railFixture.ts'

const net = buildRailNetwork(RAIL)
const st = (line: string, name: string) => net.stations.find((s) => s.line === line && s.name === name)!

describe('railPath：駅から駅までの線路', () => {
  it('同じ路線：区間の切れ目（B）をまたいでつながり、長さは線路の長さ（A → C は 5km）', () => {
    const rail = railPath(net, st('架空1号線', 'A'), st('架空1号線', 'C'))
    assert.ok(rail)
    assert.ok(Math.abs(rail.lengthM - 5000) < 5, `${rail.lengthM}m`)
    // 線路の形：A から北へ、250m ごとの頂点を順に通る
    assert.equal(rail.path.length, 21)
    assert.ok(rail.path.every((p, i) => i === 0 || p.latitude > rail.path[i - 1].latitude))
  })

  it('乗り入れ：頂点を共にする 2号線へ、そのままつながる（A → D は 5km ＋ 2km）', () => {
    const rail = railPath(net, st('架空1号線', 'A'), st('架空2号線', 'D'))
    assert.ok(rail)
    assert.ok(Math.abs(rail.lengthM - 7000) < 10, `${rail.lengthM}m`)
  })

  it('つながらない路線どうし（1号線 → 3号線）は null', () => {
    assert.equal(railPath(net, st('架空1号線', 'A'), st('架空3号線', 'F')), null)
  })
})

describe('stationsNear・buildRailNetwork：近くの駅', () => {
  it('半径の中の駅を近い順に返す。既定では地上の駅（地上線）を入れない', () => {
    const near = stationsNear(net, ORIGIN, 1500)
    assert.deepEqual(
      near.map((s) => s.name),
      ['A', 'E'],
    )
  })

  it('keep で地上の路線も選べる（比べる道具が、地上の電車の線路に使う）', () => {
    const surface = buildRailNetwork(RAIL, (l) => l.line === '地上線')
    assert.deepEqual(
      stationsNear(surface, ORIGIN, 1500).map((s) => s.name),
      ['地上の駅'],
    )
  })
})
