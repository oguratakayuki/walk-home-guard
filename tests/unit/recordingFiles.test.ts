/**
 * 録音ファイルの読み書き（src/sensors/recordingFiles.ts）のテスト。
 *
 * [このファイルが担保すること]
 * - 書いて読むと、元の Recording に戻る（音は 16bit の丸めの範囲で。記録モードで保存したものを、そのままリプレイできる）
 * - 別のアプリで録った WAV も読める：32bit 浮動小数点・2ch・LIST などの余分なチャンク・長さが奇数のチャンク・
 *   拡張形式（WAVE_FORMAT_EXTENSIBLE）・録音の途中で止まって data の長さが壊れたもの
 * - 読めない WAV（8bit・24bit・WAV でないもの）は、理由の分かるメッセージで止まる（黙って変な音を流さない）
 * - CSV は、列の順・見出しの大文字小文字・改行（\r\n）・先頭の BOM・空の行によらず読める。おかしな値は、行番号つきのメッセージで止まる
 * - 加速度の単位が違う（g 単位）・サンプリング周波数が壊れているファイルは止まる（黙って評価を狂わせない）
 * - 記録モード（#21）のファイル：速さ（精度つき・なし、前の位置からの距離と秒数つき。#118）と音の特徴量の CSV が往復で戻る。生の音がなく、特徴量だけでも読める。
 *   どちらもなければ止まる。ファイル名（先頭に日時が付いていてもよい）で、どのファイルかを見分けられる
 * - 接近センサーの CSV（#37）：往復で戻る。分からない値（-1）は「なし」に戻る。知らせが1つもなければファイルを作らない
 * - 位置・気圧・衛星の CSV（#185）：往復で戻る。位置の分からない値（空のセル）・衛星の -1 は「なし」に戻る。行がなければファイルを作らない
 *
 * 単体テスト：手で組み立てたバイト列・文字列で、形式の扱いを確かめる。
 * 読み込んだ録音を流して、合成データと同じ判定になるかは、結合テスト tests/integration/replay.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { MotionSample } from '../../src/core/signals.ts'
import {
  encodeWav16,
  formatLabelsCsv,
  formatAudioFeaturesCsv,
  formatMotionCsv,
  formatSpeedCsv,
  formatHandlingCsv,
  formatProximityCsv,
  formatGnssCsv,
  formatPositionCsv,
  formatPressureCsv,
  loadRecording,
  parseGnssCsv,
  parsePositionCsv,
  parsePressureCsv,
  namedRecordingFiles,
  parseAudioFeaturesCsv,
  parseSpeedCsv,
  parseHandlingCsv,
  parseProximityCsv,
  recordingFileKind,
  parseLabelsCsv,
  parseMotionCsv,
  parseWav,
  saveRecording,
} from '../../src/sensors/recordingFiles.ts'

interface WavSpec {
  /** 1：整数 PCM、3：浮動小数点 */
  audioFormat?: number
  channels?: number
  sampleRate?: number
  bitsPerSample?: number
  /** 拡張形式（fmt の形式番号を 0xFFFE にし、本当の形式をサブフォーマットに書く）にするか */
  extensible?: boolean
  /** サンプルの値（フレームごと・チャンネルごと）。形式に合わせて書き込む */
  frames: number[][]
  /** fmt の前に入れる、余分なチャンク */
  extraChunks?: { id: string; bytes: number }[]
  /** data チャンクに書く長さ（指定がなければ、実際の長さ） */
  dataSizeOverride?: number
}

