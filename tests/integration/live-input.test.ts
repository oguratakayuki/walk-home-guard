/**
 * 【結合テスト】機能1・2：マイクと加速度・ジャイロの入力（docs/01-features.md）
 *
 * [実現したい機能]
 * 実機では、音と動きが別々の仕組みで届く。次のことが起きても、判定がずれたり止まったりしない。
 * - マイクが動き出すのが、動きより遅れる（最初の音のかたまりが 0.3秒などで届く）
 * - AudioContext が止められ、音が途切れる（#25 の実機で 4.6秒。そのあと自動で再開する）
 * - 片方のセンサーが止まったら、画面に知らせる（見守り画面 #15 が受け取る）
 *
 * [このファイルが担保すること]
 * 合成シナリオを、実機のように「最初の音が遅れる」「途中で音が途切れる」形に崩してから、
 * 実機と同じ経路（入力 → detect → DetectionPipeline）で流したときに、
 * - 0.5秒ごとの判定が途切れずに出て、音と動きの特徴量の時刻がそろっている
 * - 警戒レベルの変わり方が、崩していない流し方と同じ（遅れ・途切れで誤検知しない、検知が遅れない）
 * - 音が途切れた間に「音が止まった」、戻ったら「届いている」と知らせる
 *
 * 実機のマイク・センサーそのもの（MicSource・MotionSource）は、ブラウザでしか動かないので、
 * 実機で確かめる（解析ビューの「この端末のマイクとセンサー」。結果は #14 に記録する）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DetectionPipeline, type PipelineTick } from '../../src/core/pipeline.ts'
import { detect } from '../../src/sensors/detect.ts'
import type { SensorHealth } from '../../src/sensors/health.ts'
import { PlaybackSource } from '../../src/sensors/PlaybackSource.ts'
import type { SensorEvent, SensorListener, SensorSource } from '../../src/sensors/SensorSource.ts'
import { type ScenarioName, synthesizeScenario } from '../../src/sensors/synthetic.ts'
import { runScenario } from './scenario.ts'

/** 中の入力から、drop が true を返すイベントを落として流す（実機での遅れ・途切れのまね） */
class LossySource implements SensorSource {
  readonly name = 'lossy'
  private readonly inner: SensorSource
  private readonly drop: (event: SensorEvent) => boolean

  constructor(inner: SensorSource, drop: (event: SensorEvent) => boolean) {
    this.inner = inner
    this.drop = drop
  }

  start(listener: SensorListener): Promise<void> {
    return this.inner.start((event) => {
      if (!this.drop(event)) listener(event)
    })
  }

  stop(): void {
    this.inner.stop()
  }
}

/** 音のかたまりのうち、時刻が [from, to) に入るものの中身を 0 にする（Android が裏に回ったアプリに渡す無音のまね） */
class SilencingSource implements SensorSource {
  readonly name = 'silencing'
  private readonly inner: SensorSource
  private readonly from: number
  private readonly to: number

  constructor(inner: SensorSource, from: number, to: number) {
    this.inner = inner
    this.from = from
    this.to = to
  }

  start(listener: SensorListener): Promise<void> {
    return this.inner.start((event) => {
      if (event.kind === 'audio' && event.t >= this.from && event.t < this.to) {
        listener({ ...event, samples: new Float32Array(event.samples.length) })
      } else {
        listener(event)
      }
    })
  }

  stop(): void {
    this.inner.stop()
  }
}

/** 音のかたまりのうち、時刻が [from, to) に入るものを落とす */
const dropAudio = (from: number, to: number) => (event: SensorEvent) => event.kind === 'audio' && event.t >= from && event.t < to

async function runLossy(name: ScenarioName, drop: (event: SensorEvent) => boolean) {
  const recording = synthesizeScenario(name)
  const pipeline = new DetectionPipeline(recording.sampleRate)
  const ticks: PipelineTick[] = []
  const health: SensorHealth[] = []
  const source = new LossySource(new PlaybackSource('test', recording, { speed: Infinity }), drop)
  await detect(source, pipeline, (tick) => ticks.push(tick), (h) => health.push(h))
  return { ticks, health }
}

/** レベルが変わった時刻とレベル（例：['62:0', '72:2']） */
const changes = (ticks: PipelineTick[]) => ticks.filter((t) => t.alert.changed).map((t) => `${t.t}:${t.alert.level}`)

describe('機能1・2：マイクと動きの入力 — マイクの開始が 0.3秒遅れる', () => {
  it('判定は 0.5秒ごとに出て、音と動きの特徴量の時刻がそろっている', async () => {
    const { ticks } = await runLossy('normalWalk', dropAudio(0, 0.3))
    const clean = await runScenario('normalWalk')
    assert.ok(ticks.every((tick) => tick.audio.t === tick.motion.t))
    // 遅れのない流し方と、同じ時刻に判定が出る（抜けがない）
    assert.deepEqual(
      ticks.map((tick) => tick.t),
      clean.ticks.map((tick) => tick.t),
    )
  })

  it('急に走り出し、叫び声のシナリオで、警戒レベルの変わり方が遅れのない流し方と同じ', async () => {
    const lossy = await runLossy('suddenRunAndScream', dropAudio(0, 0.3))
    const clean = await runScenario('suddenRunAndScream')
    assert.deepEqual(changes(lossy.ticks), changes(clean.ticks))
  })
})

describe('機能1・2：マイクと動きの入力 — 歩いている途中で、音が 4.6秒途切れる（80〜84.6秒）', () => {
  it('途切れの間も、判定は 0.5秒ごとに出続け、時刻がそろっている（途切れた分は無音として扱う）', async () => {
    const { ticks } = await runLossy('normalWalk', dropAudio(80, 84.6))
    const clean = await runScenario('normalWalk')
    assert.ok(ticks.every((tick) => tick.audio.t === tick.motion.t))
    assert.deepEqual(
      ticks.map((tick) => tick.t),
      clean.ticks.map((tick) => tick.t),
    )
  })

  it('無音になっても誤検知しない（キャリブレーションのあと、ずっと Lv.0）', async () => {
    const { ticks } = await runLossy('normalWalk', dropAudio(80, 84.6))
    assert.deepEqual(changes(ticks), ['62:0'])
  })

  it('途切れて 2秒を超えたら「音が止まった」、戻ったら「届いている」と知らせる', async () => {
    const { health } = await runLossy('normalWalk', dropAudio(80, 84.6))
    const audio = health.map((h) => `${h.t}:${h.audioStalled ? '止' : '動'}`)
    // 最初の確かめ（0秒）・83秒のハートビートで止まった（最後の音は 80秒の手前）・85秒で戻った
    assert.deepEqual(audio, ['0:動', '83:止', '85:動'])
    assert.ok(health.every((h) => !h.motionStalled))
  })
})

describe('機能1・2：マイクと動きの入力 — 画面を消して、Android が 0 だけの音を渡す（80〜90秒）', () => {
  it('かたまりは届いていても「音が止まった」と知らせ、誤検知はしない', async () => {
    const recording = synthesizeScenario('normalWalk')
    const pipeline = new DetectionPipeline(recording.sampleRate)
    const ticks: PipelineTick[] = []
    const health: SensorHealth[] = []
    const source = new SilencingSource(new PlaybackSource('test', recording, { speed: Infinity }), 80, 90)
    await detect(source, pipeline, (tick) => ticks.push(tick), (h) => health.push(h))
    assert.deepEqual(
      health.map((h) => `${h.t}:${h.audioStalled ? '止' : '動'}`),
      ['0:動', '83:止'],
    )
    assert.deepEqual(changes(ticks), ['62:0'])
  })
})
