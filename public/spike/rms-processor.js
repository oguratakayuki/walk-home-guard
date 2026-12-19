/**
 * Spike #25：マイクの音を 0.5秒ずつ数え、音の大きさ（RMS）を画面側へ送る AudioWorklet。
 *
 * AudioWorklet は、音の処理専用のスレッドで動く。画面側（メインスレッド）が止まっても、
 * こちらは動き続けることがある。どちらが止まったかを見分けるため、かたまりの番号（seq）は
 * こちらで数える（音の時計）。届いた時刻は画面側で記録する。
 *
 * TypeScript ではなく JavaScript なのは、ビルドせずに public/ からそのまま読み込むため（Spike の一時的なコード）。
 */
class RmsProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    // sampleRate は AudioWorklet の中で使えるグローバル（AudioContext のサンプリング周波数）
    this.blockSize = Math.round(sampleRate * 0.5)
    this.sum = 0
    this.count = 0
    this.seq = 0
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0]
    if (channel) {
      for (let i = 0; i < channel.length; i++) {
        this.sum += channel[i] * channel[i]
        this.count += 1
        if (this.count >= this.blockSize) {
          const rms = Math.sqrt(this.sum / this.count)
          this.port.postMessage({ seq: this.seq, rmsDb: 20 * Math.log10(Math.max(rms, 1e-6)) })
          this.seq += 1
          this.sum = 0
          this.count = 0
        }
      }
    }
    // true を返すと、入力がなくても処理を続ける
    return true
  }
}

registerProcessor('rms-processor', RmsProcessor)