/** 仕様どおりの WAV のバイト列を、手で組み立てる。テストで「別のアプリが書いた WAV」を作るため */
function buildWav(spec: WavSpec): ArrayBuffer {
  const audioFormat = spec.audioFormat ?? 1
  const channels = spec.channels ?? 1
  const sampleRate = spec.sampleRate ?? 8000
  const bits = spec.bitsPerSample ?? 16
  const bytesPerSample = bits / 8
  const fmtSize = spec.extensible ? 40 : 16
  const dataSize = spec.frames.length * channels * bytesPerSample
  const extras = spec.extraChunks ?? []
  const extrasSize = extras.reduce((sum, c) => sum + 8 + c.bytes + (c.bytes % 2), 0)
  const total = 12 + extrasSize + 8 + fmtSize + 8 + dataSize
  const view = new DataView(new ArrayBuffer(total))
  const id = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))

  id(0, 'RIFF')
  view.setUint32(4, total - 8, true)
  id(8, 'WAVE')
  let at = 12
  for (const chunk of extras) {
    id(at, chunk.id)
    view.setUint32(at + 4, chunk.bytes, true)
    at += 8 + chunk.bytes + (chunk.bytes % 2)
  }
  id(at, 'fmt ')
  view.setUint32(at + 4, fmtSize, true)
  view.setUint16(at + 8, spec.extensible ? 0xfffe : audioFormat, true)
  view.setUint16(at + 10, channels, true)
  view.setUint32(at + 12, sampleRate, true)
  view.setUint32(at + 16, sampleRate * channels * bytesPerSample, true)
  view.setUint16(at + 20, channels * bytesPerSample, true)
  view.setUint16(at + 22, bits, true)
  if (spec.extensible) {
    view.setUint16(at + 24, 22, true) // 拡張部分の長さ
    view.setUint16(at + 32, audioFormat, true) // サブフォーマットの先頭2バイト
  }
  at += 8 + fmtSize
  id(at, 'data')
  view.setUint32(at + 4, spec.dataSizeOverride ?? dataSize, true)
  at += 8
  for (const frame of spec.frames) {
    for (const value of frame) {
      if (audioFormat === 3) view.setFloat32(at, value, true)
      else if (bits === 16) view.setInt16(at, value, true)
      else view.setUint8(at, value)
      at += bytesPerSample
    }
  }
  return view.buffer
}

describe('parseWav：自分で書いた WAV', () => {
  it('16bit で書いて読むと、元の値に 1/32768 以内で戻る。-1〜1 の外は端に切り詰める', () => {
    const samples = Float32Array.from([0, 0.5, -0.5, 0.999, -1, 1.7, -3])
    const wav = parseWav(encodeWav16(samples, 48000))
    assert.equal(wav.sampleRate, 48000)
    const expected = [0, 0.5, -0.5, 0.999, -1, 1, -1]
    wav.samples.forEach((v, i) => assert.ok(Math.abs(v - expected[i]) <= 1 / 32768, `${i}: ${v}`))
  })
})

describe('parseWav：別のアプリで録った WAV', () => {
  it('32bit 浮動小数点は、値をそのまま読む', () => {
    const wav = parseWav(buildWav({ audioFormat: 3, bitsPerSample: 32, frames: [[0.25], [-0.75]] }))
    assert.deepEqual([...wav.samples], [0.25, -0.75])
  })

  it('2ch は、左右の平均のモノラルにする', () => {
    const wav = parseWav(buildWav({ channels: 2, frames: [[16384, 0], [-16384, -16384]] }))
    assert.deepEqual([...wav.samples], [0.25, -0.5])
  })

  it('fmt の前の LIST（曲名などの情報）や、長さが奇数のチャンクを飛ばして読む', () => {
    const wav = parseWav(
      buildWav({
        frames: [[16384]],
        extraChunks: [
          { id: 'LIST', bytes: 26 },
          { id: 'odd ', bytes: 3 }, // 長さ 3 のあとに、詰め物の 1バイトがある
        ],
      }),
    )
    assert.deepEqual([...wav.samples], [0.5])
  })

  it('拡張形式（WAVE_FORMAT_EXTENSIBLE）でも、サブフォーマットを見て読む', () => {
    const wav = parseWav(buildWav({ extensible: true, audioFormat: 3, bitsPerSample: 32, frames: [[0.125]] }))
    assert.deepEqual([...wav.samples], [0.125])
  })

  it('録音の途中で止まり、data の長さが実際より長い（0xFFFFFFFF）ものは、ある分だけ読む', () => {
    // 録音アプリが強制終了したファイル。途中までの音は、時刻のずれなく使える
    const wav = parseWav(buildWav({ frames: [[8192], [-8192]], dataSizeOverride: 0xffffffff }))
    assert.deepEqual([...wav.samples], [0.25, -0.25])
  })

  it('最後に 1サンプルに満たない半端なバイトがあれば、それだけ捨てる', () => {
    // data の長さ 3 バイト（16bit の 1.5サンプル分）。最後に 1バイト足して、ファイルの長さもそろえる
    const original = new Uint8Array(buildWav({ frames: [[8192]], dataSizeOverride: 3 }))
    const bytes = new Uint8Array(original.length + 1)
    bytes.set(original)
    assert.deepEqual([...parseWav(bytes.buffer).samples], [0.25])
  })
})

