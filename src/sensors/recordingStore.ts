/**
 * 記録モード（#21）の記録を、端末の中（IndexedDB）に保存する。
 *
 * 記録の途中も、数秒ごとに増えた分（Recorder.drain()）を足していく。アプリが途中で止められても
 * （Android がメモリのために WebView を消すなど）、それまでの分は残り、一覧から開ける。
 *
 * | 置き場（object store） | 中身 | キー |
 * |---|---|---|
 * | sessions | 記録の全体に1つだけのもの（始めた時刻・長さ・ラベル・止めたか） | id |
 * | chunks | 増えた分（動き・速さ・音の特徴量・生の音） | [記録の id, 通し番号] |
 *
 * IndexedDB は、ブラウザに入っているデータベース（Rails の ActiveRecord より、キーと値の保存に近い）。
 * 端末の中だけに置かれ、アプリを消すと一緒に消える。外に出すのは、PM が「書き出す」を押したときだけ（recordingExport.ts）。
 *
 * ブラウザの API を使うので、Node のテストでは動かさない。つなげ方（assembleRecording）は recorder.ts でテストする。
 */
import { assembleRecording, type RecordingChunk } from './recorder.ts'
import type { Label, Recording } from './SensorSource.ts'

const DB_NAME = 'walk-home-guard-recordings'
const DB_VERSION = 1

/** 記録の全体の情報（一覧に出す） */
export interface RecordingSession {
  id: string
  /** 始めた時刻（Date.now() の値）。名前と並び順に使う */
  startedAtMs: number
  sampleRate: number
  durationSec: number
  labels: Label[]
  /** 生の音を残したか */
  keepRawAudio: boolean
  /** 「停止」で終えたか。false のまま残っていたら、途中で止められた記録 */
  finished: boolean
  /** chunks の数（次の通し番号） */
  chunkCount: number
}

interface StoredChunk extends RecordingChunk {
  sessionId: string
  seq: number
}

/** IDBRequest（コールバックで結果を返す昔の形）を、Promise にする */
function done<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

/** 書き込みのまとまり（トランザクション）が終わるまで待つ */
function committed(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
    tx.onabort = () => reject(tx.error)
  })
}

let opening: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  // 何度呼んでも、開くのは1回だけ（Ruby の @db ||= ...）
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION)
    // 初めて開いたとき（版が上がったとき）に、置き場を作る（Rails のマイグレーションにあたる）
    request.onupgradeneeded = () => {
      const db = request.result
      db.createObjectStore('sessions', { keyPath: 'id' })
      db.createObjectStore('chunks', { keyPath: ['sessionId', 'seq'] })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  return opening
}

/** 新しい記録を作る */
export async function createSession(session: Omit<RecordingSession, 'id' | 'chunkCount' | 'finished' | 'durationSec' | 'labels'>): Promise<RecordingSession> {
  const full: RecordingSession = { ...session, id: `rec-${session.startedAtMs}`, durationSec: 0, labels: [], finished: false, chunkCount: 0 }
  const db = await openDb()
  const tx = db.transaction('sessions', 'readwrite')
  tx.objectStore('sessions').put(full)
  await committed(tx)
  return full
}

/**
 * 増えた分を足し、長さ・ラベル・止めたかを更新する。sessions と chunks を1つのまとまりで書くので、
 * 途中で止められても、片方だけが書かれることはない
 */
export async function appendChunk(
  session: RecordingSession,
  chunk: RecordingChunk,
  update: { durationSec: number; labels: Label[]; finished?: boolean },
): Promise<RecordingSession> {
  const next: RecordingSession = { ...session, ...update, finished: update.finished ?? session.finished, chunkCount: session.chunkCount + 1 }
  const db = await openDb()
  const tx = db.transaction(['sessions', 'chunks'], 'readwrite')
  const stored: StoredChunk = { ...chunk, sessionId: session.id, seq: session.chunkCount }
  tx.objectStore('chunks').put(stored)
  tx.objectStore('sessions').put(next)
  await committed(tx)
  return next
}

/** 保存した記録の一覧（新しい順） */
export async function listSessions(): Promise<RecordingSession[]> {
  const db = await openDb()
  const sessions = await done<RecordingSession[]>(db.transaction('sessions').objectStore('sessions').getAll())
  return sessions.toSorted((a, b) => b.startedAtMs - a.startedAtMs)
}

/** 記録の id の chunks を、通し番号の順に読む範囲（[id, 0] から [id, ∞] まで） */
function chunkRange(id: string): IDBKeyRange {
  return IDBKeyRange.bound([id, 0], [id, Infinity])
}

/** 保存した記録を読み、再生できる形（Recording）にする */
export async function loadSession(session: RecordingSession): Promise<Recording> {
  const db = await openDb()
  const chunks = await done<StoredChunk[]>(db.transaction('chunks').objectStore('chunks').getAll(chunkRange(session.id)))
  return assembleRecording(session, chunks)
}

/** 保存した記録を消す */
export async function deleteSession(id: string): Promise<void> {
  const db = await openDb()
  const tx = db.transaction(['sessions', 'chunks'], 'readwrite')
  tx.objectStore('chunks').delete(chunkRange(id))
  tx.objectStore('sessions').delete(id)
  await committed(tx)
}
