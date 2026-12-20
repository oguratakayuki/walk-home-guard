/**
 * 音の特徴量。マイクの波形を、0.5秒ごとに5つの数値にまとめる。
 *
 * | 特徴量       | 意味                                   | 想定する変化                 |
 * |--------------|----------------------------------------|------------------------------|
 * | rmsDb        | 音の大きさ（dBFS。最大の音が 0dB）     | 大声・物音で上がる           |
 * | centroidHz   | スペクトル重心。音の「明るさ」         | 悲鳴のような高い声で上がる   |
 * | highRatio    | 2kHz より上のエネルギーの割合（0〜1）  | 叫び声・ブレーキ音で上がる   |
 * | fluxDb       | 前の窓から増えたエネルギーの割合（dB） | 急な物音・声の出だしで上がる |
 * | snrDb        | 直近の静かなときの大きさからの差（dB） | 周りの騒がしさによらず「急に大きくなった」を捉える |
 *
 * 流れ：波形を 2048 サンプル（48kHz で約43ms）ずつ、1024 サンプルずらしながら切り出し、
 * Hann 窓をかけて FFT する。0.5秒分の窓の結果をまとめて、1つの特徴量にする。
 * 式と、パラメータを選んだ理由は docs/05-math.md の 1。
 */
import { hannWindow, magnitudeSpectrum } from './fft.ts'

export interface AudioFeatures {
  /** このまとまり（0.5秒）の終わりの時刻。最初に渡したサンプルを 0秒とする */
  t: number
  rmsDb: number
  centroidHz: number
  highRatio: number
  fluxDb: number
  snrDb: number
}

export interface AudioFeatureOptions {
  /** 窓の長さ（サンプル数）。2 のべき乗。既定 2048 */
  frameSize?: number
  /** 窓をずらす幅（サンプル数）。既定は窓の半分（50% の重なり） */
  hopSize?: number
  /** 特徴量を出す周期（秒）。既定 0.5 */
  blockSec?: number
  /** 「高い音」とみなす下限の周波数（Hz）。既定 2000 */
  highBandHz?: number
  /** 雑音の床を求めるのに使う、直近のまとまりの数。既定 20（0.5秒 × 20 = 10秒） */
  noiseHistoryBlocks?: number
}

/**
 * 無音のときに log が −∞ にならないよう、振幅に下限を設ける。
 * 1e-6 は −120dBFS で、スマホのマイクの雑音（−90dBFS 前後）よりずっと小さい
 */
const MIN_AMPLITUDE = 1e-6

/** エネルギー（振幅の2乗）の下限。割り算で 0 にならないように */
const MIN_POWER = MIN_AMPLITUDE ** 2
/** スペクトルフラックスの下限（窓が1つもない・音がまったく増えないとき）。−120dB */
const FLUX_FLOOR_DB = -120

/** 振幅を dB に変える。20·log10(a)。下限は −120dB */
export function toDb(amplitude: number): number {
  return 20 * Math.log10(Math.max(amplitude, MIN_AMPLITUDE))
}

/**
 * 波形を少しずつ受け取り、0.5秒ごとに特徴量を返す。
 *
 * マイクから届くかたまりの長さは、機種やブラウザで変わる。かたまりの区切りに結果が左右されないよう、
 * 受け取ったサンプルを内部にためて、窓・まとまりの区切りは「最初からの何サンプル目か」で決める。
 * そのため、同じ波形なら、どんな長さのかたまりで渡しても同じ結果になる（テストで確かめている）。
 *
 * 使い方：
 *   const extractor = new AudioFeatureExtractor(48000)
 *   for (const chunk of chunks) for (const f of extractor.push(chunk)) console.log(f.rmsDb)
 */
export class AudioFeatureExtractor {
  private readonly sampleRate: number
  private readonly frameSize: number
  private readonly hopSize: number
  private readonly blockSize: number
  private readonly highBandBin: number
  private readonly noiseHistoryBlocks: number
  private readonly hann: Float64Array

  /** まだ使い終わっていないサンプル。buffer[0] は、最初から数えて bufferStart 番目のサンプル */
  private buffer = new Float32Array(0)
  private bufferStart = 0
  /** これまでに受け取ったサンプルの数 */
  private received = 0
  /** 次に切り出す窓の先頭（最初から何サンプル目か） */
  private nextFrameStart = 0
  /** 今まとめているまとまりの先頭（最初から何サンプル目か） */
  private blockStart = 0

