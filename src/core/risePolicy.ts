/**
 * 警戒レベルを上げてよいか（riseAllowed）を決める。ADR-006 の「警戒の側で決める」部分（#93）。
 *
 * 材料は、今の動き（motionActivity.ts）と移動手段（transport.ts）の結果だけ。移動手段をどう決めたか
 * （速さ・動き、のちに普段の行動・ユーザーの修正）は見ないので、移動手段の中身を差し替えても、ここは変わらない。
 *
 * 上げてよいのは、次のどちらか：
 * - 今、大きな揺れ（つかまれて振りほどいた、かもしれない）。移動手段によらず、すぐに上げてよい
 * - 直近 2分以内に歩いた・走った・もみ合った、かつ、移動手段が乗り物でなく、今が乗り物で動いているようでもない
 *   - 2分の猶予は、信号で立ち止まったところをつかまれる場面を見逃さないため
 *   - 今の様子も見るのは、乗った直後、「乗り物」と決まるまでの 10秒に、走行音で上がらないようにするため
 *   - 移動手段が「分からない」（見守りを始めた直後）は、歩きと同じに扱う。乗り物とみなして本当の危険を
 *     見逃すのが、いちばん困る取り違えだから
 *
 * 電車・バスの中や、長く座っている間に上げないのは、車内放送・段差の揺れ・ブレーキで上がるのを防ぐため（#56）。
 */
import type { Activity } from './motionActivity.ts'
import type { TransportState } from './transport.ts'

export interface RisePolicyOptions {
  /** 歩いた・走った・もみ合ったあと、レベルを上げてよい時間（秒）。既定 120 */
  onFootGraceSec?: number
}

export class RisePolicy {
  private readonly onFootGraceSec: number
  /** 最後に歩いた・走った・もみ合った時刻 */
  private lastOnFootT = -Infinity

  constructor(options: RisePolicyOptions = {}) {
    this.onFootGraceSec = options.onFootGraceSec ?? 120
  }

  /** 0.5秒ごとの動きと移動手段を渡し、レベルを上げてよいかを返す */
  push(t: number, activity: Activity, transport: TransportState): boolean {
    if (activity === 'walk' || activity === 'run' || activity === 'largeShake') this.lastOnFootT = t
    if (activity === 'largeShake') return true
    const onFootRecently = t - this.lastOnFootT <= this.onFootGraceSec
    return onFootRecently && transport.mode !== 'vehicle' && !transport.movingByVehicle
  }
}
