/**
 * 音のかたまりを、共通の時計（計測開始からの秒）にそろえて、パイプラインに渡す形にする（#14）。
 *
 * 音の特徴量（AudioFeatureExtractor）は、時刻を「渡したサンプルの数 ÷ サンプリング周波数」で数える。
 * 実機では、次の3つで、この数え方と共通の時計がずれる。
 *
 * | ずれ | 起きること | ここでの補正 |
 * |---|---|---|
 * | マイクが動き出すまでの遅れ | 最初のかたまりが 0.3秒などで届く | 足りない分を無音で埋める |
 * | 途切れ（AudioContext が止められた） | #25 の実機で、音が 4.6秒途切れた | 途切れた分を無音で埋める |
 * | 長く使ったときのずれ | 音の時計と画面の時計の進み方が、わずかに違う | 許せる幅を超えたら、無音で埋めるか、重なった分を捨てる |
 *
 * 動きの特徴量は、イベントごとに時刻を持つので、そろえる必要はない。
 * 再生（PlaybackSource）では、かたまりの時刻がサンプルの数とちょうど合うので、何もしない。
 */

/** 無音を足すときに、一度に作る長さの上限（秒）。長い途切れで、大きな配列を一度に作らないため */
const MAX_FILL_SEC = 1

export class AudioAligner {
  private readonly sampleRate: number
  private readonly toleranceSamples: number
  /** 次のかたまりの先頭が来るはずの、サンプルの番号（計測開始を 0 とする） */
  private expected = 0
  /** これまでに足した無音・捨てたサンプルの数（画面で、補正が起きているかを見るため） */
  filledSamples = 0
  droppedSamples = 0

  /**
   * @param toleranceSec 期待した時刻と届いた時刻の差を、この幅までは気にしない（既定 0.05秒）。
   *   届く時刻のゆらぎで、補正を繰り返さないため
   */
  constructor(sampleRate: number, toleranceSec = 0.05) {
    this.sampleRate = sampleRate
    this.toleranceSamples = Math.round(toleranceSec * sampleRate)
  }

  /**
   * かたまり（先頭の時刻 t 秒と、サンプル）を受け取り、パイプラインに順に渡すサンプルの並びを返す。
   *
   * 次に期待する時刻などの状態は、呼んだ時点で更新する。返す並びは、長い途切れでも無音を 1秒ずつ作る
   * （ジェネレータ。Ruby の Enumerator のように、取り出すたびに1つずつ作る）
   */
  align(t: number, samples: Float32Array): Iterable<Float32Array> {
    const actual = Math.round(t * this.sampleRate)
    const diff = actual - this.expected
    let fill = 0

    if (diff > this.toleranceSamples) {
      // 遅れて届いた：その分を無音で埋めてから、かたまりを渡す
      fill = diff
      this.filledSamples += fill
    } else if (diff < -this.toleranceSamples) {
      // 早く届いた（音の時計が進んでいる）：もう渡した時刻と重なる分を捨てる
      const overlap = Math.min(-diff, samples.length)
      this.droppedSamples += overlap
      samples = samples.subarray(overlap)
    }
    // 幅の中のずれは気にせず、そのまま続ける（ずれがたまって幅を超えたら、上で補正される）
    this.expected += fill + samples.length
    return this.blocks(fill, samples)
  }

  /** 無音 fill サンプル（1秒ずつ）と、かたまりを順に返す */
  private *blocks(fill: number, samples: Float32Array): Generator<Float32Array> {
    const max = Math.round(MAX_FILL_SEC * this.sampleRate)
    for (let left = fill; left > 0; left -= max) yield new Float32Array(Math.min(max, left))
    if (samples.length > 0) yield samples
  }
}