  // 今のまとまりで、窓ごとの結果を足し込んでいくもの
  private blockPower: Float64Array
  private blockFluxDb = FLUX_FLOOR_DB
  /** 1つ前の窓の、周波数ごとのエネルギー。スペクトルフラックスの計算に使う */
  private previousPower: Float64Array | null = null
  /** 直近のまとまりの rmsDb。雑音の床（下位10%）を求めるのに使う */
  private recentRmsDb: number[] = []

  constructor(sampleRate: number, options: AudioFeatureOptions = {}) {
    // Ruby の def initialize(sample_rate, options = {}) にあたる。
    // `options.frameSize ?? 2048` は「値がなければ 2048」。Ruby の options.fetch(:frame_size, 2048)
    this.sampleRate = sampleRate
    this.frameSize = options.frameSize ?? 2048
    this.hopSize = options.hopSize ?? this.frameSize / 2
    this.blockSize = Math.round((options.blockSec ?? 0.5) * sampleRate)
    // k 番目の周波数は k × sampleRate / frameSize なので、2000Hz に当たる番号に直す
    this.highBandBin = Math.ceil(((options.highBandHz ?? 2000) * this.frameSize) / sampleRate)
    this.noiseHistoryBlocks = options.noiseHistoryBlocks ?? 20
    this.hann = hannWindow(this.frameSize)
    this.blockPower = new Float64Array(this.frameSize / 2 + 1)
  }

  /** サンプルを渡す。このかたまりで出来上がったまとまりの特徴量を、古い順に返す（0件のこともある） */
  push(samples: Float32Array): AudioFeatures[] {
    this.append(samples)
    const results: AudioFeatures[] = []

    for (;;) {
      const blockEnd = this.blockStart + this.blockSize
      // 窓は、その最後のサンプルが入っているまとまりに数える。
      // こうすると、時刻 t の特徴量は t より前のサンプルだけで決まる（先のサンプルを待たない）
      const frameEnd = this.nextFrameStart + this.frameSize
      if (frameEnd > blockEnd) {
        // 次の窓はもう次のまとまりのもの。今のまとまりのサンプルがそろっていれば、締める
        if (this.received < blockEnd) break
        results.push(this.finishBlock(blockEnd))
        continue
      }
      if (frameEnd > this.received) break // 窓の分のサンプルがまだない
      this.addFrame(this.slice(this.nextFrameStart, this.frameSize))
      this.nextFrameStart += this.hopSize
    }

    this.discardUsed()
    return results
  }

  /** 1つの窓を FFT し、今のまとまりに足し込む */
  private addFrame(frame: Float32Array): void {
    // 途切れ（0 が続く区間）を含む窓は「データなし」として扱い、フラックスの比べる相手にしない（#14）。
    // 実機で音が途切れた間は、detect が 0 で埋める。0 を含む窓を相手にすると、音が戻った瞬間に
    // 「無音から急に増えた」とみなされ、誤検知する。途切れの境目をまたぐ窓（ほとんど 0 で、少しだけ音がある）も同じ
    if (hasDropout(frame)) return
    const magnitude = magnitudeSpectrum(frame, this.hann)
    const power = new Float64Array(magnitude.length)
    for (let k = 0; k < magnitude.length; k++) {
      power[k] = magnitude[k] ** 2
      this.blockPower[k] += power[k]
    }

    // スペクトルフラックス：前の窓より増えたエネルギーの合計を、前の窓のエネルギーの合計で割り、dB にする。
    // 小さくなった分は数えない（音の出だしだけを捉えたいので。音が止んだときは上げない）。
    // 割合にするので、周りの騒がしさによらない。雑音だけなら −3dB 前後、急に 10倍の音が出れば +10dB 前後になる。
    // （最初は「周波数ごとの dB の増え方の平均」にしたが、叫び声のように数本の周波数だけが増える音では、
    //   残りの雑音のばらつきに埋もれて上がらなかった。docs/05-math.md の 1）
    if (this.previousPower) {
      let rise = 0
      let previousTotal = 0
      for (let k = 1; k < power.length; k++) {
        rise += Math.max(0, power[k] - this.previousPower[k])
        previousTotal += this.previousPower[k]
      }
      const fluxDb = 10 * Math.log10(Math.max(rise, MIN_POWER) / Math.max(previousTotal, MIN_POWER))
      this.blockFluxDb = Math.max(this.blockFluxDb, fluxDb)
    }
    this.previousPower = power
  }

