/**
 * Bluetooth の電波の中身の読み方（src/core/bleAdvert.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #37、開発用の BLE の画面）
 * - メーカーの番号は、10進（'2409'）でも 16進（'0x0969'）でも、同じ SwitchBot として読む
 * - サービスの UUID は、Bluetooth の基本の形なら 16 ビットの番号（fd3d）に縮める
 * - SwitchBot のメーカーのデータの先頭 6バイト（MAC アドレス）は、表示で伏せる
 * - 前の値から変わったバイトの位置を、正しく返す。初めて届いたときは変化にしない
 *   （センサーの前で手を振って、「検知」が入るバイトを探すため）
 *
 * 電波を受け取る部分（src/sensors/bleScan.ts）は Android のプラグインに依存するので、実機で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type AdvertSnapshot, changedIndices, diffSnapshot, looksLikeSwitchBot, parseCompanyId, shortUuid, toFields, toHex } from '../../src/core/bleAdvert.ts'

const MAC = [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]

describe('bleAdvert：番号の読み方', () => {
  it('メーカーの番号は、10進でも 16進でも同じ数になる。読めなければ null', () => {
    assert.equal(parseCompanyId('2409'), 0x0969)
    assert.equal(parseCompanyId('0x0969'), 0x0969)
    assert.equal(parseCompanyId('abc'), null)
  })

  it('基本の形の UUID は 16 ビットの番号に縮め、ほかはそのまま', () => {
    assert.equal(shortUuid('0000FD3D-0000-1000-8000-00805F9B34FB'), 'fd3d')
    assert.equal(shortUuid('12345678-1234-1234-1234-123456789abc'), '12345678-1234-1234-1234-123456789abc')
  })
})

describe('bleAdvert：表示', () => {
  it('SwitchBot のメーカーのデータは、先頭 6バイトを伏せる。ほかのメーカーは伏せない', () => {
    const fields = toFields({ '2409': [...MAC, 0x01, 0x80], '76': [0x10, 0x05] }, { '0000fd3d-0000-1000-8000-00805f9b34fb': [0x73, 0x00] })
    // 数字のキーは、JavaScript では小さい順に並ぶ（'76' が '2409' より前）。順番によらず比べる
    assert.deepEqual(Object.fromEntries(fields.map((f) => [f.key, toHex(f)])), {
      'メーカー 0x0969': '** ** ** ** ** ** 01 80',
      'メーカー 0x004c': '10 05',
      'サービス fd3d': '73 00',
    })
  })

  it('名前が Wo で始まるか、SwitchBot の番号があれば、SwitchBot らしい', () => {
    assert.equal(looksLikeSwitchBot('WoPresence', []), true)
    assert.equal(looksLikeSwitchBot(null, toFields({}, { fd3d: [1] })), true)
    assert.equal(looksLikeSwitchBot('Headphones', toFields({ '76': [1] }, {})), false)
  })
})

describe('bleAdvert：変わった場所', () => {
  const snap = (t: number, data: number[]): AdvertSnapshot => ({ t, name: 'WoPresence', rssi: -60, fields: toFields({ '2409': [...MAC, ...data] }, {}) })

  it('変わったバイトの位置を返す。長さが違えば、長い方の範囲で比べる', () => {
    assert.deepEqual(changedIndices([1, 2, 3], [1, 9, 3]), [1])
    assert.deepEqual(changedIndices([1, 2], [1, 2, 3]), [2])
  })

  it('検知でバイトが変われば、その位置と時刻が出る。初めて届いたとき・同じ値のときは出ない', () => {
    assert.deepEqual(diffSnapshot(null, snap(0, [0x00, 0x10])), [])
    assert.deepEqual(diffSnapshot(snap(0, [0x00, 0x10]), snap(1, [0x00, 0x10])), [])
    assert.deepEqual(diffSnapshot(snap(0, [0x00, 0x10]), snap(2, [0x40, 0x10])), [{ t: 2, key: 'メーカー 0x0969', changed: [6], hex: '** ** ** ** ** ** 40 10' }])
  })
})
