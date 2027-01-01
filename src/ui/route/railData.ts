/**
 * アプリに入れた路線と駅（public/data/rail-fukuoka.json、#187）を読み、線路のつながりを作る。
 *
 * 約 350KB あるので、移動を開いたときに初めて読む。1回読んだら、アプリを閉じるまで使い回す。
 * 外へは通信しない（アプリの中のファイルを読むだけ）。
 */
import { buildRailNetwork, type RailData, type RailNetwork } from '../../core/railNetwork.ts'
import { buildRailIndex, type RailIndex } from '../../core/tripModes.ts'

/** 地下鉄の線路のつながり（#187）と、地上の線路と駅を近くから探す形（#176） */
export interface Rail {
  net: RailNetwork
  index: RailIndex
}

/** 読んでいる途中・読み終えたもの。2回目からは、同じ Promise を返す */
let loading: Promise<Rail> | null = null

export function loadRail(): Promise<Rail> {
  // ??= は、まだなければ右を入れる（Ruby の ||=）
  loading ??= fetch(`${import.meta.env.BASE_URL}data/rail-fukuoka.json`)
    .then((res) => {
      if (!res.ok) throw new Error(`路線のデータを読めませんでした（${res.status}）`)
      return res.json() as Promise<RailData>
    })
    .then((data) => ({ net: buildRailNetwork(data), index: buildRailIndex(data) }))
  // 失敗したら、次に開いたときに読み直せるよう、覚えたものを消す
  loading.catch(() => {
    loading = null
  })
  return loading
}

/** 出典の表示（CC BY 4.0 の決まり：出典と、加工したこと） */
export const RAIL_ATTRIBUTION = '路線・駅：「国土数値情報（鉄道データ）」（国土交通省）を加工して作成'