describe('parseWav：読めない WAV は、理由の分かるメッセージで止まる', () => {
  it('8bit・24bit は「対応していない形式」', () => {
    assert.throws(() => parseWav(buildWav({ bitsPerSample: 8, frames: [[128]] })), /対応していない WAV の形式.*8bit/)
    assert.throws(() => parseWav(buildWav({ bitsPerSample: 24, frames: [] })), /対応していない WAV の形式.*24bit/)
  })

  it('サンプリング周波数が 8kHz〜192kHz の外（1Hz など、壊れた値）は Error', () => {
    assert.throws(() => parseWav(buildWav({ sampleRate: 1, frames: [[0]] })), /1Hz は扱えない/)
  })

  it('WAV でないもの（MP3 など）・data チャンクがないものは Error', () => {
    assert.throws(() => parseWav(new TextEncoder().encode('ID3 これは MP3').buffer), /WAV ではない/)
    const noData = buildWav({ frames: [] }).slice(0, 12 + 8 + 16)
    assert.throws(() => parseWav(noData), /data チャンクがない/)
  })
})

const motion: MotionSample[] = [
  { t: 0, accel: { x: 0.1, y: -0.2, z: 9.81 }, rotationRate: { x: 1, y: 2, z: 3 } },
  { t: 0.0166, accel: { x: 0.15, y: -0.25, z: 9.7 }, rotationRate: { x: -1.5, y: 0, z: 0.25 } },
]

describe('parseMotionCsv：動きの CSV', () => {
  it('書いて読むと、元の値に完全に戻る', () => {
    assert.deepEqual(parseMotionCsv(formatMotionCsv(motion)), motion)
  })

  it('列の順・見出しの大文字小文字が違っても、改行が \\r\\n でも、先頭に BOM があっても、空の行があっても読める', () => {
    const csv = '﻿Gz,Gy,Gx,Az,Ay,Ax,T\r\n3,2,1,9.81,-0.2,0.1,0\r\n\r\n0.25,0,-1.5,9.7,-0.25,0.15,0.0166\r\n'
    assert.deepEqual(parseMotionCsv(csv), motion)
  })

  it('数値でない値・空の値は、行番号つきで止まる', () => {
    assert.throws(() => parseMotionCsv('t,ax,ay,az,gx,gy,gz\n0,0,0,9.8,0,0,0\n0.1,abc,0,9.8,0,0,0\n'), /3行目：ax が数値でない/)
    assert.throws(() => parseMotionCsv('t,ax,ay,az,gx,gy,gz\n0,,0,9.8,0,0,0\n'), /2行目：ax が数値でない（空）/)
  })

  it('列が足りない・時刻が前に戻るものは止まる。セミコロン区切りなら、カンマにするよう伝える', () => {
    assert.throws(() => parseMotionCsv('t,ax,ay,az\n0,0,0,9.8\n'), /gx の列がない/)
    assert.throws(() => parseMotionCsv('t;ax;ay;az;gx;gy;gz\n0;0;0;9.8;0;0;0\n'), /区切りはカンマ/)
    assert.throws(() => parseMotionCsv('t,ax,ay,az,gx,gy,gz\n1,0,0,9.8,0,0,0\n0.5,0,0,9.8,0,0,0\n'), /3行目：時刻 0.5/)
  })
})

describe('parseMotionCsv：加速度の単位の確かめ', () => {
  it('g 単位で記録したファイル（静止で大きさ約 1）は、単位を直すよう伝えて止まる', () => {
    // センサーロガーのアプリには、加速度を g（重力の何倍か）で書くものがある。
    // そのまま読むと、揺れが 1/9.8 に見えて、検知の評価が黙って狂う
    const csv = 't,ax,ay,az,gx,gy,gz\n0,0,0,1.0,0,0,0\n0.02,0.01,0,0.99,0,0,0\n'
    assert.throws(() => parseMotionCsv(csv), /中央値）が 1\.00.*m\/s² に直す/)
  })
})

