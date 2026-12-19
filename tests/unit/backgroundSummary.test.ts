/**
 * Spike #25 の記録の要約（src/spike/background/summary.ts）のテスト。
 *
 * [このファイルが担保すること]
 * 実機の試験の結果を読み違えないこと。特に、次の3つを見分けられる。
 * - 画面オフでも、音がその場で届き続けた（検知が動く）
 * - 画面オフの間の音は取れていたが、画面をつけたときにまとめて届いた（遅れが大きい。検知はその場では動かない）
 * - 画面オフの間、音が届かなかった（途切れ）
 *
 * 実機での結果は、手で作った記録では確かめられないので、docs/pm/spike-25-background.md に残す。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type BlockRecord, formatSummary, hiddenIntervals, type Session, summarize } from '../../src/spike/background/summary.ts'

const START = 1_000_000

/** 0〜seconds 秒の音のかたまりを作る。arrive(seq) は、そのかたまりが画面側に届いた時刻（ミリ秒）。null なら届かない */
function blocks(seconds: number, arrive: (seq: number) => number | null, motion = 30): BlockRecord[] {
  const result: BlockRecord[] = []
  for (let seq = 0; seq < seconds / 0.5; seq++) {
    const wall = arrive(seq)
    if (wall !== null) result.push({ seq, wall, rmsDb: -40, motion, visible: true })
  }
  return result
}

/** その場で届く（かたまりの終わりから 20ms 後） */
const onTime = (seq: number) => START + (seq + 1) * 500 + 20

/** 60〜660秒の 10分間、画面を消した記録 */
function session(blockList: BlockRecord[], ticks: number[] = []): Session {
  return {
    mode: 'test',
    startedAt: START,
    blocks: blockList,
    ticks,
    visibility: [
      { wall: START + 60_000, visible: false },
      { wall: START + 660_000, visible: true },
    ],
    audioStates: [],
  }
}

describe('summarize：画面オフでの計測の要約', () => {
  it('画面オフでも音がその場で届き続けたら、届いた割合 100%・遅れ 1秒未満・途切れ 1秒以下', () => {
    const ticks = Array.from({ length: 720 }, (_, i) => START + (i + 1) * 1000)
    const summary = summarize(session(blocks(720, onTime), ticks))
    const hidden = summary.hidden!
    assert.equal(hidden.durationSec, 600)
    assert.equal(hidden.audioBlocks, 1200)
    assert.equal(hidden.audioCoverage, 1)
    assert.ok(hidden.maxLagSec < 1)
    assert.ok(hidden.maxAudioGapSec <= 0.5)
    assert.equal(hidden.motionRateHz, 60) // 0.5秒ごとに 30回
    assert.equal(hidden.ticks, 600)
  })

  it('画面オフの間の音が、画面をつけたときにまとめて届いたら、届いた割合は 100% だが、遅れが 10分近くになる', () => {
    // 音の取り込み（オーディオのスレッド）は動いていたが、画面側（メインスレッド）が止まっていた場合
    const arrive = (seq: number) => {
      const t = onTime(seq)
      return t > START + 60_000 && t < START + 660_000 ? START + 660_100 : t
    }
    const hidden = summarize(session(blocks(720, arrive))).hidden!
    assert.equal(hidden.audioCoverage, 1)
    assert.ok(hidden.maxLagSec > 590, `${hidden.maxLagSec}`)
  })

  it('画面オフの間に音が届かなければ、届いた割合 0% で、途切れが 10分になる', () => {
    const arrive = (seq: number) => {
      const t = onTime(seq)
      return t > START + 60_000 && t < START + 660_000 ? null : t
    }
    const hidden = summarize(session(blocks(720, arrive), [])).hidden!
    assert.equal(hidden.audioBlocks, 0)
    assert.equal(hidden.audioCoverage, 0)
    assert.equal(hidden.maxAudioGapSec, 600)
    assert.equal(hidden.maxMotionGapSec, 600)
  })

  it('加速度だけが止まったら、音は 100% で、加速度の途切れが 10分になる', () => {
    const list = blocks(720, onTime).map((b) => {
      const t = START + (b.seq + 1) * 500
      return t >= START + 60_000 && t < START + 660_000 ? { ...b, motion: 0 } : b
    })
    const hidden = summarize(session(list)).hidden!
    assert.equal(hidden.audioCoverage, 1)
    assert.ok(hidden.maxMotionGapSec >= 599.5, `${hidden.maxMotionGapSec}`)
    assert.equal(hidden.motionRateHz, 0)
  })

  it('画面を消したまま終えたら、最後の記録までを「画面オフの間」とする。消さなければ hidden は null', () => {
    const s = session(blocks(120, onTime))
    s.visibility = [{ wall: START + 60_000, visible: false }]
    assert.deepEqual(hiddenIntervals(s, START + 120_000), [[START + 60_000, START + 120_000]])
    assert.equal(summarize({ ...s, visibility: [] }).hidden, null)
  })

  it('要約の文字には、方法・全体・画面オフの間の数値が入る（Issue に貼る用）', () => {
    const text = formatSummary(summarize(session(blocks(720, onTime))))
    assert.match(text, /方法：test（AudioContext が止められた回数：0）/)
    assert.match(text, /画面オフの間：600秒、音 1200件（100\.0%）/)
  })
})
