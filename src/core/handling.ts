/**
 * スマホを操作しているか（#103）。入力（sensors）から届く「画面へのタッチ」「このアプリが前に出た・裏に回った」の
 * 知らせから、今、手に取って操作しているようかを決める。
 *
 * 操作している間は、傾きの変化（pitchChangeDeg）を Lv.2 の「動き」の材料から外す（alertLevel.ts）。
 * 実機の記録（2026-12-23・24）で、記録のボタンを押す・記録を止めるために手に取ると、傾きの変化が普段の 10〜50倍に外れ、
 * 近くの音と重なって Lv.2 になったため。
 * #113 で、操作していなくても傾きを外すのが既定になった（ほかのアプリを見る・ポケットから出す瞬間は、ここでは分からないため）。
 * そのため、既定のままなら Lv.2 の判定は操作中かどうかで変わらない。操作の記録（handling.csv）は、急な揺れの扱いなどを
 * あとで決める材料として残す。
 * 操作中に見守りを止めはしない（歩きスマホは、ひったくり・声かけで狙われやすい。PM 2026-12-23）。揺れ・急な揺れ・回転・
 * 音は今までどおり使うので、つかまれる・もみ合いは Lv.2 まで上がる（合成データで、傾きを外しても動きの d² は閾値の数千倍）。
 *
 * | 知らせ | 操作中とみなす間 |
 * |------|------|
 * | このアプリが前に出ている（visible） | 前に出ている間ずっと。画面を見ている＝手に持っている |
 * | 画面へのタッチ（touch） | タッチから touchHoldSec 秒（既定 5秒）。裏に回る直前のタッチ（記録を止める・画面を消す）も含める |
 *
 * ほかのアプリを見ている間（このアプリは裏）は分からない。Android の画面の点灯（PowerManager.isInteractive）は、
 * ネイティブのプラグインが要るので後回し（#103）。
 *
 * core はブラウザの API に依存しない決まりなので、ここは知らせを受け取るだけ。拾うのは sensors/DeviceSource.ts。
 */

/** 操作の知らせ。visible・hidden は、このアプリが前に出た・裏に回った（画面を消したときも hidden） */
export interface HandlingSample {
  /** 計測を始めてからの時刻（秒） */
  t: number
  action: HandlingAction
}

export const HANDLING_ACTIONS = ['touch', 'visible', 'hidden'] as const
// `(typeof X)[number]` は、配列の要素の型（'touch' | 'visible' | 'hidden'）
export type HandlingAction = (typeof HANDLING_ACTIONS)[number]

export interface HandlingOptions {
  /** タッチのあと、操作中とみなす時間（秒）。既定 5 */
  touchHoldSec?: number
}

export class HandlingTracker {
  private readonly touchHoldSec: number
  /** このアプリが前に出ているか。知らせがまだなければ false（画面を消して見守るのが、本来の使い方） */
  private visible = false
  private lastTouch = -Infinity

  constructor(options: HandlingOptions = {}) {
    this.touchHoldSec = options.touchHoldSec ?? 5
  }

  push(s: HandlingSample): void {
    if (s.action === 'touch') this.lastTouch = s.t
    else this.visible = s.action === 'visible'
  }

  /** 時刻 t に、操作しているようか */
  isHandling(t: number): boolean {
    return this.visible || t - this.lastTouch <= this.touchHoldSec
  }
}
