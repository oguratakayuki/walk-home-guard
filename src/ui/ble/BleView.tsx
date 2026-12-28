/**
 * Bluetooth の電波の確かめ（#37、開発用）。SwitchBot の人感センサーの「検知」が、電波のどこに入るかを探す。
 *
 * 画面の上から：
 * 1. 開始・停止と、「SwitchBot だけ」の切り替え
 * 2. 届いた機器ごとのカード：名前・電波の強さ・届いた回数・最後に届いてからの秒数・データの 16進
 *    前の値から変わったバイトは、色を付ける（3秒で消える）
 * 3. 変わった時刻の履歴（新しい順に 30件）。センサーの前で手を振ったあと、ここに出るかを見る
 *
 * 受け取ったデータは、画面に出すだけで、保存も送信もしない。MAC アドレスは、末尾の 2つ以外を伏せる。
 */
import { useEffect, useRef, useState } from 'react'
import { type AdvertChange, type AdvertSnapshot, diffSnapshot, looksLikeSwitchBot, toHex } from '../../core/bleAdvert.ts'
import { bleAvailability, startBleScan, stopBleScan } from '../../sensors/bleScan.ts'

/** 機器ごとに覚えておくこと */
interface DeviceState {
  last: AdvertSnapshot
  count: number
  /** データごとに、最後に変わった時刻と位置（色を付けるため） */
  lastChange: Record<string, { t: number; changed: number[] }>
}

/** 変わったバイトに色を付けておく時間（ミリ秒） */
const HIGHLIGHT_MS = 3000
/** 履歴に残す件数 */
const HISTORY = 30
/** 画面を描き直す間隔（ミリ秒）。電波は 1秒に何回も届くので、届くたびには描き直さない */
const RENDER_MS = 500

type HistoryItem = AdvertChange & { deviceId: string; name: string | null }

/** 画面に出す中身（ある時点の写し） */
interface View {
  now: number
  devices: [string, DeviceState][]
  history: HistoryItem[]
}

/** MAC アドレス（AA:BB:CC:DD:EE:FF）の、末尾の 2つ以外を伏せる。同じ機器かは見分けられる */
function maskId(id: string): string {
  const parts = id.split(':')
  return parts.length === 6 ? `**:**:**:**:${parts[4]}:${parts[5]}` : id.slice(-5)
}

export function BleView() {
  const availability = bleAvailability()
  const [scanning, setScanning] = useState(false)
  const [onlySwitchBot, setOnlySwitchBot] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // useRef は、変えても描き直さない入れ物。電波が届くたびに書き換え、描き直しは RENDER_MS ごとにまとめる
  const devices = useRef(new Map<string, DeviceState>())
  const history = useRef<HistoryItem[]>([])
  // 画面に出す中身。RENDER_MS ごとに、ref の中身をここへ写す（描くときに ref を読まないため）
  const [view, setView] = useState<View>({ now: 0, devices: [], history: [] })

  useEffect(() => {
    if (!scanning) return
    const timer = setInterval(() => setView({ now: Date.now(), devices: [...devices.current], history: history.current }), RENDER_MS)
    // useEffect が返す関数は、止めるとき・画面を離れるときに呼ばれる（Ruby の ensure に近い）
    return () => clearInterval(timer)
  }, [scanning])

  // 画面を離れたら、スキャンも止める
  useEffect(() => () => void stopBleScan().catch(() => {}), [])

  const start = async () => {
    setError(null)
    devices.current.clear()
    history.current = []
    setView({ now: 0, devices: [], history: [] })
    try {
      await startBleScan((deviceId, snapshot) => {
        const prev = devices.current.get(deviceId)
        const changes = diffSnapshot(prev?.last ?? null, snapshot)
        const lastChange = { ...prev?.lastChange }
        for (const c of changes) lastChange[c.key] = { t: c.t, changed: c.changed }
        devices.current.set(deviceId, { last: snapshot, count: (prev?.count ?? 0) + 1, lastChange })
        if (changes.length > 0) {
          history.current = [...changes.map((c) => ({ ...c, deviceId, name: snapshot.name })), ...history.current].slice(0, HISTORY)
        }
      })
      setScanning(true)
    } catch (e) {
      // 権限を断った・Bluetooth が切れている、など
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const stop = async () => {
    await stopBleScan().catch(() => {})
    setScanning(false)
  }

  const { now } = view
  // [...map] は Ruby の map.to_a（[キー, 値] の並び）。写すときに作ってある
  const shown = view.devices
    .filter(([, d]) => !onlySwitchBot || looksLikeSwitchBot(d.last.name, d.last.fields))
    .toSorted(([, a], [, b]) => b.last.rssi - a.last.rssi)
  const shownHistory = view.history.filter((h) => !onlySwitchBot || shown.some(([id]) => id === h.deviceId))

  return (
    <section>
      <p className="lead">周りの Bluetooth の電波を受け取り、中身を並べます（開発用）。保存も送信もしません。</p>
      {availability !== 'ok' && <p className="note">{availability}</p>}
      <div className="controls">
        <button type="button" disabled={availability !== 'ok' || scanning} onClick={() => void start()}>
          受け取りを始める
        </button>
        <button type="button" disabled={!scanning} onClick={() => void stop()}>
          止める
        </button>
        <label>
          <input type="checkbox" checked={onlySwitchBot} onChange={(e) => setOnlySwitchBot(e.target.checked)} />
          SwitchBot だけ
        </label>
      </div>
      {error && <p className="note">始められませんでした：{error}（Bluetooth と位置情報がオンか、権限を許可したかを確かめてください）</p>}
      {scanning && shown.length === 0 && <p className="note">まだ届いていません。センサーの近くで待ってください。</p>}

      {shown.map(([id, d]) => (
        <div key={id} className="ble-device">
          <div className="ble-title">
            <strong>{d.last.name ?? '（名前なし）'}</strong> {maskId(id)}　電波 {d.last.rssi} dBm　{d.count}回
            {((now - d.last.t) / 1000).toFixed(1)}秒前
          </div>
          {d.last.fields.length === 0 && <div className="note">データなし</div>}
          {d.last.fields.map((f) => {
            const change = d.lastChange[f.key]
            const fresh = change && now - change.t < HIGHLIGHT_MS
            return (
              <div key={f.key} className="ble-field">
                <span className="ble-key">{f.key}</span>{' '}
                {/* 1バイトずつ span にし、変わったばかりのバイトに色を付ける */}
                {toHex(f)
                  .split(' ')
                  .map((byte, i) => (
                    <span key={i} className={fresh && change.changed.includes(i) ? 'ble-byte changed' : 'ble-byte'}>
                      {byte}
                    </span>
                  ))}
              </div>
            )
          })}
        </div>
      ))}

      <h2>変わった時刻（新しい順）</h2>
      <p className="note">「：」のあとの数字は、変わったバイトの位置です（先頭を 0 と数えます）。</p>
      {shownHistory.length === 0 ? (
        <p className="note">まだありません。センサーの前で手を振ってみてください。</p>
      ) : (
        <ul className="ble-history">
          {shownHistory.map((h, i) => (
            <li key={i}>
              {new Date(h.t).toLocaleTimeString('ja-JP')} {h.name ?? maskId(h.deviceId)} {h.key}：{h.changed.join('・')} → {h.hex}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
