/**
 * 記録モード（#21）で、計測中のイベントと判定の結果をためて、あとで書き出せる Recording にする。
 *
 * | ためるもの | どこから | 書き出すファイル |
 * |---|---|---|
 * | 加速度・ジャイロ | 入力のイベント（motion） | motion.csv |
 * | 移動の速さ・位置の精度・前の位置と地下に入った点からの距離と秒数 | 入力のイベント（speed）。緯度経度は持たない（ADR-003 の ①。距離は #118・#130。位置の履歴は #57） | speed.csv |
 * | スマホの操作（タッチ・前に出た・裏に回った） | 入力のイベント（handling。#103）。どこを押したかは持たない | handling.csv |
 * | 接近センサー（後ろの人を検知しているか） | 入力のイベント（proximity。#37）。機器の番号（MAC アドレス）は持たない。届かない間は行がない | proximity.csv |
 * | 音の特徴量（0.5秒ごと） | 判定の結果（PipelineTick の audio）。音の時計にそろえ済みの値 | audio-features.csv |
 * | 生の音（スイッチがオンのときだけ・上限つき） | 入力のイベント（audio）。共通の時計にそろえてからためる | audio.wav |
 * | 位置（緯度経度・精度・高さ・向き・速さ） | 入力のイベント（position。#185）。記録モードだけ。見守りでは流れない | position.csv |
 * | 気圧 | 入力のイベント（pressure。#185）。アプリ版だけ | pressure.csv |
 * | 衛星の受かり方 | 入力のイベント（gnss。#185）。アプリ版だけ | gnss.csv |
 * | ラベル（区間と印） | 記録中のボタン（recordingLabels.ts） | labels.csv |
 *
 * 生の音は、ふつうは残さない（他人の声を残さないため。CLAUDE.md）。自分の声か、人のいない場所で試すときだけ、
 * スイッチをオンにする。特徴量だけでも、手元で警戒レベルまで再生できる（PlaybackSource が特徴量を流す）。
 *
 * ブラウザの API には触れないので、Node のテストで確かめられる（書き出し・画面は ui の役目）。
 */
import type { AudioFeatures } from '../core/audioFeatures.ts'
import type { HandlingSample } from '../core/handling.ts'
import type { PipelineTick } from '../core/pipeline.ts'
import type { ProximitySample } from '../core/proximity.ts'
import type { GnssSample, MotionSample, PositionSample, PressureSample, SpeedSample } from '../core/signals.ts'
import { AudioAligner } from './audioAlign.ts'
import { LabelTimeline } from './recordingLabels.ts'
import type { Label, Recording, SensorEvent } from './SensorSource.ts'

export interface RecorderOptions {
  /** 生の音も残すか。既定 false（特徴量だけ） */
  keepRawAudio?: boolean
  /**
   * 生の音を残す長さの上限（秒）。既定 300（5分）。48kHz の 16bit で約 29MB。
   * 端末のメモリを使いすぎないよう、これを超えた分は残さない（特徴量は残り続ける）
   */
  maxRawAudioSec?: number
}

export class Recorder {
  readonly sampleRate: number
  readonly labels = new LabelTimeline()
  private readonly keepRawAudio: boolean
  private readonly maxRawSamples: number
  private readonly motion: MotionSample[] = []
  private readonly speed: SpeedSample[] = []
  private readonly handling: HandlingSample[] = []
  private readonly proximity: ProximitySample[] = []
  private readonly position: PositionSample[] = []
  private readonly pressure: PressureSample[] = []
  private readonly gnss: GnssSample[] = []
  private readonly audioFeatures: AudioFeatures[] = []
  /** 生の音。16bit 整数で持つ（Float32 の半分の大きさ）。足りなくなったら、倍の大きさに作り直す */
  private raw = new Int16Array(0)
  private rawLength = 0
  private readonly aligner: AudioAligner
  /** これまでに届いたイベントの、いちばん新しい時刻 */
  private lastT = 0
  /** drain() で、どこまで取り出したか */
  private drained: ChunkStart = EMPTY_START

