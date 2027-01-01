/**
 * scripts/data/railGeojson.ts・manifest.ts（#187）の部品の仕様。
 *
 * 何を：国土数値情報の鉄道データ（N02）の GeoJSON から、アプリに入れる路線と駅を切り出すこと。出典の一覧に書き込むこと。
 * 何のために：アプリに入れるファイルを小さくし、同じ元のデータからは同じファイルができるようにするため。
 * 何を担保するか：
 *   - 範囲の外の区間・駅は入れない。区間は、1つでも頂点が範囲の中なら残す
 *   - 座標は小数 5桁に丸める。駅の位置は、ホームの線のまん中の頂点
 *   - 地下鉄かどうかは運営会社で決める
 *   - 出典の一覧は、同じ id の行だけを置き換え、ほかの出典を残す
 * GeoJSON は架空の小さなもの（実在の路線ではない）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { upsertSource } from '../../scripts/data/manifest.ts'
import { type N02Feature, toRailData } from '../../scripts/data/railGeojson.ts'

const box = { south: 33, north: 34, west: 130, east: 131 }
const section = (operator: string, line: string, coordinates: number[][]): N02Feature => ({
  properties: { N02_003: line, N02_004: operator },
  geometry: { type: 'LineString', coordinates },
})
const station = (operator: string, line: string, name: string, coordinates: number[][]): N02Feature => ({
  properties: { N02_003: line, N02_004: operator, N02_005: name },
  geometry: { type: 'LineString', coordinates },
})

describe('toRailData：路線と駅を切り出す', () => {
  const data = toRailData(
    [
      section('福岡市', '架空線', [
        [130.1234567, 33.1],
        [130.2, 33.2],
      ]),
      // 県境をまたぐ区間：1つ目の頂点が範囲の中なので、まるごと残す
      section('架空鉄道', '架空本線', [
        [130.9, 33.5],
        [131.5, 33.5],
      ]),
      // 範囲の外だけ
      section('架空鉄道', '架空本線', [
        [132, 33.5],
        [133, 33.5],
      ]),
    ],
    [
      station('福岡市', '架空線', 'ア', [
        [130.1, 33.1],
        [130.2, 33.2],
        [130.3, 33.3],
      ]),
      station('架空鉄道', '架空本線', '外の駅', [
        [132, 33.5],
        [132.1, 33.5],
      ]),
    ],
    'test',
    box,
  )

  it('範囲の中の区間だけを、路線ごとにまとめる。地下鉄は運営会社（福岡市）で決まる', () => {
    assert.deepEqual(
      data.lines.map((l) => [l.operator, l.line, l.subway, l.paths.length]),
      [
        ['架空鉄道', '架空本線', false, 1],
        ['福岡市', '架空線', true, 1],
      ],
    )
    // 県境をまたぐ区間は、範囲の外の頂点も残す
    assert.deepEqual(data.lines[0].paths[0], [
      [130.9, 33.5],
      [131.5, 33.5],
    ])
  })

  it('座標は小数 5桁に丸め、駅の位置はホームの線のまん中の頂点', () => {
    assert.deepEqual(data.lines[1].paths[0][0], [130.12346, 33.1])
    assert.deepEqual(data.stations, [{ operator: '福岡市', line: '架空線', name: 'ア', latitude: 33.2, longitude: 130.2 }])
  })
})

describe('upsertSource：出典の一覧に書き込む', () => {
  const src = (id: string, name: string) => ({ id, name, years: [2025], url: 'https://example.com', license: 'CC BY 4.0', fetchedAt: '2026-12-31' })

  it('同じ id は置き換え、ほかの出典は残す。並びは id の順', () => {
    const before = { sources: [src('z-crime', '犯罪'), src('a-rail', '古い鉄道')] }
    const after = upsertSource(before, src('a-rail', '鉄道'))
    assert.deepEqual(
      after.sources.map((s) => [s.id, s.name]),
      [
        ['a-rail', '鉄道'],
        ['z-crime', '犯罪'],
      ],
    )
  })
})
