/**
 * 検知のパイプライン（src/core/pipeline.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - 音と動きの特徴量を、同じ時刻どうしで待ち合わせて、0.5秒ごとに1件の判定にする
 *   （動きの窓がたまる 2秒後から。それより前の音だけの時刻は、判定にしない）
 * - 音と動きが届く順番によらず、同じ判定になる（実機では、どちらが先に届くか決まっていない）
 * - 片方の入力が止まっても、待ち合わせの待ちが増え続けない（直近 10秒分だけ残す）
 * - 「解除」が、警戒レベルの状態機械に届く
 * - 「普段の状態」は歩いている間だけ覚える（止まっている間は、キャリブレーションが終わらない。#56）
 *
 * 単体テスト：雑音と静止の、中身に意味のない入力で、待ち合わせの仕組みだけを確かめる。
 * 合成シナリオを最後まで流したときのスコアとレベルは、結合テスト tests/integration/replay.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DetectionPipeline, type PipelineTick } from '../../src/core/pipeline.ts'
import { createGaussian, createRng } from '../../src/core/random.ts'
import type { MotionSample } from '../../src/core/signals.ts'

const SAMPLE_RATE = 8000 // テストを速くするため、マイク（48kHz）より低くする
const CHUNK = 512
const MOTION_HZ = 60

/** durationSec 秒分の、弱い雑音の音のかたまり（CHUNK サンプルずつ） */
function audioChunks(durationSec: number): Float32Array[] {
  const gaussian = createGaussian(createRng(3))
  const total = Math.round(durationSec * SAMPLE_RATE)
  return Array.from({ length: Math.ceil(total / CHUNK) }, (_, i) =>
    Float32Array.from({ length: Math.min(CHUNK, total - i * CHUNK) }, () => 0.01 * gaussian()),
  )
}

/** fromSec〜toSec 秒の、机に置いたままの動き（60Hz） */
function stillMotion(fromSec: number, toSec: number): MotionSample[] {
  const gaussian = createGaussian(createRng(4))
  const first = Math.ceil(fromSec * MOTION_HZ)
  const last = Math.floor(toSec * MOTION_HZ)
  return Array.from({ length: last - first + 1 }, (_, i) => ({
    t: (first + i) / MOTION_HZ,
    accel: { x: 0.02 * gaussian(), y: 0.02 * gaussian(), z: 9.81 + 0.02 * gaussian() },
    rotationRate: { x: 0.1 * gaussian(), y: 0.1 * gaussian(), z: 0.1 * gaussian() },
  }))
}

/** fromSec〜toSec 秒の、歩いている動き（60Hz）。上下に 1.8Hz で揺れる。リズムだけ分かればよいので、ほかの揺れは入れない */
function walkingMotion(fromSec: number, toSec: number): MotionSample[] {
  return stillMotion(fromSec, toSec).map((m) => ({
    ...m,
    accel: { ...m.accel, z: m.accel.z + 1.5 * Math.sin(2 * Math.PI * 1.8 * m.t) },
  }))
}

/** 音と動きを、時刻の順に混ぜて渡す（PlaybackSource と同じ順番） */
function pushInterleaved(pipeline: DetectionPipeline, chunks: Float32Array[], motion: MotionSample[]): PipelineTick[] {
  const ticks: PipelineTick[] = []
  let m = 0
  chunks.forEach((chunk, i) => {
    const chunkT = (i * CHUNK) / SAMPLE_RATE
    while (m < motion.length && motion[m].t < chunkT) ticks.push(...pipeline.pushMotion(motion[m++]))
    ticks.push(...pipeline.pushAudio(chunk))
  })
  while (m < motion.length) ticks.push(...pipeline.pushMotion(motion[m++]))
  return ticks
}