  constructor(sampleRate: number, options: RecorderOptions = {}) {
    this.sampleRate = sampleRate
    this.keepRawAudio = options.keepRawAudio ?? false
    this.maxRawSamples = Math.round((options.maxRawAudioSec ?? 300) * sampleRate)
    this.aligner = new AudioAligner(sampleRate)
  }

  /** 記録している時間（秒）。画面に出す */
  get elapsedSec(): number {
    return this.lastT
  }

  /** ためた量。画面に出す（記録が進んでいるか・生の音が上限に達したか） */
  get counts(): {
    motion: number
    speed: number
    position: number
    pressure: number
    gnss: number
    audioFeatures: number
    rawAudioSec: number
    rawAudioFull: boolean
  } {
    return {
      motion: this.motion.length,
      speed: this.speed.length,
      position: this.position.length,
      pressure: this.pressure.length,
      gnss: this.gnss.length,
      audioFeatures: this.audioFeatures.length,
      rawAudioSec: this.rawLength / this.sampleRate,
      rawAudioFull: this.keepRawAudio && this.rawLength >= this.maxRawSamples,
    }
  }

  /** 入力のイベントを渡す（パイプラインに渡すのと同じもの） */
  onEvent(event: SensorEvent): void {
    this.lastT = Math.max(this.lastT, event.t)
    switch (event.kind) {
      case 'motion':
        this.motion.push({ t: event.t, accel: event.accel, rotationRate: event.rotationRate })
        break
      case 'speed':
        // 速さの付いていない位置は、判定に使わないので残さない。ただし、前の位置からの距離があれば残す
        // （地下で速さが分からなくても、動いたかを見るため。#118）
        if (event.speedMps !== null || event.moveM !== undefined) this.speed.push(withoutKind(event))
        break
      case 'handling':
        this.handling.push({ t: event.t, action: event.action })
        break
      case 'proximity':
        this.proximity.push(withoutKind(event))
        break
      case 'position': {
        // { kind, ...rest } で kind を外す（Ruby の hash.except(:kind)）
        const { kind: _kind, ...sample } = event
        this.position.push(sample)
        break
      }
      case 'pressure':
        this.pressure.push({ t: event.t, hPa: event.hPa })
        break
      case 'gnss': {
        const { kind: _kind, ...sample } = event
        this.gnss.push(sample)
        break
      }
      case 'audio':
        if (this.keepRawAudio) for (const block of this.aligner.align(event.t, event.samples)) this.appendRaw(block)
        break
    }
  }

  /** 判定の結果を渡す。音の特徴量だけを残す（ほかは、再生すれば同じものが求まる） */
  onTick(tick: PipelineTick): void {
    this.audioFeatures.push(tick.audio)
  }

  /** ここまでの記録を Recording にする。今の区間は、最後のイベントの時刻までとする */
  toRecording(): Recording {
    return assembleRecording({ sampleRate: this.sampleRate, durationSec: this.lastT, labels: this.labels.labels(this.lastT) }, [
      this.chunkFrom(EMPTY_START),
    ])
  }

  /**
   * 前回の drain() から増えた分を取り出す（端末の中に少しずつ保存するため。recordingStore.ts）。
   * 記録の途中でアプリが止められても、それまでに取り出した分は残る。ためた分は消さない（toRecording() でも使う）
   */
  drain(): RecordingChunk {
    const chunk = this.chunkFrom(this.drained)
    this.drained = {
      motion: this.motion.length,
      speed: this.speed.length,
      handling: this.handling.length,
      proximity: this.proximity.length,
      position: this.position.length,
      pressure: this.pressure.length,
      gnss: this.gnss.length,
      audioFeatures: this.audioFeatures.length,
      raw: this.rawLength,
    }
    return chunk
  }

  private chunkFrom(from: ChunkStart): RecordingChunk {
    return {
      motion: this.motion.slice(from.motion),
      speed: this.speed.slice(from.speed),
      handling: this.handling.slice(from.handling),
      proximity: this.proximity.slice(from.proximity),
      position: this.position.slice(from.position),
      pressure: this.pressure.slice(from.pressure),
      gnss: this.gnss.slice(from.gnss),
      audioFeatures: this.audioFeatures.slice(from.audioFeatures),
      // slice は中身を写した新しい配列を作る（subarray は元と同じ領域を指すので、あとで書き換わる）
      rawAudio: this.raw.slice(from.raw, this.rawLength),
    }
  }

