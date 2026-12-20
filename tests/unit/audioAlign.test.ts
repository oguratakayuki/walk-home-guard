/**
 * 音のかたまりを共通の時計にそろえる（src/sensors/audioAlign.ts、#14）の単体テスト。
 *
 * 何を：かたまりの時刻と、それまでに渡したサンプルの数がずれたときに、無音で埋める・重なりを捨てる、を
 *       決めた幅（既定 0.05秒）を境に行うこと。幅の中のゆらぎでは何もしないこと。
 * 何のために：音の特徴量は「渡したサンプルの数」で時刻を数えるので、実機でマイクの開始が遅れる・途切れると、
 *            動きの特徴量と時刻が合わなくなり、音と動きの待ち合わせ（パイプライン）がずれる。
 * 何を担保するか：埋めたあと・捨てたあとの「渡したサンプルの数」が、かたまりの時刻と一致する。
 *                再生（時刻がサンプルの数とちょうど合う）では、何も変えない。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AudioAligner } from '../../src/sensors/audioAlign.ts'

/** 分かりやすさのため、サンプリング周波数は 1000Hz（1サンプル = 1ms）で考える */
const RATE = 1000
const chunk = (length: number, value = 1) => new Float32Array(length).fill(value)
/** align が返す並びを、[長さ, 先頭の値] の組にする（無音は値 0） */
const shape = (blocks: Iterable<Float32Array>) => [...blocks].map((b) => [b.length, b[0] ?? null])

describe('AudioAligner：時刻どおりに届けば、何もしない', () => {
  it('再生のように、かたまりの時刻がサンプルの数とちょうど合うときは、そのまま渡す', () => {
    const aligner = new AudioAligner(RATE)
    assert.deepEqual(shape(aligner.align(0, chunk(100))), [[100, 1]])
    assert.deepEqual(shape(aligner.align(0.1, chunk(100))), [[100, 1]])
    assert.equal(aligner.filledSamples, 0)
  })

  it('幅（0.05秒）の中のゆらぎでは、埋めも捨てもしない（届く時刻の揺れで補正を繰り返さない）', () => {
    const aligner = new AudioAligner(RATE)
    aligner.align(0, chunk(100))
    assert.deepEqual(shape(aligner.align(0.14, chunk(100))), [[100, 1]]) // 期待は 0.1秒。0.04秒遅い
    assert.deepEqual(shape(aligner.align(0.16, chunk(100))), [[100, 1]]) // 期待は 0.2秒。0.04秒早い
    assert.equal(aligner.filledSamples + aligner.droppedSamples, 0)
  })
})

describe('AudioAligner：遅れ・途切れは、無音で埋める', () => {
  it('マイクの開始が 0.3秒遅れたら、最初に 0.3秒の無音を渡してから、かたまりを渡す', () => {
    const aligner = new AudioAligner(RATE)
    assert.deepEqual(shape(aligner.align(0.3, chunk(100))), [[300, 0], [100, 1]])
    // 次のかたまりは 0.4秒から。そろったので、そのまま
    assert.deepEqual(shape(aligner.align(0.4, chunk(100))), [[100, 1]])
  })

  it('4.6秒の途切れ（#25 の実機）は、1秒ずつの無音に分けて埋める（大きな配列を一度に作らない）', () => {
    const aligner = new AudioAligner(RATE)
    aligner.align(0, chunk(100))
    assert.deepEqual(shape(aligner.align(4.7, chunk(100))), [[1000, 0], [1000, 0], [1000, 0], [1000, 0], [600, 0], [100, 1]])
    assert.equal(aligner.filledSamples, 4600)
  })
})

describe('AudioAligner：早く届いた分は、重なりを捨てる', () => {
  it('音の時計が進み、期待より 0.08秒早く届いたら、もう渡した時刻と重なる 80 サンプルを捨てる', () => {
    const aligner = new AudioAligner(RATE)
    aligner.align(0, chunk(1000)) // 0〜1秒を渡した
    assert.deepEqual(shape(aligner.align(0.92, chunk(100, 2))), [[20, 2]])
    assert.equal(aligner.droppedSamples, 80)
    // 次は 1.02秒からを期待する
    assert.deepEqual(shape(aligner.align(1.02, chunk(100))), [[100, 1]])
  })

  it('かたまり全体が、もう渡した時刻に入っていれば、何も渡さない', () => {
    const aligner = new AudioAligner(RATE)
    aligner.align(0, chunk(1000))
    assert.deepEqual(shape(aligner.align(0.5, chunk(100))), [])
  })
})