describe('parseLabelsCsv：正解ラベルの CSV', () => {
  it('書いて読むと、元に戻る。終わりが始まりより前なら止まる', () => {
    const labels = [{ name: 'runAndScream', startSec: 70, endSec: 90 }]
    assert.deepEqual(parseLabelsCsv(formatLabelsCsv(labels)), labels)
    assert.throws(() => parseLabelsCsv('name,startSec,endSec\nx,5,3\n'), /2行目：終わり/)
  })
})

describe('loadRecording・saveRecording：3つのファイルと Recording', () => {
  it('保存して読み込むと、音（16bit の丸めの範囲）・動き・ラベル・長さが元に戻る', () => {
    const recording = {
      durationSec: 0.5,
      sampleRate: 8000,
      audio: Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i / 10) * 0.5),
      motion,
      labels: [{ name: 'test', startSec: 0.1, endSec: 0.2 }],
    }
    const loaded = loadRecording(saveRecording(recording))
    assert.equal(loaded.sampleRate, 8000)
    assert.equal(loaded.durationSec, 0.5)
    assert.equal(loaded.audio.length, 4000)
    loaded.audio.forEach((v, i) => assert.ok(Math.abs(v - recording.audio[i]) <= 1 / 32768))
    assert.deepEqual(loaded.motion, motion)
    assert.deepEqual(loaded.labels, recording.labels)
  })

  it('ラベルの CSV がなければ、ラベルは空', () => {
    const files = saveRecording({ durationSec: 1, sampleRate: 8000, audio: new Float32Array(8000), motion, labels: [] })
    assert.deepEqual(loadRecording({ wav: files.wav, motionCsv: files.motionCsv }).labels, [])
  })
})