  /** 今のまとまりを締めて特徴量を作り、次のまとまりの準備をする */
  private finishBlock(blockEnd: number): AudioFeatures {
    // 音の大きさは、窓を通さない元の波形から求める（窓の重なりや重みの影響を受けないように）
    const samples = this.slice(this.blockStart, this.blockSize)
    let sumSquares = 0
    for (const v of samples) sumSquares += v * v
    const rmsDb = toDb(Math.sqrt(sumSquares / samples.length))

    // スペクトル重心と高域の割合は、0.5秒分の窓のエネルギーを足したものから求める。
    // 窓ごとに求めて平均するより、無音に近い窓のばらついた値に引っ張られにくい。
    // k = 0（0Hz、直流）は音の高さと関係ないので除く
    let total = 0
    let weighted = 0
    let high = 0
    for (let k = 1; k < this.blockPower.length; k++) {
      const power = this.blockPower[k]
      total += power
      weighted += power * ((k * this.sampleRate) / this.frameSize)
      if (k >= this.highBandBin) high += power
    }

    // 雑音の床：直近 10秒の rmsDb の下位10%。「この場所の、静かなときの大きさ」とみなす。
    // 途切れ（0 が続く区間）を含むまとまりは、床に入れない（#14）。入れると床が −120dB 近くまで下がり、
    // 音が戻ってから 10秒の間、ふつうの雑音が +80dB 以上に見えてしまう
    if (!hasDropout(samples)) {
      this.recentRmsDb.push(rmsDb)
      if (this.recentRmsDb.length > this.noiseHistoryBlocks) this.recentRmsDb.shift()
    }
    // まだ床がない（最初から無音）ときは、この値そのものを床にする（SNR 0dB）
    const noiseFloorDb = this.recentRmsDb.length > 0 ? percentile(this.recentRmsDb, 0.1) : rmsDb

    const features: AudioFeatures = {
      t: blockEnd / this.sampleRate,
      rmsDb,
      // 無音（エネルギー 0）のときは 0 にする（0 で割ると NaN になり、後の計算がすべて壊れる）
      centroidHz: total > 0 ? weighted / total : 0,
      highRatio: total > 0 ? high / total : 0,
      fluxDb: this.blockFluxDb,
      snrDb: rmsDb - noiseFloorDb,
    }

    this.blockStart = blockEnd
    this.blockPower.fill(0)
    this.blockFluxDb = FLUX_FLOOR_DB
    return features
  }

  /** 受け取ったサンプルを、ためているものの後ろにつなぐ */
  private append(samples: Float32Array): void {
    const joined = new Float32Array(this.buffer.length + samples.length)
    joined.set(this.buffer)
    joined.set(samples, this.buffer.length)
    this.buffer = joined
    this.received += samples.length
  }

  /** 最初から数えて start 番目から length 個のサンプル（コピーせず、同じメモリを指す） */
  private slice(start: number, length: number): Float32Array {
    const offset = start - this.bufferStart
    return this.buffer.subarray(offset, offset + length)
  }

  /** 窓にも、まとまりの音の大きさにも、もう使わないサンプルを捨てる */
  private discardUsed(): void {
    const keepFrom = Math.min(this.nextFrameStart, this.blockStart)
    const drop = keepFrom - this.bufferStart
    if (drop <= 0) return
    this.buffer = this.buffer.slice(drop)
    this.bufferStart = keepFrom
  }
}

/**
 * 途切れとみなす、0 が続く長さ（サンプル数）。48kHz で約 1.3ms。
 * 本物のマイクの音も、16bit で記録された静かな音では、ちょうど 0 がところどころに出る。
 * ただし 64 個も続くことは、音が途切れた（detect が 0 で埋めた）とき以外にはない
 */
const DROPOUT_RUN = 64

/** ちょうど 0 が DROPOUT_RUN 個以上続く区間を含むか（音が途切れた間に、detect が 0 で埋めたもの） */
function hasDropout(samples: Float32Array): boolean {
  let run = 0
  for (const v of samples) {
    run = v === 0 ? run + 1 : 0
    if (run >= DROPOUT_RUN) return true
  }
  return false
}

/** 値の並びの、下から p の割合の位置の値（p = 0.1 なら下位10%）。並びは変えない */
function percentile(values: number[], p: number): number {
  // toSorted は並べ替えた新しい配列を返す（元の配列は変えない）。Ruby の sort（sort! ではない）
  const sorted = values.toSorted((a, b) => a - b)
  return sorted[Math.floor(p * (sorted.length - 1))]
}