  private appendRaw(block: Float32Array): void {
    const room = this.maxRawSamples - this.rawLength
    if (room <= 0) return
    const n = Math.min(room, block.length)
    if (this.rawLength + n > this.raw.length) {
      const grown = new Int16Array(Math.min(this.maxRawSamples, Math.max(this.raw.length * 2, this.rawLength + n, this.sampleRate)))
      grown.set(this.raw.subarray(0, this.rawLength))
      this.raw = grown
    }
    for (let i = 0; i < n; i++) this.raw[this.rawLength + i] = Math.max(-32768, Math.min(32767, Math.round(block[i] * 32768)))
    this.rawLength += n
  }
}

/** drain() で、どこまで取り出したか（種類ごとの件数） */
interface ChunkStart {
  motion: number
  speed: number
  handling: number
  proximity: number
  position: number
  pressure: number
  gnss: number
  audioFeatures: number
  raw: number
}

const EMPTY_START: ChunkStart = { motion: 0, speed: 0, handling: 0, proximity: 0, position: 0, pressure: 0, gnss: 0, audioFeatures: 0, raw: 0 }

/** 記録の一部（drain() で取り出した分）。生の音は 16bit 整数のまま持つ */
export interface RecordingChunk {
  motion: MotionSample[]
  speed: SpeedSample[]
  /** #103 より前に端末に保存した記録の一部には、ない */
  handling?: HandlingSample[]
  /** #37 より前に端末に保存した記録の一部には、ない */
  proximity?: ProximitySample[]
  /** #185 より前に端末に保存した記録の一部には、ない */
  position?: PositionSample[]
  pressure?: PressureSample[]
  gnss?: GnssSample[]
  audioFeatures: AudioFeatures[]
  rawAudio: Int16Array
}

/** 記録の全体に1つだけのもの */
export interface RecordingMeta {
  sampleRate: number
  durationSec: number
  labels: Label[]
}

/**
 * 取り出した順の一部をつなげて、Recording に戻す（端末の中に保存した記録を開くとき）。
 * 生の音がなければ空、ある分は -1〜1 に戻す
 */
export function assembleRecording(meta: RecordingMeta, chunks: readonly RecordingChunk[]): Recording {
  const rawLength = chunks.reduce((sum, c) => sum + c.rawAudio.length, 0)
  const audio = new Float32Array(rawLength)
  let offset = 0
  for (const c of chunks) {
    for (let i = 0; i < c.rawAudio.length; i++) audio[offset + i] = c.rawAudio[i] / 32768
    offset += c.rawAudio.length
  }
  // flatMap は、各一部の配列をつなげて1本にする（Ruby の flat_map）
  return {
    durationSec: meta.durationSec,
    sampleRate: meta.sampleRate,
    audio,
    audioFeatures: chunks.flatMap((c) => c.audioFeatures),
    motion: chunks.flatMap((c) => c.motion),
    speed: chunks.flatMap((c) => c.speed),
    // `?? []` は、ないとき（#103 より前に保存した一部）に空の配列を使う。Ruby の `c.handling || []`
    handling: chunks.flatMap((c) => c.handling ?? []),
    proximity: chunks.flatMap((c) => c.proximity ?? []),
    position: chunks.flatMap((c) => c.position ?? []),
    pressure: chunks.flatMap((c) => c.pressure ?? []),
    gnss: chunks.flatMap((c) => c.gnss ?? []),
    labels: meta.labels,
  }
}

/**
 * イベントから kind を外して、記録の形（SpeedSample・ProximitySample）にする。`{ kind, ...rest }` は Ruby の hash.except(:kind)。
 * 下の2行は「オーバーロード」：同じ関数に、引数の型ごとの戻り値の型を書き分ける（Ruby にはない。型だけの宣言）
 */
function withoutKind(event: Extract<SensorEvent, { kind: 'speed' }>): SpeedSample
function withoutKind(event: Extract<SensorEvent, { kind: 'proximity' }>): ProximitySample
function withoutKind({ kind: _kind, ...sample }: Extract<SensorEvent, { kind: 'speed' | 'proximity' }>): SpeedSample | ProximitySample {
  return sample
}