describe('記録モードのファイル（#21）：速さ・音の特徴量', () => {
  it('速さの CSV：往復で戻る。速さの付いていない位置（null）は書かない', () => {
    const speed = [
      { t: 1, speedMps: 1.2 },
      { t: 2, speedMps: null },
      { t: 3, speedMps: 8.5 },
    ]
    assert.deepEqual(parseSpeedCsv(formatSpeedCsv(speed)), [speed[0], speed[2]])
  })

  it('速さの CSV：精度があれば列を足し、往復で戻る。精度のない行は -1（分からない）', () => {
    const speed = [
      { t: 1, speedMps: 1.2, accuracyM: 8 },
      { t: 2, speedMps: 1.5 },
    ]
    assert.match(formatSpeedCsv(speed), /^t,speedMps,accuracyM\n/)
    assert.deepEqual(parseSpeedCsv(formatSpeedCsv(speed)), [speed[0], { t: 2, speedMps: 1.5, accuracyM: -1 }])
  })

  it('速さの CSV（#118）：前の位置からの距離と秒数があれば列を足し、往復で戻る。速さが分からなくても距離があれば残す', () => {
    // 地下では速さが 0 か、付かないで届く。距離が残れば、動いたかをあとで見られる
    const speed = [
      { t: 1, speedMps: 0, accuracyM: 300 }, // 最初の位置：距離はまだない
      { t: 6, speedMps: null, accuracyM: 250, moveM: 820, moveSec: 5 },
      { t: 11, speedMps: 0, accuracyM: 40, moveM: 15, moveSec: 5 },
      { t: 16, speedMps: null }, // 速さも距離もない：書かない
    ]
    const csv = formatSpeedCsv(speed)
    assert.match(csv, /^t,speedMps,accuracyM,moveM,moveSec\n/)
    // 緯度経度の列はない（どこにいたかは、記録から分からない）
    assert.doesNotMatch(csv, /lat|lon/i)
    assert.deepEqual(parseSpeedCsv(csv), speed.slice(0, 3))
  })

  it('速さの CSV（#130）：地下に入った点からの距離と秒数も往復で戻る。地上の行は -1 で、読むと省かれる', () => {
    const speed = [
      { t: 1, speedMps: 1.2, accuracyM: 8, moveM: 1.2, moveSec: 1 }, // 地上：入った点からの距離はない
      { t: 6, speedMps: 0, accuracyM: 100, moveM: 3, moveSec: 5, fromEntryM: 3, fromEntrySec: 5 },
      { t: 11, speedMps: 0, accuracyM: 100, moveM: 1800, moveSec: 5, fromEntryM: 1802, fromEntrySec: 10 },
    ]
    const csv = formatSpeedCsv(speed)
    assert.match(csv, /^t,speedMps,accuracyM,moveM,moveSec,fromEntryM,fromEntrySec\n1,1\.2,8,1\.2,1,-1,-1\n/)
    // 入った点の緯度経度も残らない
    assert.doesNotMatch(csv, /lat|lon/i)
    assert.deepEqual(parseSpeedCsv(csv), speed)
  })

  it('スマホの操作の CSV（#103）：往復で戻る。知らない action は、行番号つきで止まる', () => {
    const handling = [
      { t: 0.2, action: 'visible' },
      { t: 5.5, action: 'touch' },
      { t: 6, action: 'hidden' },
    ] as const
    assert.deepEqual(parseHandlingCsv(formatHandlingCsv(handling)), handling)
    assert.throws(() => parseHandlingCsv('t,action\n1,tap\n'), /2行目：action が tap/)
  })

  it('操作の CSV がない記録（#103 より前）も読める。操作は「なし」（undefined）', () => {
    const files = saveRecording({ durationSec: 1, sampleRate: 8000, audio: new Float32Array(8000), motion, labels: [] })
    assert.equal(files.handlingCsv, undefined)
    assert.equal(loadRecording(files).handling, undefined)
    assert.equal(recordingFileKind('2026-12-24_1047_handling.csv'), 'handlingCsv')
  })

  it('接近センサーの CSV（#37）：往復で戻る。分からない値は -1 で書き、読むと undefined に戻る。知らない state は止まる', () => {
    const proximity = [
      { t: 1.5, device: 'switchbot-presence', state: 'absent', sinceChangeSec: 1229, rssi: -32 },
      { t: 4, device: 'switchbot-presence', state: 'present', sinceChangeSec: 0, rssi: -40 },
      { t: 9, device: 'm5-thermal', state: 'present' }, // 秒数も電波の強さも知らせない機種（将来）
    ] as const
    const csv = formatProximityCsv(proximity)
    assert.match(csv, /^t,device,state,sinceChangeSec,rssi\n1\.5,switchbot-presence,absent,1229,-32\n/)
    assert.deepEqual(parseProximityCsv(csv), [proximity[0], proximity[1], { ...proximity[2], sinceChangeSec: undefined, rssi: undefined }])
    assert.throws(() => parseProximityCsv('t,device,state,sinceChangeSec,rssi\n1,x,near,-1,-1\n'), /2行目：state が near/)
  })

  it('接近センサーを使わなかった記録では、CSV を作らない。CSV がない記録も読める', () => {
    const files = saveRecording({ durationSec: 1, sampleRate: 8000, audio: new Float32Array(8000), motion, labels: [], proximity: [] })
    assert.equal(files.proximityCsv, undefined)
    assert.equal(loadRecording(files).proximity, undefined)
    assert.equal(recordingFileKind('2026-12-28_1547_proximity.csv'), 'proximityCsv')
  })

  it('音の特徴量の CSV：往復で戻る', () => {
    const features = [{ t: 0.5, rmsDb: -40.5, centroidHz: 1200, highRatio: 0.12, fluxDb: 2.5, snrDb: 1.1 }]
    assert.deepEqual(parseAudioFeaturesCsv(formatAudioFeaturesCsv(features)), features)
  })

  it('生の音がなく、音の特徴量だけでも読める。音は空で、長さは特徴量と動きの長い方', () => {
    const features = [{ t: 0.5, rmsDb: -40, centroidHz: 1000, highRatio: 0.1, fluxDb: 1, snrDb: 1 }]
    const loaded = loadRecording({ audioFeaturesCsv: formatAudioFeaturesCsv(features), motionCsv: formatMotionCsv(motion) })
    assert.equal(loaded.audio.length, 0)
    assert.deepEqual(loaded.audioFeatures, features)
    assert.equal(loaded.durationSec, Math.max(0.5, motion.at(-1)!.t))
  })

  it('音のファイル（WAV・特徴量）がどちらもなければ、理由の分かるメッセージで止まる', () => {
    assert.throws(() => loadRecording({ motionCsv: formatMotionCsv(motion) }), /音のファイルがない/)
  })

  it('ファイル名で、どのファイルかを見分ける。先頭に日時が付いていてもよい。知らない名前は null', () => {
    assert.equal(recordingFileKind('2026-12-23_0810_motion.csv'), 'motionCsv')
    assert.equal(recordingFileKind('Speed.CSV'), 'speedCsv')
    assert.equal(recordingFileKind('x_audio-features.csv'), 'audioFeaturesCsv')
    assert.equal(recordingFileKind('audio.wav'), 'wav')
    assert.equal(recordingFileKind('notes.txt'), null)
  })
})

