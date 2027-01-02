/**
 * ルートの登録の画面（#175）の状態をまとめるフック。登録の始め・終え・やめると、一覧・家と勤め先の保存を持つ。
 *
 * 位置の受け取りは RouteRecorder（sensors）。ここは、その結果を画面の状態（useState）に写す。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { LatLon } from '../../core/geo.ts'
import {
  confirmTrip,
  type Direction,
  type Place,
  placeAt,
  type RegisteredTrip,
  setSegmentMode,
  type TransportMode,
} from '../../core/commuteRoute.ts'
import { currentPosition, RouteRecorder, type RouteRecorderState } from '../../sensors/RouteRecorder.ts'
import { importTripFile } from './tripExport.ts'
import { deleteAllRoutes, deletePlace, deleteTrip, listPlaces, listTrips, savePlace, saveTrip } from '../../sensors/routeStore.ts'

/** 本人が置ける場所（ADR-011 の 5。名前は本人が付ける形にするまで、この2つ） */
export const PLACE_KINDS = [
  { id: 'home', name: '家' },
  { id: 'work', name: '勤め先' },
] as const

export function useRouteRegistration() {
  const [trips, setTrips] = useState<RegisteredTrip[]>([])
  const [places, setPlaces] = useState<Place[]>([])
  const [live, setLive] = useState<RouteRecorderState | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  // useRef：描き直しをまたいで、登録中の RouteRecorder を覚えておく箱
  const recorderRef = useRef<RouteRecorder | null>(null)

  const reload = useCallback(async () => {
    const [t, p] = await Promise.all([listTrips(), listPlaces()])
    setTrips(t)
    setPlaces(p)
  }, [])

  // 最初に読むときは、reload を通さずに then で受け取る（記録モードの一覧と同じ形。effect の中で直に状態を変えない）
  const refresh = useCallback(() => {
    Promise.all([listTrips(), listPlaces()])
      .then(([t, p]) => {
        setTrips(t)
        setPlaces(p)
      })
      .catch((e: unknown) => setError(`一覧を読めませんでした：${e instanceof Error ? e.message : String(e)}`))
  }, [])
  // 画面を開いたときに読む（refresh は変わらないので、最初の1回だけ）。途中で止められた登録も一覧に出る
  useEffect(refresh, [refresh])

  // 画面を離れたら、登録を終える（タブは登録中に切り替えられないが、念のため）
  useEffect(() => () => void recorderRef.current?.finish(), [])

  /** 非同期の操作を 1つずつ行い、失敗したら理由を画面に出す */
  const run = useCallback(async (task: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await task()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }, [])

  const start = (direction: Direction) =>
    run(async () => {
      setNotice(null)
      const recorder = new RouteRecorder(places, (state, finished) => {
        setLive(state)
        if (state === null) {
          recorderRef.current = null
          if (finished === null) setNotice('ほとんど動いていないので、残しませんでした')
          reload().catch(() => {})
        }
      })
      recorderRef.current = recorder
      try {
        await recorder.start(direction)
      } catch (e) {
        recorderRef.current = null
        await recorder.cancel()
        throw e
      }
    })

  const finish = () => run(async () => void (await recorderRef.current?.finish()))
  const cancel = () => run(async () => void (await recorderRef.current?.cancel()))

  const setPlaceHere = (id: string, name: string) =>
    run(async () => {
      const at = await currentPosition()
      await savePlace(placeAt(id, name, at))
      setNotice(`今いる所を「${name}」にしました（精度 ${Math.round(at.accuracyM)}m）`)
      await reload()
    })

  /** 地図の長押しで置いた所を、家・勤め先にする（#177、ADR-011 の 5） */
  const setPlaceAtPoint = (id: string, name: string, at: LatLon) =>
    run(async () => {
      await savePlace(placeAt(id, name, at))
      setNotice(`地図で置いた所を「${name}」にしました`)
      await reload()
    })

  /** タイムラインで、区間の移動手段を直す（#177） */
  const setMode = (trip: RegisteredTrip, index: number, mode: TransportMode) =>
    run(async () => (await saveTrip(setSegmentMode(trip, index, mode)), await reload()))

  /** 「確かめた」：生の点を消して、線と区間だけを残す（ADR-011 の 2） */
  const confirm = (trip: RegisteredTrip) => run(async () => (await saveTrip(confirmTrip(trip)), await reload()))

  /** 書き出した JSON を、確かめる前の移動として読み込む（#203、開発用） */
  const importTrip = (text: string) =>
    run(async () => {
      const trip = importTripFile(text, trips.map((t) => t.id))
      await saveTrip(trip)
      setNotice('記録を読み込みました（確かめる前の移動として、一覧に足しました）')
      await reload()
    })

  const removePlace = (id: string) => run(async () => (await deletePlace(id), await reload()))
  const removeTrip = (id: string) => run(async () => (await deleteTrip(id), await reload()))
  const removeAll = () => run(async () => (await deleteAllRoutes(), await reload()))

  return {
    trips,
    places,
    live,
    busy,
    error,
    notice,
    start,
    finish,
    cancel,
    setPlaceHere,
    setPlaceAtPoint,
    setMode,
    confirm,
    importTrip,
    removePlace,
    removeTrip,
    removeAll,
  }
}
