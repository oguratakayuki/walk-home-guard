/**
 * Recording を SensorSource として流す PlaybackSource（src/sensors/PlaybackSource.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - 音・動き・ハートビートが、時刻の順に混ざって流れる（受け取る側が順番を前提にできる）
 * - 音のサンプルが、欠けも重なりもなく、ちょうど1回ずつ届く（特徴量の計算で窓がずれない前提）
 * - 動きのサンプルが、すべて元の値のまま届く
 * - stop() で止まり、start() の Promise が完了する（画面で「停止」を押したときの動き）
 * - speed を指定すると、その速さに合わせて待つ（等倍・高速の再生）
 *
 * RSpec でいえば、SensorSource という「共通の振る舞い」（shared_examples）の最初の実装を確かめるもの。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { PlaybackSource } from '../../src/sensors/PlaybackSource.ts'
import type { SensorEvent } from '../../src/sensors/SensorSource.ts'
import { synthesize } from '../../src/sensors/synthetic.ts'

// 2.5秒・音 8kHz（20,000 サンプル）・動き 60Hz（150件）
const recording = synthesize([{ durationSec: 2.5, gait: 'walk', sound: 'street' }], { sampleRate: 8000 })

/** speed = Infinity で最後まで流し、届いたイベントを配列で返す */
async function playAll(options = {}): Promise<SensorEvent[]> {
  const events: SensorEvent[] = []
  await new PlaybackSource('test', recording, { speed: Infinity, ...options }).start((e) => events.push(e))
  return events
}

describe('PlaybackSource：流れる内容', () => {
  it('スマホの操作（#103）も、時刻の順に、ほかのイベントの間に挟まって届く', async () => {
    const withHandling = { ...recording, handling: [{ t: 1, action: 'visible' as const }, { t: 1.7, action: 'touch' as const }] }
    const events: SensorEvent[] = []
    await new PlaybackSource('test', withHandling, { speed: Infinity }).start((e) => events.push(e))
    const handling = events.flatMap((e) => (e.kind === 'handling' ? [e] : []))
    assert.deepEqual(handling.map(({ t, action }) => ({ t, action })), withHandling.handling)
    for (let i = 1; i < events.length; i++) assert.ok(events[i].t >= events[i - 1].t)
  })

  it('接近センサー（#37）の知らせも、時刻の順に、ほかのイベントの間に挟まって届く', async () => {
    const proximity = [
      { t: 0.4, device: 'switchbot-presence', state: 'absent' as const },
      { t: 2, device: 'switchbot-presence', state: 'present' as const },
    ]
    const events: SensorEvent[] = []
    await new PlaybackSource('test', { ...recording, proximity }, { speed: Infinity }).start((e) => events.push(e))
    // flatMap で、接近センサーの知らせだけを取り出し、kind を外して比べる。Ruby の filter_map
    const received = events.flatMap((e) => (e.kind === 'proximity' ? [{ t: e.t, device: e.device, state: e.state }] : []))
    assert.deepEqual(received, proximity)
    for (let i = 1; i < events.length; i++) assert.ok(events[i].t >= events[i - 1].t)
  })

  it('位置・気圧・衛星（#185）も、時刻の順に、ほかのイベントの間に挟まって届く', async () => {
    const extra = {
      position: [{ t: 0.3, latitude: 33.59, longitude: 130.4, accuracyM: 8 }],
      pressure: [{ t: 0.3, hPa: 1012 }, { t: 1.3, hPa: 1013 }],
      gnss: [{ t: 2.2, visible: 20, used: 9, maxCn0: 35 }],
    }
    const events: SensorEvent[] = []
    await new PlaybackSource('test', { ...recording, ...extra }, { speed: Infinity }).start((e) => events.push(e))
    const kinds = events.flatMap((e) => (e.kind === 'position' || e.kind === 'pressure' || e.kind === 'gnss' ? [`${e.kind}@${e.t}`] : []))
    assert.deepEqual(kinds, ['position@0.3', 'pressure@0.3', 'pressure@1.3', 'gnss@2.2'])
    for (let i = 1; i < events.length; i++) assert.ok(events[i].t >= events[i - 1].t)
  })

  it('イベントの時刻は、前のイベントより前に戻らない', async () => {
    const events = await playAll()
    for (let i = 1; i < events.length; i++) assert.ok(events[i].t >= events[i - 1].t)
  })

  it('音のかたまりをつなぐと、元の音と完全に一致する（最後のかたまりだけ短い）', async () => {
    const chunks = (await playAll({ chunkSize: 1024 })).flatMap((e) => (e.kind === 'audio' ? [e] : []))
    // 20,000 = 1024 × 19 + 544
    assert.equal(chunks.length, 20)
    assert.equal(chunks.at(-1)?.samples.length, 544)

    const joined = new Float32Array(recording.audio.length)
    for (const chunk of chunks) joined.set(chunk.samples, Math.round(chunk.t * chunk.sampleRate))
    assert.deepEqual(joined, recording.audio)
  })

  it('動きのサンプルは、すべて元の値のまま届く', async () => {
    // `e.kind === 'motion'` で絞り込んだあとは、TypeScript が e を MotionEvent として扱う
    const motion = (await playAll()).flatMap((e) => (e.kind === 'motion' ? [e] : []))
    assert.equal(motion.length, recording.motion.length)
    motion.forEach(({ t, accel, rotationRate }, i) => {
      assert.deepEqual({ t, accel, rotationRate }, recording.motion[i])
    })
  })

  it('ハートビートは 0秒から指定の間隔で、長さを超えない範囲で届く', async () => {
    const beats = (await playAll({ heartbeatIntervalSec: 1 })).filter((e) => e.kind === 'heartbeat')
    assert.deepEqual(
      beats.map((e) => e.t),
      [0, 1, 2],
    )
  })
})

describe('PlaybackSource：止める・速さ', () => {
  it('stop() を呼ぶと、それ以降のイベントは届かず、start() が完了する', async () => {
    const source = new PlaybackSource('test', recording, { speed: 1 })
    const events: SensorEvent[] = []
    // 等倍だと最後まで 2.5秒かかる。最初のイベントで止めれば、すぐに終わるはず
    const started = Date.now()
    await source.start((e) => {
      events.push(e)
      source.stop()
    })
    assert.equal(events.length, 1)
    assert.ok(Date.now() - started < 500)
  })

  it('speed = 25 なら、2.5秒の録音を約 0.1秒かけて流す', async () => {
    const started = Date.now()
    await new PlaybackSource('test', recording, { speed: 25 }).start(() => {})
    const elapsed = Date.now() - started
    // タイマーの誤差があるので、下限だけを厳しく見る（速すぎる＝待っていない、を見つけたい）
    assert.ok(elapsed >= 90, `${elapsed}ms`)
    assert.ok(elapsed < 1000, `${elapsed}ms`)
  })
})
