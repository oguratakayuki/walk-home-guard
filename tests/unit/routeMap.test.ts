/**
 * 通勤ルートの地図（#177、ADR-011 の 6）：地図のために外へ通信しないこと。
 *
 * 何を：地図のファイルの場所が、アプリの中（/ で始まる）であること。画面のコードに、外の地図の絵（タイル）を
 *   読む設定（Leaflet の tileLayer）と、外の URL がないこと。
 * 何のために：地図を見るたびに、見ている範囲（家の周り・通勤ルート）が外に伝わるのを防ぐ（PM、#174）。
 *   ブラウザの通信は Node のテストでは見られないので、コードの形で守る。実機では PR の確認で見る。
 * 何を担保するか：あとで誰かが「地図の絵をネットから取る」設定を足したら、このテストで止まる。
 * RSpec でいえば、設計の決まりを確かめる spec（tests/architecture.test.ts と同じ考え方）。
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { MAP_URL } from '../../src/ui/route/mapSource.ts'

const ROUTE_UI = join(import.meta.dirname, '../../src/ui/route')

/** コメントを除いたコード（説明の中の URL は、通信ではないので数えない） */
function codeOf(path: string): string {
  return readFileSync(path, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')
}

describe('通勤ルートの地図：外へ通信しない（#177）', () => {
  it('地図のファイルは、アプリの中の場所（/ で始まり、// で始まらない）', () => {
    assert.ok(MAP_URL.startsWith('/') && !MAP_URL.startsWith('//'))
  })

  it('画面のコードに、外の地図の絵を読む設定（tileLayer）と、外の URL がない', () => {
    for (const name of readdirSync(ROUTE_UI)) {
      const code = codeOf(join(ROUTE_UI, name))
      assert.doesNotMatch(code, /tileLayer\s*\(/, `${name} に tileLayer がある`)
      assert.doesNotMatch(code, /https?:\/\//, `${name} に外の URL がある`)
    }
  })
})
