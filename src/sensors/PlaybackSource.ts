/**
 * Recording（録った・合成したデータ）を、マイクやセンサーと同じイベントの形で流す SensorSource。
 *
 * - speed = 1：実際の時間どおりに流す（画面で見せるとき）
 * - speed = 10：10倍の速さで流す
 * - speed = Infinity：待たずに一気に流す（テスト・まとめての評価）
 *
 * 音（生の音か、求め済みの音の特徴量。#21）・動き・速さ・ハートビートは、時刻の順に混ぜて流す。実機でも、音のかたまりと加速度のイベントは
 * 交互に届くので、受け取る側が同じ順番を前提にできる。
 */
import type { AudioChunk, Recording, SensorEvent, SensorListener, SensorSource } from './SensorSource.ts'

export interface PlaybackOptions {
  /** 再生の速さ。1 が等倍、Infinity は待たずに流す */
  speed?: number
  /** 音のかたまりのサンプル数。マイクの入力に合わせて 1024 を既定にする */
  chunkSize?: number
  /** ハートビートの間隔（秒） */
  heartbeatIntervalSec?: number
}

export class PlaybackSource implements SensorSource {
  readonly name: string
  private readonly recording: Recording
  private readonly speed: number
  private readonly chunkSize: number
  private readonly heartbeatIntervalSec: number
  private stopped = false

  constructor(name: string, recording: Recording, options: PlaybackOptions = {}) {
    this.name = name
    this.recording = recording
    // `??` は左が null か undefined のときだけ右を使う。Ruby の `options[:speed] || 1` に近いが、
    // 0 を「指定なし」と取り違えない
    this.speed = options.speed ?? 1
    this.chunkSize = options.chunkSize ?? 1024
    this.heartbeatIntervalSec = options.heartbeatIntervalSec ?? 1
  }

  async start(listener: SensorListener): Promise<void> {
    this.stopped = false
    const startedAt = Date.now()
    for (const event of this.events()) {
      if (this.stopped) return
      if (Number.isFinite(this.speed)) {
        // 再生を始めてから、このイベントの時刻（を速さで割った時間）まで待つ
        const waitMs = (event.t / this.speed) * 1000 - (Date.now() - startedAt)
        if (waitMs > 0) await sleep(waitMs)
        if (this.stopped) return
      }
      listener(event)
    }
  }

  stop(): void {
    this.stopped = true
  }

  /**
   * 流すイベントを、時刻の順に1つずつ作って返す。
   *
   * `function*` はジェネレータ。`yield` のたびに1つ値を返して一時停止し、次を求められたら続きから動く。
   * Ruby の Enumerator（Enumerator.new { |y| y << ... }）と同じ考え方。全部を配列に作らないので、
   * 長い録音でもメモリを使いすぎない。
   */
  private *events(): Generator<SensorEvent> {
    const { sampleRate, motion, durationSec } = this.recording
    const speed = this.recording.speed ?? []
    const handling = this.recording.handling ?? []
    const proximity = this.recording.proximity ?? []
    const features = this.recording.audioFeatures ?? []
    // 特徴量があれば、生の音は流さない（特徴量だけの記録では、生の音は空）
    const audio = features.length > 0 ? new Float32Array(0) : this.recording.audio
    let featuresIndex = 0
    let audioIndex = 0
    let motionIndex = 0
    let speedIndex = 0
    let handlingIndex = 0
    let proximityIndex = 0
    let nextHeartbeat = 0
    // 位置・気圧・衛星（#185）。ほかと同じく、時刻の順に混ぜる
    const extras = [
      { kind: 'position' as const, rows: this.recording.position ?? [], index: 0 },
      { kind: 'pressure' as const, rows: this.recording.pressure ?? [], index: 0 },
      { kind: 'gnss' as const, rows: this.recording.gnss ?? [], index: 0 },
    ]

    while (true) {
      const audioT = audioIndex < audio.length ? audioIndex / sampleRate : Infinity
      const featuresT = featuresIndex < features.length ? features[featuresIndex].t : Infinity
      const motionT = motionIndex < motion.length ? motion[motionIndex].t : Infinity
      const speedT = speedIndex < speed.length ? speed[speedIndex].t : Infinity
      const handlingT = handlingIndex < handling.length ? handling[handlingIndex].t : Infinity
      const proximityT = proximityIndex < proximity.length ? proximity[proximityIndex].t : Infinity
      const heartbeatT = nextHeartbeat <= durationSec ? nextHeartbeat : Infinity
      const extraT = extras.map((e) => (e.index < e.rows.length ? e.rows[e.index].t : Infinity))
      const t = Math.min(audioT, featuresT, motionT, speedT, handlingT, proximityT, heartbeatT, ...extraT)
      if (t === Infinity) return
      const extra = extras.find((_, i) => extraT[i] === t)

      // 同じ時刻なら、ハートビート → 音 → 動き → 速さ → 操作 → 接近センサー の順に流す
      if (t === heartbeatT) {
        yield { kind: 'heartbeat', t }
        nextHeartbeat += this.heartbeatIntervalSec
      } else if (t === audioT) {
        yield this.audioChunk(audioIndex)
        audioIndex += this.chunkSize
      } else if (t === featuresT) {
        yield { kind: 'audioFeatures', t, features: features[featuresIndex] }
        featuresIndex += 1
      } else if (t === motionT) {
        yield { kind: 'motion', ...motion[motionIndex] }
        motionIndex += 1
      } else if (t === speedT) {
        yield { kind: 'speed', ...speed[speedIndex] }
        speedIndex += 1
      } else if (t === handlingT) {
        yield { kind: 'handling', ...handling[handlingIndex] }
        handlingIndex += 1
      } else if (extra) {
        // as で、kind と行の組み合わせが正しいと伝える（3種類を同じ書き方で流すため）
        yield { kind: extra.kind, ...extra.rows[extra.index] } as SensorEvent
        extra.index += 1
      } else {
        yield { kind: 'proximity', ...proximity[proximityIndex] }
        proximityIndex += 1
      }
    }
  }

  private audioChunk(start: number): AudioChunk {
    const { audio, sampleRate } = this.recording
    return {
      kind: 'audio',
      t: start / sampleRate,
      sampleRate,
      // subarray はコピーせずに、元の配列の一部を指す（Ruby の slice と違い、新しい配列を作らない）。
      // 最後のかたまりは、残りが chunkSize より短くなる
      samples: audio.subarray(start, start + this.chunkSize),
    }
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}
