/**
 * Bluetooth の電波の確かめ（#37、開発用）。SwitchBot の人感センサーの「検知」が、電波のどこに入るかを探す。
 *
 * 画面の上から：
 * 1. 開始・停止と、「SwitchBot だけ」「登録したセンサーだけ」の切り替え
 * 2. 届いた機器ごとのカード：名前・種類の文字・電波の強さ・届いた回数・最後に届いてからの秒数・データの 16進
 *    前の値から変わったバイトは、色を付ける（3秒で消える）
 *    「自分のセンサーにする」で、その機器を登録する。近くの家の SwitchBot の機器も、同じ形の電波を流しているため
 *    人感センサーPro（WoPresence）なら、読み解いた状態（検知中か・この状態になって何秒か）も出す
 * 3. 変わった時刻の履歴（新しい順に 30件）。センサーの前で手を振ったあと、ここに出るかを見る
 *
 * 受け取ったデータは、画面に出すだけで、保存も送信もしない。登録した機器の番号だけを、端末の中に覚える（ownSensor.ts）。
 * MAC アドレスは、末尾の 2つ以外を伏せる。
 */
import { useEffect, useRef, useState } from 'react'
import { type AdvertChange, type AdvertSnapshot, changeLine, diffSnapshot, firstSeen, keepName, looksLikeSwitchBot, readPresence, switchBotTypeChar, toHex } from '../../core/bleAdvert.ts'
import { bleAvailability, startBleScan, stopBleScan } from '../../sensors/bleScan.ts'
import { loadOwnSensor, saveOwnSensor } from '../../sensors/ownSensor.ts'
import { copyText } from '../common/copyText.ts'

/** 機器ごとに覚えておくこと */
interface DeviceState {
  last: AdvertSnapshot
  /** 覚えている名前（名前のない電波が届いても消さない） */
  name: string | null
  count: number
  /** データごとに、最後に変わった時刻と位置（色を付けるため） */
  lastChange: Record<string, { t: number; changed: number[] }>
}

/** 変わったバイトに色を付けておく時間（ミリ秒） */
const HIGHLIGHT_MS = 3000
/** 履歴に残す件数（コピーで渡す分）。1件は 100字ほどなので、500件で 50KB ほど */
const HISTORY = 500
/** 画面に出す履歴の件数。全部は「履歴をコピー」で渡す */
const HISTORY_SHOWN = 30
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

/** 人感センサーPro の状態の1行。ほかの機種なら何も出さない */
function PresenceLine({ name, snapshot }: { name: string | null; snapshot: AdvertSnapshot }) {
  const p = readPresence(name, snapshot.fields)
  if (p === null) return null
  return (
    <div className={p.detected ? 'ble-presence on' : 'ble-presence'}>
      {p.detected ? '人を検知中' : '人はいない'}　この状態になって {p.secondsSinceChange}秒　変わった回数 {p.changeCount}　11バイト目 0x
      {p.unknown11.toString(16).padStart(2, '0')}
    </div>
  )
}

