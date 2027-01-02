/**
 * API の形（docs/api/hazard-reports.openapi.json）と、アプリの型（src/core/hazardReport.ts）がずれていないかのテスト。
 *
 * [このファイルが担保すること]（Issue #200・ADR-012）
 * - 種類と時間帯の一覧が、OpenAPI と core で同じ（片方だけ足すと、サーバが受け取れない値を送ってしまう）
 * - アプリが作る本文（toPostRequest）と、モックの応答の項目が、OpenAPI の required と過不足なく同じ
 *   （OpenAPI は、サーバの技術が決まったときに、そのまま渡す約束。アプリの型だけ変えると、約束とずれる）
 *
 * 型（TypeScript）は実行のときに消えるので、実際に作った値の項目で比べる。
 * RSpec でいえば、committee などで、応答を OpenAPI に照らして確かめるのに近い（道具は入れず、項目名だけを見る）。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { cellOf, HAZARD_KINDS, toPostRequest } from '../../src/core/hazardReport.ts'
import { TIME_BANDS } from '../../src/core/placeInfo.ts'
import { createMockReportApi } from '../../src/ui/report/mockReportApi.ts'

interface Schema {
  required?: string[]
  properties?: Record<string, unknown>
  enum?: string[]
}
const spec = JSON.parse(readFileSync(new URL('../../docs/api/hazard-reports.openapi.json', import.meta.url), 'utf8')) as {
  components: { schemas: Record<string, Schema> }
}
const schema = (name: string): Schema => {
  const s = spec.components.schemas[name]
  assert.ok(s, `OpenAPI に ${name} がない`)
  return s
}
const keys = (x: object) => Object.keys(x).sort()
const required = (name: string) => [...(schema(name).required ?? [])].sort()
const AT = { latitude: 33.123456, longitude: 130.987654 }

describe('OpenAPI と core の型', () => {
  it('種類と時間帯の一覧が同じ', () => {
    assert.deepEqual(schema('HazardKind').enum, [...HAZARD_KINDS])
    assert.deepEqual(schema('TimeBand').enum, TIME_BANDS.map((b) => b.id))
  })

  it('required と properties が同じ項目を持つ（書き漏れがない）', () => {
    for (const [name, s] of Object.entries(spec.components.schemas)) {
      if (s.properties) assert.deepEqual(keys(s.properties), required(name), name)
    }
  })

  it('投稿の本文の項目が、PostReportRequest と同じ', () => {
    const request = toPostRequest('dark', AT, 0, 540)
    assert.deepEqual(keys(request), required('PostReportRequest'))
    assert.deepEqual(keys(request.cell), required('ReportCell'))
  })

  it('モックの応答の項目が、PostReportResponse・NearbyReportsResponse・SharedReport と同じ', async () => {
    const api = createMockReportApi()
    assert.deepEqual(keys(await api.post(toPostRequest('dark', AT, 0, 540))), required('PostReportResponse'))
    const nearby = await api.nearby({ cell: cellOf(AT), radiusM: 1000 })
    assert.deepEqual(keys(nearby), required('NearbyReportsResponse'))
    for (const r of nearby.reports) assert.deepEqual(keys(r), required('SharedReport'))
  })
})
