/**
 * 録音ファイル（音の WAV ＋ 動きの CSV ＋ 正解ラベルの CSV）と、Recording の読み書き。
 *
 * 記録モード（M3）で自分が録ったデータを、PlaybackSource でリプレイするために使う。
 * 読み込んだ Recording は、合成データと同じ形なので、同じ経路（PlaybackSource → detect）で流せる。
 *
 * | ファイル | 形式 |
 * |---|---|
 * | 音 | WAV（RIFF）。16bit 整数か 32bit 浮動小数点。2ch 以上は平均してモノラルにする |
 * | 動き | CSV。見出し `t,ax,ay,az,gx,gy,gz`（列の順は自由）。t は秒、加速度は重力込みの m/s²、ジャイロは度/秒 |
 * | 正解ラベル（任意） | CSV。見出し `name,startSec,endSec` |
 *
 * 形式を選んだ理由は docs/design/adr-002-sensor-source.md。
 * ファイルの読み込み（File・fetch）はしない。バイト列・文字列を受け取るだけにして、Node のテストでも動かせるようにする。
 */
import type { MotionSample } from '../core/signals.ts'
import type { Label, Recording } from './SensorSource.ts'

export interface WavAudio {
  sampleRate: number
  /** -1〜1 の値。モノラル */
  samples: Float32Array
}

/** fmt チャンクの音声形式の番号 */
const FORMAT_PCM = 1
const FORMAT_FLOAT = 3
/** 形式の番号を、拡張部分（サブフォーマット）に書く形式。24bit 以上や 3ch 以上の WAV でよく使われる */
const FORMAT_EXTENSIBLE = 0xfffe
/**
 * 読めるサンプリング周波数の範囲（Hz）。下限は、高い音（2kHz より上）の割合を求められる 8kHz。
 * 1Hz のような壊れた値で読み進めると、特徴量がすべて意味のない値になる
 */
const MIN_SAMPLE_RATE = 8000
const MAX_SAMPLE_RATE = 192000

/** WAV のバイト列を読む。対応しない形式・壊れたファイルは、理由の分かるメッセージで Error を投げる */
export function parseWav(bytes: ArrayBuffer): WavAudio {
  // DataView は、バイト列から「この位置の 16bit 整数」のように値を読み出す道具。
  // Ruby の String#unpack('v') にあたる。WAV はリトルエンディアンなので、読むときに true を渡す
  const view = new DataView(bytes)
  if (bytes.byteLength < 12 || fourCC(view, 0) !== 'RIFF' || fourCC(view, 8) !== 'WAVE') {
    throw new Error('WAV ではない（先頭が RIFF…WAVE ではない）')
  }

  let format: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | null = null
  let data: { offset: number; length: number } | null = null

  // チャンク（4文字の名前 ＋ 長さ ＋ 中身）を順に読む。fmt と data 以外（LIST など）は飛ばす
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const id = fourCC(view, offset)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (id === 'fmt ') {
      if (size < 16) throw new Error(`WAV の fmt チャンクが短すぎる（${size} バイト）`)
      let audioFormat = view.getUint16(body, true)
      if (audioFormat === FORMAT_EXTENSIBLE && size >= 40) {
        // 拡張部分のサブフォーマット（GUID）の先頭2バイトが、本当の形式の番号
        audioFormat = view.getUint16(body + 24, true)
      }
      format = {
        audioFormat,
        channels: view.getUint16(body + 2, true),
        sampleRate: view.getUint32(body + 4, true),
        bitsPerSample: view.getUint16(body + 14, true),
      }
    } else if (id === 'data') {
      // 録音の途中で止まったファイルは、data の長さが実際より長い（0xFFFFFFFF のことも）。ある分だけ読む
      data = { offset: body, length: Math.min(size, bytes.byteLength - body) }
      break
    }
    // チャンクの長さが奇数なら、1バイトの詰め物がある（RIFF の決まり）
    offset = body + size + (size % 2)
  }

  if (!format) throw new Error('WAV に fmt チャンクがない')
  if (!data) throw new Error('WAV に data チャンクがない')
  const { audioFormat, channels, sampleRate, bitsPerSample } = format
  if (channels < 1) throw new Error('WAV のチャンネル数が 0')
  if (sampleRate < MIN_SAMPLE_RATE || sampleRate > MAX_SAMPLE_RATE) {
    throw new Error(`WAV のサンプリング周波数 ${sampleRate}Hz は扱えない（${MIN_SAMPLE_RATE}〜${MAX_SAMPLE_RATE}Hz）`)
  }

  const read = sampleReader(view, audioFormat, bitsPerSample)
  const bytesPerFrame = (bitsPerSample / 8) * channels
  // 最後の半端なバイト（1サンプル分に満たない）は捨てる
  const frames = Math.floor(data.length / bytesPerFrame)
  const samples = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    let sum = 0
    for (let ch = 0; ch < channels; ch++) sum += read(data.offset + i * bytesPerFrame + (ch * bitsPerSample) / 8)
    samples[i] = sum / channels
  }
  return { sampleRate, samples }
}

