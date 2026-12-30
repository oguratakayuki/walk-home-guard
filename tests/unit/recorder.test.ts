/**
 * 記録モードでの記録のため方（src/sensors/recorder.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #21）
 * - 動き・速さ（と精度）・操作・接近センサー（#37）・音の特徴量・ラベルを、届いた順にためて Recording にできる
 * - 位置・気圧・衛星（#185）もためる。途中で取り出した分（drain）をつなげても、同じになる
 * - 速さの付いていない位置は残さない（判定で使わないため）。ただし前の位置からの距離があれば残す（#118）
 * - 生の音は、スイッチがオフなら残さない（他人の声を残さない）。オンでも上限の長さで止まり、特徴量は残り続ける
 * - 記録の途中で、増えた分だけを取り出せる（drain）。取り出した分をつなげる（assembleRecording）と、
 *   まとめて作った Recording と同じになる（端末の中に少しずつ保存し、途中で止められても残すため。recordingStore.ts）
 *
 * 単体テスト：イベントと判定の結果を手で作って渡す。記録を再生して元の判定に戻るかは、
 * 結合テスト tests/integration/replay.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { PipelineTick } from '../../src/core/pipeline.ts'
import { assembleRecording, Recorder } from '../../src/sensors/recorder.ts'

const motionEvent = (t: number) =>
  ({ kind: 'motion', t, accel: { x: 0, y: 0, z: 9.8 }, rotationRate: { x: 0, y: 0, z: 0 } }) as const
const audioEvent = (t: number, length: number) => ({ kind: 'audio', t, sampleRate: 1000, samples: new Float32Array(length).fill(0.5) }) as const
/** 音の特徴量だけを持つ、判定の結果の偽物 */
const tick = (t: number) => ({ audio: { t, rmsDb: -40, centroidHz: 1000, highRatio: 0.1, fluxDb: 1, snrDb: 1 } }) as unknown as PipelineTick

describe('Recorder：ためて Recording にする', () => {
  it('動き・速さ・操作・音の特徴量・ラベルをためる。速さの付いていない位置は残さない', () => {
    const recorder = new Recorder(1000)
    recorder.labels.switchTo('foot', 0)
    recorder.onEvent(motionEvent(0.1))
    recorder.onEvent({ kind: 'speed', t: 1, speedMps: 1.3, accuracyM: 6 })
    recorder.onEvent({ kind: 'speed', t: 2, speedMps: null })
    recorder.onEvent({ kind: 'handling', t: 2.2, action: 'touch' })
    recorder.onEvent({ kind: 'proximity', t: 2.3, device: 'switchbot-presence', state: 'present', sinceChangeSec: 0, rssi: -40 })
    recorder.onTick(tick(0.5))
    recorder.onEvent(motionEvent(2.5))

    const recording = recorder.toRecording()
    assert.equal(recording.durationSec, 2.5)
    assert.equal(recording.motion.length, 2)
    assert.deepEqual(recording.speed, [{ t: 1, speedMps: 1.3, accuracyM: 6 }])
    assert.deepEqual(recording.handling, [{ t: 2.2, action: 'touch' }]) // スマホの操作（#103）
    // 接近センサー（#37）。kind は外して残す
    assert.deepEqual(recording.proximity, [{ t: 2.3, device: 'switchbot-presence', state: 'present', sinceChangeSec: 0, rssi: -40 }])
    assert.equal(recording.audioFeatures?.length, 1)
    assert.deepEqual(recording.labels, [{ name: 'transport:foot', startSec: 0, endSec: 2.5 }])
  })

  it('位置・気圧・衛星（#185）もためる。kind を外して残し、途中で取り出した分をつなげても同じ', () => {
    const recorder = new Recorder(1000)
    recorder.onEvent({ kind: 'position', t: 1, latitude: 33.59, longitude: 130.4, accuracyM: 8, speedMps: 1.2 })
    recorder.onEvent({ kind: 'pressure', t: 1.2, hPa: 1012.5 })
    const first = recorder.drain()
    recorder.onEvent({ kind: 'gnss', t: 2, visible: 25, used: 14, meanCn0Used: 31, maxCn0: 42 })
    const second = recorder.drain()
    const recording = recorder.toRecording()
    assert.deepEqual(recording.position, [{ t: 1, latitude: 33.59, longitude: 130.4, accuracyM: 8, speedMps: 1.2 }])
    assert.deepEqual(recording.pressure, [{ t: 1.2, hPa: 1012.5 }])
    assert.deepEqual(recording.gnss, [{ t: 2, visible: 25, used: 14, meanCn0Used: 31, maxCn0: 42 }])
    assert.deepEqual(recorder.counts.position, 1)
    const assembled = assembleRecording({ sampleRate: 1000, durationSec: recording.durationSec, labels: [] }, [first, second])
    assert.deepEqual([assembled.position, assembled.pressure, assembled.gnss], [recording.position, recording.pressure, recording.gnss])
  })

  it('速さの付いていない位置でも、前の位置からの距離があれば残す（#118：地下で動いたかを見るため）', () => {
    const recorder = new Recorder(1000)
    recorder.onEvent({ kind: 'speed', t: 1, speedMps: null, accuracyM: 300 })
    recorder.onEvent({ kind: 'speed', t: 6, speedMps: null, accuracyM: 250, moveM: 820, moveSec: 5 })
    assert.deepEqual(recorder.toRecording().speed, [{ t: 6, speedMps: null, accuracyM: 250, moveM: 820, moveSec: 5 }])
  })

  it('生の音は、スイッチがオフなら残さない（音は空）', () => {
    const recorder = new Recorder(1000)
    recorder.onEvent(audioEvent(0, 500))
    assert.equal(recorder.toRecording().audio.length, 0)
    assert.equal(recorder.counts.rawAudioSec, 0)
  })

  it('生の音は、オンなら共通の時計にそろえて残し、上限（秒）で止まる', () => {
    const recorder = new Recorder(1000, { keepRawAudio: true, maxRawAudioSec: 1 })
    recorder.onEvent(audioEvent(0.3, 500)) // 0.3秒遅れて届いた：先頭に 300 サンプルの無音を足す
    recorder.onEvent(audioEvent(0.8, 500)) // 合わせて 1300 サンプル。上限の 1000 で止まる
    const audio = recorder.toRecording().audio
    assert.equal(audio.length, 1000)
    assert.equal(audio[0], 0)
    assert.equal(audio[300], 0.5)
    assert.equal(recorder.counts.rawAudioFull, true)
  })
})

