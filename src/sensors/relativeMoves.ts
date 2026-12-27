/**
 * 届いた位置から、緯度経度を残さずに「どれだけ動いたか」だけを求める（#118・#130、ADR-003 の追記）。
 *
 * LocationSource（Capacitor に依存する）から、計算の部分だけを取り出した純粋なクラス。単体テストで確かめる。
 *
 * 求めるもの
 * - 前の位置からの距離と秒数（moveM・moveSec、#118）
 * - 地下に入った点からのまっすぐの距離と秒数（fromEntryM・fromEntrySec、#130）。PM の案
 *   「地下に入った点が駅の近くで、そこからの移動が歩くより十分速ければ地下鉄」を、記録で確かめるため。
 *   前の位置からの距離を足していくと、地下で位置が往復に跳ぶ分（12/26 の記録で 887〜1,875m）まで足されて崩れる
 *
 * 地下に入った点の決め方
 * - 精度 30m 以下を「良い位置」、50m 以上を「粗い位置」とする（地上の速さ 0 の精度は最大 37m、地下は 100m ちょうどが多い）
 * - 良い位置のあとに、初めて粗い位置が来たら、**直前の良い位置**を入った点にする
 * - 地上に出て、良い位置が 10回続いたら消す。地上に出てすぐの数回にも距離を付ける（降りた駅までの距離が分かるため）
 *
 * 持つ緯度経度は、直前の位置・直前の良い位置・入った点の 3点だけ。このクラスの外には出さない。止めたら消す。
 */
import { distanceM, type LatLon } from '../core/geo.ts'

/** 良い位置とみなす精度の上限（m） */
const GOOD_ACCURACY_M = 30
/** 粗い位置とみなす精度の下限（m）。速さの判定（transport.ts の unreliableZeroAccuracyM）と同じ値 */
const COARSE_ACCURACY_M = 50
/** 地上に出たとみなす、良い位置が続く回数（位置は約 1秒ごと） */
const SURFACED_GOOD_COUNT = 10

export interface PositionFix extends LatLon {
  /** 計測を始めてからの時刻（秒） */
  t: number
  /** 位置の精度（m） */
  accuracyM: number
}

/** イベントに `...` で混ぜる形（Ruby の Hash#merge）。分からない値は、項目ごと省く */
export interface RelativeMove {
  moveM?: number
  moveSec?: number
  fromEntryM?: number
  fromEntrySec?: number
}

interface Point {
  at: LatLon
  t: number
}

export class RelativeMoves {
  private previous: Point | null = null
  private lastGood: Point | null = null
  private entry: Point | null = null
  /** 入った点を決めたあとに、良い位置が続いた回数 */
  private goodStreak = 0

  /** 位置を 1つ渡し、前の位置・入った点からの距離と秒数を返す */
  push(fix: PositionFix): RelativeMove {
    const here: Point = { at: { latitude: fix.latitude, longitude: fix.longitude }, t: fix.t }
    const result: RelativeMove = {}
    if (this.previous !== null) {
      result.moveM = distanceM(this.previous.at, here.at)
      result.moveSec = here.t - this.previous.t
    }
    this.previous = here

    const good = fix.accuracyM <= GOOD_ACCURACY_M
    const coarse = fix.accuracyM >= COARSE_ACCURACY_M
    // 入った点は、粗くなった最初の位置で決める。良い位置が一度もなければ決めない（屋内で始めた など）
    if (this.entry === null && coarse && this.lastGood !== null) {
      this.entry = this.lastGood
      this.goodStreak = 0
    }
    if (this.entry !== null) {
      result.fromEntryM = distanceM(this.entry.at, here.at)
      result.fromEntrySec = here.t - this.entry.t
      // 良い位置が続けば、地上に出たとみなして消す。30〜50m の位置は、どちらにも数えない
      if (good) this.goodStreak += 1
      else if (coarse) this.goodStreak = 0
      if (this.goodStreak >= SURFACED_GOOD_COUNT) this.entry = null
    }
    if (good) this.lastGood = here
    return result
  }

  /** 覚えている位置をすべて消す（止めたとき） */
  reset(): void {
    this.previous = null
    this.lastGood = null
    this.entry = null
    this.goodStreak = 0
  }
}