describe('DetectionPipeline：音と動きの待ち合わせ', () => {
  it('動きの窓がたまる 2秒後から、0.5秒ごとに1件。音と動きの時刻がそろっている', () => {
    const ticks = pushInterleaved(new DetectionPipeline(SAMPLE_RATE), audioChunks(4.2), stillMotion(0, 4.2))
    assert.deepEqual(
      ticks.map((t) => t.t),
      [2, 2.5, 3, 3.5, 4],
    )
    for (const tick of ticks) {
      assert.equal(tick.audio.t, tick.t)
      assert.equal(tick.motion.t, tick.t)
      assert.equal(tick.x.length, 9)
      assert.equal(tick.anomaly.t, tick.t)
      // 最初の 60秒はキャリブレーション中なので、レベルはまだない
      assert.equal(tick.anomaly.calibrating, true)
      assert.equal(tick.alert.level, null)
    }
  })

  it('音を全部先に渡しても、動きを全部先に渡しても、混ぜて渡したときと同じ判定になる', () => {
    const chunks = audioChunks(4.2)
    const motion = stillMotion(0, 4.2)
    const summary = (ticks: PipelineTick[]) => ticks.map((t) => [t.t, ...t.x])

    const interleaved = pushInterleaved(new DetectionPipeline(SAMPLE_RATE), chunks, motion)

    const audioFirst = new DetectionPipeline(SAMPLE_RATE)
    const a = [...chunks.flatMap((c) => audioFirst.pushAudio(c)), ...motion.flatMap((s) => audioFirst.pushMotion(s))]

    const motionFirst = new DetectionPipeline(SAMPLE_RATE)
    const b = [...motion.flatMap((s) => motionFirst.pushMotion(s)), ...chunks.flatMap((c) => motionFirst.pushAudio(c))]

    assert.deepEqual(summary(a), summary(interleaved))
    assert.deepEqual(summary(b), summary(interleaved))
  })

  it('動きが止まっても、音の待ちは直近 10秒分（20件）しか残さない', () => {
    // 動きのセンサーが 30秒止まっている間、音だけが届く。そのあと、止まっていた間の動きがまとめて届いたとする
    const pipeline = new DetectionPipeline(SAMPLE_RATE)
    const duringStop = audioChunks(30.2).flatMap((c) => pipeline.pushAudio(c))
    assert.equal(duringStop.length, 0)
    const ticks = stillMotion(0, 30.2).flatMap((s) => pipeline.pushMotion(s))
    // 残っていた音は 20.5〜30秒の 20件だけ。それより古い時刻は、判定にしない
    assert.equal(ticks.length, 20)
    assert.equal(ticks[0].t, 20.5)
    assert.equal(ticks.at(-1)!.t, 30)
  })

  it('音と動きのサンプリング周波数の情報を持つ（つなぐ側で、届いた音と合っているかを確かめる）', () => {
    assert.equal(new DetectionPipeline(44100).sampleRate, 44100)
  })
})

describe('DetectionPipeline：解除', () => {
  it('キャリブレーションのあと「解除」を押すと、Lv.0 で、上げるのを止めている状態になる', () => {
    // キャリブレーションを 1秒（歩いて 2件）に縮めて、すぐにレベルが出るようにする
    const pipeline = new DetectionPipeline(SAMPLE_RATE, { anomaly: { calibrationSec: 1 } })
    const ticks = pushInterleaved(pipeline, audioChunks(4.2), walkingMotion(0, 4.2))
    assert.equal(ticks.at(-1)!.alert.level, 0)
    const dismissed = pipeline.dismiss(4)
    assert.equal(dismissed.level, 0)
    assert.equal(dismissed.suppressed, true)
  })
})

describe('DetectionPipeline：歩いている間だけ覚える（#56）', () => {
  it('止まっている間は、キャリブレーションが終わらない（レベルは null のまま）。歩き出すと、歩いた件数で終わる', () => {
    // 止まっている間に「普段」を覚えると、歩き出しただけで「普段と違う」になってしまう
    const pipeline = new DetectionPipeline(SAMPLE_RATE, { anomaly: { calibrationSec: 1 } })
    const still = pushInterleaved(pipeline, audioChunks(4.2), stillMotion(0, 4.2))
    assert.ok(still.length > 0)
    assert.ok(still.every((t) => t.activity.activity === 'still' && t.anomaly.calibrating && t.alert.level === null))
  })

  it('歩いていれば、1秒（2件）でキャリブレーションが終わり、3件目からレベルが出る', () => {
    const pipeline = new DetectionPipeline(SAMPLE_RATE, { anomaly: { calibrationSec: 1 } })
    const ticks = pushInterleaved(pipeline, audioChunks(4.2), walkingMotion(0, 4.2))
    assert.ok(ticks.every((t) => t.activity.activity === 'walk'))
    assert.deepEqual(
      ticks.map((t) => t.anomaly.calibrating),
      [true, true, ...ticks.slice(2).map(() => false)],
    )
  })
})
