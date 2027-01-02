/**
 * 周りの投稿を reportApi から取るフック（#200）。ルート画面の地図に出す。
 *
 * 中心も区画に丸めてから問い合わせる（cellOf）。将来サーバに問い合わせるときも、正確な位置を送らないため。
 * useEffect は、中心が変わったときにだけ取り直す（React のフック。Rails でいえば、画面を開いたときの読み込み）。
 */
import { useEffect, useState } from 'react'
import type { LatLon } from '../../core/geo.ts'
import { cellOf, type SharedReport } from '../../core/hazardReport.ts'
import { reportApi } from './reportApi.ts'

/** 周りとみなす半径（m） */
export const NEARBY_RADIUS_M = 1000

export function useNearbyReports(center: LatLon | null): { reports: SharedReport[]; error: string | null } {
  const [reports, setReports] = useState<SharedReport[]>([])
  const [error, setError] = useState<string | null>(null)
  // 区画に丸めた中心の数を、依存に使う（同じ区画なら取り直さない。オブジェクトは毎回作り直されるので、数で見る）
  const lat = center ? cellOf(center).lat : null
  const lon = center ? cellOf(center).lon : null
  useEffect(() => {
    if (lat === null || lon === null) return
    let cancelled = false
    reportApi
      .nearby({ cell: { lat, lon }, radiusM: NEARBY_RADIUS_M })
      .then((res) => !cancelled && (setReports(res.reports), setError(null)))
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
    return () => {
      cancelled = true
    }
  }, [lat, lon])
  return { reports, error }
}