/** 形式に合わせて、1サンプルを -1〜1 の値で読む関数を返す */
function sampleReader(view: DataView, audioFormat: number, bitsPerSample: number): (at: number) => number {
  if (audioFormat === FORMAT_PCM && bitsPerSample === 16) return (at) => view.getInt16(at, true) / 32768
  if (audioFormat === FORMAT_FLOAT && bitsPerSample === 32) return (at) => view.getFloat32(at, true)
  throw new Error(
    `対応していない WAV の形式（形式 ${audioFormat}、${bitsPerSample}bit）。16bit 整数か 32bit 浮動小数点で保存し直す`,
  )
}

/** 4文字の名前（チャンクの ID）を読む */
function fourCC(view: DataView, offset: number): string {
  return String.fromCharCode(...[0, 1, 2, 3].map((i) => view.getUint8(offset + i)))
}

/** モノラルの音を、16bit 整数の WAV のバイト列にする。-1〜1 の外の値は、端に切り詰める */
export function encodeWav16(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const dataBytes = samples.length * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)
  const writeId = (offset: number, id: string) => [...id].forEach((c, i) => view.setUint8(offset + i, c.charCodeAt(0)))
  writeId(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeId(8, 'WAVE')
  writeId(12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, FORMAT_PCM, true)
  view.setUint16(22, 1, true) // チャンネル数
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // 1秒あたりのバイト数
  view.setUint16(32, 2, true) // 1サンプルのバイト数
  view.setUint16(34, 16, true)
  writeId(36, 'data')
  view.setUint32(40, dataBytes, true)
  samples.forEach((v, i) => {
    // 読むとき（÷32768）と同じ倍率で掛け、16bit の範囲（-32768〜32767）に切り詰める。
    // 正と負で倍率を変えると、読み戻したときの誤差が 1目盛りを超える
    view.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(v * 32768))), true)
  })
  return buffer
}

/** 動きの CSV の見出し */
const MOTION_COLUMNS = ['t', 'ax', 'ay', 'az', 'gx', 'gy', 'gz'] as const

/**
 * 重力込みの加速度の大きさ（m/s²）として、ありうる範囲。中央値がこの外なら、単位が違うとみなす。
 * スマホを持って歩く・走るなら、大きさの中央値は重力（9.81）の近くになる。g 単位で記録したファイルなら約 1
 */
const ACCEL_MEDIAN_RANGE = [6, 14] as const

/**
 * 動きの CSV を読む。時刻が戻っている・数値でない値は、行番号つきで Error を投げる。
 * 加速度の単位が違う（g 単位など）ファイルも Error にする。そのまま流すと、検知の評価が黙って狂うため
 */
export function parseMotionCsv(text: string): MotionSample[] {
  const rows = parseCsv(text, MOTION_COLUMNS)
  let previousT = -Infinity
  const motion = rows.map(({ line, values }) => {
    const [t, ax, ay, az, gx, gy, gz] = values
    if (t <= previousT) throw new Error(`動きの CSV の ${line}行目：時刻 ${t} が、前の行（${previousT}）より後になっていない`)
    previousT = t
    return { t, accel: { x: ax, y: ay, z: az }, rotationRate: { x: gx, y: gy, z: gz } }
  })

  const median = medianOf(motion.map(({ accel: a }) => Math.hypot(a.x, a.y, a.z)))
  if (median !== null && (median < ACCEL_MEDIAN_RANGE[0] || median > ACCEL_MEDIAN_RANGE[1])) {
    throw new Error(
      `動きの CSV の加速度の大きさ（中央値）が ${median.toFixed(2)}。重力込みの m/s² なら約 9.8 になる（g 単位なら約 1）。単位を m/s² に直す`,
    )
  }
  return motion
}

