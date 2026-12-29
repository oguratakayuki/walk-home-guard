/**
 * 登録した移動と、家・勤め先の場所を、端末の中（IndexedDB）に保存する（#175、ADR-011 の 2）。
 *
 * | 置き場（object store） | 中身 | キー |
 * |---|---|---|
 * | trips | 登録した移動（登録中・確かめ待ち・確かめた） | id |
 * | places | 家・勤め先 | id（'home'・'work'） |
 *
 * 記録モードの記録（recordingStore.ts）とは、別のデータベースにする。消し方と残す期間が違うため。
 * 外へは送らない。書き出しもしない（ADR-011）。
 *
 * ブラウザの API を使うので、Node のテストでは動かさない。中身の計算は core/commuteRoute.ts でテストする。
 */
import type { Place, RegisteredTrip } from '../core/commuteRoute.ts'

const DB_NAME = 'walk-home-guard-routes'
const DB_VERSION = 1

function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

let opening: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  // 開くのは1回だけ（Ruby の @db ||= ...）
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('trips', { keyPath: 'id' })
      db.createObjectStore('places', { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return opening
}

async function put(store: 'trips' | 'places', value: RegisteredTrip | Place): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(store, 'readwrite')
  tx.objectStore(store).put(value)
  await committed(tx)
}

async function remove(store: 'trips' | 'places', id: string): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(store, 'readwrite')
  tx.objectStore(store).delete(id)
  await committed(tx)
}

/** 登録中も、点が増えるたびに保存する。アプリが途中で止められても、そこまでは残る */
export const saveTrip = (trip: RegisteredTrip) => put('trips', trip)
export const deleteTrip = (id: string) => remove('trips', id)
export const savePlace = (place: Place) => put('places', place)
export const deletePlace = (id: string) => remove('places', id)

/** 登録した移動（新しい順） */
export async function listTrips(): Promise<RegisteredTrip[]> {
  const db = await openDb()
  const trips = await done<RegisteredTrip[]>(db.transaction('trips').objectStore('trips').getAll())
  return trips.toSorted((a, b) => b.startedAtMs - a.startedAtMs)
}

export async function listPlaces(): Promise<Place[]> {
  const db = await openDb()
  return done<Place[]>(db.transaction('places').objectStore('places').getAll())
}

/** 「すべて消す」：移動と場所の両方を消す（ADR-011 の 2。マス目は移動から作るので、保存していない） */
export async function deleteAllRoutes(): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(['trips', 'places'], 'readwrite')
  tx.objectStore('trips').clear()
  tx.objectStore('places').clear()
  await committed(tx)
}