describe('記録モードのファイル（#185）：位置・気圧・衛星', () => {
  it('位置：書いて読むと戻る。分からない高さ・向き・速さは空のセルで、読むと「なし」に戻る。負の高さも残る', () => {
    const position = [
      { t: 1, latitude: 33.59, longitude: 130.4, accuracyM: 8, altitudeM: -2.5, headingDeg: 90, speedMps: 1.3 },
      { t: 2, latitude: 33.5901, longitude: 130.4002, accuracyM: 35 },
    ]
    const csv = formatPositionCsv(position)
    assert.equal(csv.split('\n')[2], '2,33.5901,130.4002,35,,,')
    assert.deepEqual(parsePositionCsv(csv), position)
  })

  it('気圧と衛星：書いて読むと戻る。使った衛星がない（-1）は、平均の強さを「なし」に戻す', () => {
    const pressure = [{ t: 0.5, hPa: 1012.25 }, { t: 1.5, hPa: 1013.5 }]
    assert.deepEqual(parsePressureCsv(formatPressureCsv(pressure)), pressure)
    const gnss = [{ t: 1, visible: 31, used: 18, meanCn0Used: 33.5, maxCn0: 44 }, { t: 2, visible: 12, used: 0, maxCn0: 21 }]
    assert.deepEqual(parseGnssCsv(formatGnssCsv(gnss)), gnss)
  })

  it('Recording の往復：3つとも戻る。行がない（ブラウザ版の記録）ならファイルを作らない', () => {
    const base = { durationSec: 2, sampleRate: 48000, audio: new Float32Array(0), audioFeatures: [], motion: [], labels: [] }
    const full = {
      ...base,
      position: [{ t: 1, latitude: 33.59, longitude: 130.4, accuracyM: 8 }],
      pressure: [{ t: 1, hPa: 1012 }],
      gnss: [{ t: 1, visible: 20, used: 10, meanCn0Used: 30, maxCn0: 40 }],
    }
    const files = saveRecording(full)
    const loaded = loadRecording(files)
    assert.deepEqual(loaded.position, full.position)
    assert.deepEqual(loaded.pressure, full.pressure)
    assert.deepEqual(loaded.gnss, full.gnss)
    const empty = saveRecording({ ...base, position: [], pressure: [], gnss: [] })
    assert.equal(empty.positionCsv, undefined)
    assert.equal(empty.pressureCsv, undefined)
    assert.equal(empty.gnssCsv, undefined)
    assert.equal(recordingFileKind('2026-12-30_0805_position.csv'), 'positionCsv')
  })
})

describe('記録モードのファイル（#21）：書き出すときの名前', () => {
  it('始めた日時を先頭に付け、ないファイルは並べない。付けた名前は、読み込むときに見分けられる', () => {
    const files = { motionCsv: 'm', audioFeaturesCsv: 'a', labelsCsv: 'l' }
    // new Date(年, 月-1, 日, 時, 分) は、端末の時刻（タイムゾーン）での日時
    const named = namedRecordingFiles(files, new Date(2026, 11, 23, 8, 5))
    assert.deepEqual(
      named.map((f) => f.name),
      ['2026-12-23_0805_audio-features.csv', '2026-12-23_0805_motion.csv', '2026-12-23_0805_labels.csv'],
    )
    assert.deepEqual(
      named.map((f) => recordingFileKind(f.name)),
      ['audioFeaturesCsv', 'motionCsv', 'labelsCsv'],
    )
  })
})