describe('Recorder：少しずつ取り出す（端末の中への保存のため）', () => {
  it('drain は前回から増えた分だけを返し、つなげるとまとめて作った Recording と同じになる', () => {
    const recorder = new Recorder(1000, { keepRawAudio: true })
    recorder.labels.switchTo('wait', 0)
    recorder.onEvent(motionEvent(0.1))
    recorder.onEvent(audioEvent(0, 400))
    recorder.onEvent({ kind: 'speed', t: 0.5, speedMps: 0, accuracyM: 12 })
    recorder.onTick(tick(0.5))
    const first = recorder.drain()
    assert.equal(first.motion.length, 1)
    assert.equal(first.rawAudio.length, 400)

    // 何も増えていなければ、空
    const empty = recorder.drain()
    assert.deepEqual([empty.motion.length, empty.speed.length, empty.audioFeatures.length, empty.rawAudio.length], [0, 0, 0, 0])

    recorder.labels.switchTo('bus', 0.8)
    recorder.onEvent(motionEvent(1.1))
    recorder.onEvent(audioEvent(0.4, 600))
    recorder.onTick(tick(1))
    const second = recorder.drain()
    assert.equal(second.motion.length, 1)
    assert.equal(second.rawAudio.length, 600)
    assert.equal(second.speed.length, 0)

    const whole = recorder.toRecording()
    const meta = { sampleRate: 1000, durationSec: whole.durationSec, labels: whole.labels }
    assert.deepEqual(assembleRecording(meta, [first, empty, second]), whole)
  })

  it('取り出した生の音は、あとから Recorder に音が足されても変わらない（保存の前に書き換わらない）', () => {
    const recorder = new Recorder(1000, { keepRawAudio: true })
    recorder.onEvent(audioEvent(0, 100))
    const chunk = recorder.drain()
    recorder.onEvent({ kind: 'audio', t: 0.1, sampleRate: 1000, samples: new Float32Array(5000).fill(-0.25) })
    assert.ok(chunk.rawAudio.every((v) => v === 16384))
  })
})