/** 中央値。空なら null */
function medianOf(values: number[]): number | null {
  if (values.length === 0) return null
  // toSorted は、元の配列を変えずに並べ替えた新しい配列を返す（Ruby の sort。sort! ではない）
  const sorted = values.toSorted((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/** 動きのサンプルを CSV にする（記録モードと、テストの往復に使う） */
export function formatMotionCsv(motion: readonly MotionSample[]): string {
  const lines = motion.map((m) =>
    [m.t, m.accel.x, m.accel.y, m.accel.z, m.rotationRate.x, m.rotationRate.y, m.rotationRate.z].join(','),
  )
  return [MOTION_COLUMNS.join(','), ...lines].join('\n') + '\n'
}

const LABEL_COLUMNS = ['startSec', 'endSec'] as const

/** 正解ラベルの CSV を読む。見出し `name,startSec,endSec` */
export function parseLabelsCsv(text: string): Label[] {
  const header = splitLines(text)[0]?.line ?? ''
  const nameIndex = splitCells(header.toLowerCase()).indexOf('name')
  if (nameIndex < 0) throw new Error('正解ラベルの CSV に name の列がない')
  return parseCsv(text, LABEL_COLUMNS, [nameIndex]).map(({ line, values, cells }) => {
    const [startSec, endSec] = values
    if (endSec < startSec) throw new Error(`正解ラベルの CSV の ${line}行目：終わり（${endSec}）が始まり（${startSec}）より前`)
    return { name: cells[nameIndex], startSec, endSec }
  })
}

/** 正解ラベルを CSV にする */
export function formatLabelsCsv(labels: readonly Label[]): string {
  return ['name,startSec,endSec', ...labels.map((l) => `${l.name},${l.startSec},${l.endSec}`)].join('\n') + '\n'
}

export interface RecordingFiles {
  wav: ArrayBuffer
  motionCsv: string
  labelsCsv?: string
}

/** 3つのファイルの中身から、Recording を作る。長さは、音と動きの長い方 */
export function loadRecording(files: RecordingFiles): Recording {
  const { sampleRate, samples } = parseWav(files.wav)
  const motion = parseMotionCsv(files.motionCsv)
  const labels = files.labelsCsv === undefined ? [] : parseLabelsCsv(files.labelsCsv)
  const durationSec = Math.max(samples.length / sampleRate, motion.at(-1)?.t ?? 0)
  return { durationSec, sampleRate, audio: samples, motion, labels }
}

/** Recording を、3つのファイルの中身にする。音は 16bit にするので、わずかに丸められる */
export function saveRecording(recording: Recording): Required<RecordingFiles> {
  return {
    wav: encodeWav16(recording.audio, recording.sampleRate),
    motionCsv: formatMotionCsv(recording.motion),
    labelsCsv: formatLabelsCsv(recording.labels),
  }
}

interface CsvRow {
  /** ファイルの中の行番号（1 から。見出しが 1行目） */
  line: number
  /** columns の順に並べた数値 */
  values: number[]
  /** その行のセル（文字列のまま） */
  cells: string[]
}

/**
 * 見出しつきの CSV を読み、columns の列を数値にして返す。列の順は見出しの名前で探す。
 * 空の行は飛ばす。改行は \n と \r\n のどちらでもよい。引用符（"…"）には対応しない（数値だけの CSV なので）
 */
function parseCsv(text: string, columns: readonly string[], textColumns: number[] = []): CsvRow[] {
  const [header, ...body] = splitLines(text)
  if (!header) throw new Error('CSV が空')
  // 見出しは大文字・小文字を区別しない（Ax・AX も ax とみなす）
  const names = splitCells(header.line).map((name) => name.toLowerCase())
  const indices = columns.map((column) => {
    const index = names.indexOf(column.toLowerCase())
    if (index < 0) {
      // セミコロン・タブ区切り（欧州の Excel・TSV）だと、見出し全体が1列になって、ここに来る
      const hint = /[;\t]/.test(header.line) ? '。区切りはカンマ（,）にする' : ''
      throw new Error(`CSV に ${column} の列がない（見出し：${header.line}）${hint}`)
    }
    return index
  })
  return body.map(({ number, line }) => {
    const cells = splitCells(line)
    const values = indices.map((index, k) => {
      const cell = cells[index] ?? ''
      // Number('') は 0 になるので、空のセルは先に弾く
      const value = cell === '' ? NaN : Number(cell)
      if (!Number.isFinite(value)) throw new Error(`CSV の ${number}行目：${columns[k]} が数値でない（${cell || '空'}）`)
      return value
    })
    if (textColumns.some((index) => (cells[index] ?? '') === '')) throw new Error(`CSV の ${number}行目：空の項目がある`)
    return { line: number, values, cells }
  })
}

/** 行に分け、空の行を除く。行番号は 1 から */
function splitLines(text: string): { number: number; line: string }[] {
  // 先頭の BOM（Excel が UTF-8 の CSV の先頭に付ける目印）を取り除く
  return text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .map((line, i) => ({ number: i + 1, line: line.trim() }))
    .filter(({ line }) => line !== '')
}

function splitCells(line: string): string[] {
  return line.split(',').map((cell) => cell.trim())
}
