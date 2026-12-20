/**
 * マイクの音を 1024 サンプルずつのかたまりにして、画面側（MicSource）へ送る AudioWorklet（#14）。
 *
 * AudioWorklet は、音の処理専用のスレッドで動く。process は 128 サンプル（約 2.7ms）ごとに呼ばれる。
 * 1024 サンプルたまったら、かたまりの先頭のサンプルの時刻（AudioContext の時計、秒）と一緒に送る。
 * 画面側は、この時刻を共通の時計（計測開始からの秒）に直す。
 *
 * TypeScript ではなく JavaScript なのは、ビルドせずに public/ からそのまま読み込むため
 * （AudioWorklet は、画面のコードとは別のファイルとして読み込む決まり）。
 */
const CHUNK = 1024

class CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.buffer = new Float32Array(CHUNK)
    this.filled = 0
    // かたまりの先頭のサンプルの時刻（AudioContext の時計、秒）
    this.startTime = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (!channel) return true
    for (let i = 0; i < channel.length; i++) {
      if (this.filled === 0) {
        // currentTime と sampleRate は、AudioWorklet の中で使えるグローバル。
        // currentTime は、今の 128 サンプルの先頭の時刻なので、i 個分を足す
        this.startTime = currentTime + i / sampleRate
      }
      this.buffer[this.filled] = channel[i]
      this.filled += 1
      if (this.filled === CHUNK) {
        // buffer をそのまま渡す（コピーしない）。渡したあとは使えなくなるので、新しく作る
        this.port.postMessage({ contextTime: this.startTime, samples: this.buffer }, [this.buffer.buffer])
        this.buffer = new Float32Array(CHUNK)
        this.filled = 0
      }
    }
    // true を返すと、入力がなくても処理を続ける
    return true
  }
}

registerProcessor('capture-processor', CaptureProcessor)