export function BleView() {
  const availability = bleAvailability()
  const [scanning, setScanning] = useState(false)
  const [onlySwitchBot, setOnlySwitchBot] = useState(true)
  // useState に関数を渡すと、最初の1回だけ呼ばれる（描き直すたびに localStorage を読まないため）
  const [ownSensor, setOwnSensor] = useState<string | null>(() => loadOwnSensor())
  const [onlyOwn, setOnlyOwn] = useState(() => loadOwnSensor() !== null)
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
        // 初めて届いた機器は、その値を「（初め）」として履歴に入れる（前回の受け取りと比べるため）
        const changes = prev === undefined ? firstSeen(snapshot) : diffSnapshot(prev.last, snapshot)
        const lastChange = { ...prev?.lastChange }
        for (const c of changes) if (c.changed.length > 0) lastChange[c.key] = { t: c.t, changed: c.changed }
        const name = keepName(prev?.name ?? null, snapshot.name)
        devices.current.set(deviceId, { last: snapshot, name, count: (prev?.count ?? 0) + 1, lastChange })
        if (changes.length > 0) {
          history.current = [...changes.map((c) => ({ ...c, deviceId, name })), ...history.current].slice(0, HISTORY)
        }
      })
      setScanning(true)
    } catch (e) {
      // 権限を断った・Bluetooth が切れている、など
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  const [copied, setCopied] = useState('')
  /** 出している機器の履歴を、古い順にクリップボードに入れる（貼って、Claude に読んでもらうため） */
  const copyHistory = async (lines: string[]) => {
    try {
      await copyText(lines.toReversed().join('\n'))
      setCopied(`${lines.length}行をコピーしました`)
    } catch (e) {
      setCopied(e instanceof Error ? e.message : String(e))
    }
  }

  /** 自分のセンサーを登録する・外す。登録したら「登録したセンサーだけ」をオンにする */
  const register = (deviceId: string | null) => {
    saveOwnSensor(deviceId)
    setOwnSensor(deviceId)
    setOnlyOwn(deviceId !== null)
  }

  const stop = async () => {
    await stopBleScan().catch(() => {})
    setScanning(false)
  }

  const { now } = view
  // [...map] は Ruby の map.to_a（[キー, 値] の並び）。写すときに作ってある
  const shown = view.devices
    .filter(([id]) => !(onlyOwn && ownSensor !== null) || id === ownSensor)
    .filter(([, d]) => !onlySwitchBot || looksLikeSwitchBot(d.name, d.last.fields))
    .toSorted(([, a], [, b]) => b.last.rssi - a.last.rssi)
  // 履歴も、カードに出ている機器の分だけ
  const shownHistory = view.history.filter((h) => shown.some(([id]) => id === h.deviceId))
  const historyLines = shownHistory.map((h) => changeLine(h, h.name ?? maskId(h.deviceId)))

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
        <label>
          <input type="checkbox" checked={onlyOwn} disabled={ownSensor === null} onChange={(e) => setOnlyOwn(e.target.checked)} />
          登録したセンサーだけ
        </label>
        {ownSensor !== null && (
          <button type="button" onClick={() => register(null)}>
            登録を外す（{maskId(ownSensor)}）
          </button>
        )}
      </div>
      {error && <p className="note">始められませんでした：{error}（Bluetooth と位置情報がオンか、権限を許可したかを確かめてください）</p>}
      {scanning && shown.length === 0 && <p className="note">まだ届いていません。センサーの近くで待ってください。</p>}
      {ownSensor === null && (
        <p className="note">
          自分のセンサーの見分け方：スマホをセンサーにくっつけると、いちばん上（電波が -30〜-50 dBm）に出ます。公式アプリの「デバイス情報」の
          BLE の MAC アドレスの末尾と合えば確定です。「自分のセンサーにする」を押すと、次からはそれだけを出します。
        </p>
      )}

      {shown.map(([id, d]) => (
        <div key={id} className={id === ownSensor ? 'ble-device own' : 'ble-device'}>
          <div className="ble-title">
            {id === ownSensor && '★ 自分のセンサー　'}
            <strong>{d.name ?? '（名前なし）'}</strong> {maskId(id)}　種類 {switchBotTypeChar(d.last.fields) ?? '—'}　電波 {d.last.rssi} dBm{/* JSX は改行の前後の空白を落とすので、区切りは文字列で書く */}
            {'　'}
            {d.count}回　{((now - d.last.t) / 1000).toFixed(1)}秒前
            {id !== ownSensor && (
              <button type="button" onClick={() => register(id)}>
                自分のセンサーにする
              </button>
            )}
          </div>
          {/* 人感センサーPro なら、読み解いた状態を出す（実機から読んだ仮説。bleAdvert.ts の readPresence） */}
          <PresenceLine name={d.name} snapshot={d.last} />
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
      <p className="note">
        「：」のあとの数字は、変わったバイトの位置です（先頭を 0 と数えます）。「（初め）」は、受け取りを始めたときの値です。画面には新しい
        {HISTORY_SHOWN}件を出し、コピーでは {HISTORY}件まで渡します。
      </p>
      <div className="controls">
        <button type="button" disabled={historyLines.length === 0} onClick={() => void copyHistory(historyLines)}>
          履歴をコピー（{historyLines.length}行）
        </button>
        {copied && <span className="note">{copied}</span>}
      </div>
      {shownHistory.length === 0 ? (
        <p className="note">まだありません。センサーの前で手を振ってみてください。</p>
      ) : (
        <ul className="ble-history">
          {historyLines.slice(0, HISTORY_SHOWN).map((line, i) => (
            <li key={i}>{line}</li>
          ))}
        </ul>
      )}
    </section>
  )
}
