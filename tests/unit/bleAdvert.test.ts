/**
 * Bluetooth の電波の中身の読み方（src/core/bleAdvert.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #37、開発用の BLE の画面）
 * - メーカーの番号は、10進（'2409'）でも 16進（'0x0969'）でも、同じ SwitchBot として読む
 * - サービスの UUID は、Bluetooth の基本の形なら 16 ビットの番号（fd3d）に縮める
 * - SwitchBot のメーカーのデータの先頭 6バイト（MAC アドレス）は、表示で伏せる
 * - SwitchBot の種類の文字を、サービスのデータの先頭のバイトから読む（名前を流さない機器を見分けるため）
 * - 名前のない電波が届いても、覚えた名前を消さない
 * - 前の値から変わったバイトの位置を、正しく返す。初めて届いたときは変化にしない
 *   （センサーの前で手を振って、「検知」が入るバイトを探すため）
 *
 * 電波を受け取る部分（src/sensors/bleScan.ts）は Android のプラグインに依存するので、実機で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  type AdvertSnapshot,
  changedIndices,
  changeLine,
  diffSnapshot,
  firstSeen,
  keepName,
  looksLikeSwitchBot,
  parseCompanyId,
  readPresence,
  shortUuid,
  switchBotTypeChar,
  toFields,
  toHex,
} from '../../src/core/bleAdvert.ts'

describe('bleAdvert：名前を流さない機器を見分ける', () => {
  it('サービスのデータの先頭のバイトの下 7ビットを、種類の文字にする。先頭のビットは落とす。読めなければ null', () => {
    assert.equal(switchBotTypeChar(toFields({}, { fd3d: [0x54, 0x00] })), 'T') // 0x54 は 'T'
    assert.equal(switchBotTypeChar(toFields({}, { fd3d: [0xd4, 0x00] })), 'T') // 先頭のビットが立っていても 'T'
    assert.equal(switchBotTypeChar(toFields({}, { fd3d: [0x01] })), null) // 表示できない文字
    assert.equal(switchBotTypeChar(toFields({ '2409': [1, 2] }, {})), null) // サービスのデータがない
  })

  it('名前のない電波が届いても、前の名前を使う。新しい名前があれば、そちらにする', () => {
    assert.equal(keepName('WoPresence', null), 'WoPresence')
    assert.equal(keepName(null, 'WoPresence'), 'WoPresence')
    assert.equal(keepName(null, null), null)
  })
})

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

describe('bleAdvert：履歴の行（コピーして PM が貼る形）', () => {
  it('時刻・名前・データの名前・変わった位置・16進を1行にする。受け取り始めは「（初め）」', () => {
    const t = new Date(2026, 11, 28, 15, 19, 7).getTime()
    const field = toFields({ '2409': [...MAC, 0x39, 0xcc, 0x00, 0x42, 0x00, 0x84] }, {})[0]
    assert.equal(changeLine({ t, key: field.key, changed: [9], hex: toHex(field) }, 'WoPresence'), '15:19:07 WoPresence メーカー 0x0969：9 → ** ** ** ** ** ** 39 cc 00 42 00 84')
    const [first] = firstSeen({ t, name: 'WoPresence', rssi: -32, fields: [field] })
    assert.equal(changeLine(first, 'WoPresence'), '15:19:07 WoPresence メーカー 0x0969：（初め） → ** ** ** ** ** ** 39 cc 00 42 00 84')
  })
})

describe('bleAdvert：人感センサーPro の状態（実機の受け取りから読んだ仮説）', () => {
  // 2026-12-28 15:47:49 の実機の受け取り。手を振った直後に、検知の印が立ち、秒数が 0 に戻った
  const before = toFields({ '2409': [...MAC, 0x3c, 0x8c, 0x05, 0x03, 0x00, 0x84] }, {})
  const after = toFields({ '2409': [...MAC, 0x3d, 0xcc, 0x00, 0x00, 0x00, 0x84] }, {})

  it('7バイト目の 0x40 の位で検知中かを、8・9バイト目で状態が変わってからの秒数を読む', () => {
    assert.deepEqual(readPresence('WoPresence', before), { detected: false, secondsSinceChange: 0x0503, changeCount: 0x3c, unknown11: 0x84 })
    assert.deepEqual(readPresence('WoPresence', after), { detected: true, secondsSinceChange: 0, changeCount: 0x3d, unknown11: 0x84 })
  })

  it('WoPresence でない・データが短いときは読まない（ほかの機種は形が違う）', () => {
    assert.equal(readPresence('WoHand', after), null)
    assert.equal(readPresence(null, after), null)
    assert.equal(readPresence('WoPresence', toFields({ '2409': [...MAC, 0x3d] }, {})), null)
  })
})
