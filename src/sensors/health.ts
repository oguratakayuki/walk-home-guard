/**
 * 音・動きのセンサーが止まっていないかを見る（#14）。
 *
 * パイプラインは、同じ時刻の音と動きの両方がそろってから判定する。片方が止まると、判定がまったく出なくなる。
 * 今は画面で気づけないので（#11 の対案出しで判明）、最後に届いた時刻を覚えておき、
 * 一定の時間（既定 2秒）届かなければ「止まっている」とする。変わったときに、見守り画面（#15）へ知らせる。
 *
 * 時刻は、入力のハートビート（1秒ごと）で確かめる。ハートビートも共通の時計（計測開始からの秒）を使う。
 *
 * 音は、かたまりが届いていても、中身がすべて 0 なら「届いていない」と数える（hasSound）。
 * Android は、裏に回ったアプリがマイクを使い続けると、止めずに 0 だけの音を渡す（プライバシーのため。Android 9 から）。
 * #14 の実機の確認で、画面を消すと音の大きさが 0 になり、それでも「✅ 届いている」と出ていた。
 */

/**
 * 音のかたまりに、0 でないサンプルが1つでもあるか。本物のマイクの音は、静かな場所でもちょうど 0 だけにはならない
 */
export function hasSound(samples: Float32Array): boolean {
  // some は、1つでも条件を満たすか。Ruby の any?
  return samples.some((v) => v !== 0)
}

export interface SensorHealth {
  t: number
  /** 音が届いていない（マイクが止まった・AudioContext が止められた・0 だけの音が続く） */
  audioStalled: boolean
  /** 動きが届いていない（センサーが止まった・許可されていない） */
  motionStalled: boolean
}

export class HealthMonitor {
  private readonly stallSec: number
  // 最後に届いた時刻。まだ届いていなければ 0（計測開始）から数える
  private lastAudio = 0
  private lastMotion = 0
  private previous: SensorHealth | null = null

  constructor(stallSec = 2) {
    this.stallSec = stallSec
  }

  onAudio(t: number): void {
    this.lastAudio = Math.max(this.lastAudio, t)
  }

  onMotion(t: number): void {
    this.lastMotion = Math.max(this.lastMotion, t)
  }

  /** 時刻 t での状態を返す。前に返した状態から変わったときだけ、changed が true */
  check(t: number): SensorHealth & { changed: boolean } {
    const health = {
      t,
      audioStalled: t - this.lastAudio > this.stallSec,
      motionStalled: t - this.lastMotion > this.stallSec,
    }
    const changed =
      this.previous === null ||
      this.previous.audioStalled !== health.audioStalled ||
      this.previous.motionStalled !== health.motionStalled
    this.previous = health
    return { ...health, changed }
  }
}
