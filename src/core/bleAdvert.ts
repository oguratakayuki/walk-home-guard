/**
 * Bluetooth の電波（アドバタイズ[^adv]）の中身を、人が読める形にする純粋な関数（#37、開発用）。
 *
 * SwitchBot の機器は、状態をアドバタイズに入れて流す。人感センサーの「検知」がどのバイトに入るかは、
 * 公式の文書では確かめられていない。そこで、届いたバイトを前の値と比べ、変わった場所を見せる。
 * センサーの前で手を振って、変わる場所を探すための道具。
 *
 * ブラウザ・Capacitor の API には触れない（受け取りは src/sensors/bleScan.ts）。
 *
 * [^adv]: アドバタイズ：Bluetooth の機器が、つながる前に周りへ流し続ける短いデータ。名前・メーカーの番号・状態などが入る。
 */

/** SwitchBot（Woan Technology）のメーカーの番号（Bluetooth SIG が割り当てた会社の番号） */
export const SWITCHBOT_COMPANY_ID = 0x0969
/** SwitchBot のサービスの番号（16 ビットの UUID） */
export const SWITCHBOT_SERVICE_UUID16 = 'fd3d'

/** アドバタイズの中の、1つのデータ（メーカーのデータ・サービスのデータ） */
export interface AdvertField {
  /** 表示と比べるときの名前（例：'メーカー 0x0969'・'サービス fd3d'） */
  key: string
  bytes: number[]
  /** 端末を見分ける番号（MAC アドレス）が入っているバイトの位置。表示では伏せる */
  hiddenIndices: number[]
}

/** 1回分の受け取り */
export interface AdvertSnapshot {
  /** 受け取った時刻（ミリ秒） */
  t: number
  name: string | null
  rssi: number
  fields: AdvertField[]
}

/** 前の値から変わった、1つのデータ */
export interface AdvertChange {
  t: number
  key: string
  /** 変わったバイトの位置（0 から）。長さが変わったら、長い方の範囲すべて */
  changed: number[]
  hex: string
}

/**
 * プラグインが渡すメーカーの番号の文字列を、数にする。
 * 10進（'2409'）で来ることも、16進（'0x0969'）で来ることもあるので、両方を読む
 */
export function parseCompanyId(key: string): number | null {
  const n = key.toLowerCase().startsWith('0x') ? Number.parseInt(key.slice(2), 16) : Number.parseInt(key, 10)
  return Number.isNaN(n) ? null : n
}

/** サービスの UUID（'0000fd3d-0000-1000-8000-00805f9b34fb' など）から、16 ビットの部分を取り出す */
export function shortUuid(uuid: string): string {
  const u = uuid.toLowerCase()
  // Bluetooth の基本の UUID なら、先頭の 8桁の下 4桁が 16 ビットの番号。Ruby の str[4, 4]
  return /^0000[0-9a-f]{4}-0000-1000-8000-00805f9b34fb$/.test(u) ? u.slice(4, 8) : u
}

/**
 * プラグインの結果（メーカーのデータ・サービスのデータ）を、AdvertField の並びにする。
 * SwitchBot のメーカーのデータは、先頭の 6バイトが MAC アドレス（SwitchBotAPI-BLE の文書）なので伏せる
 */
export function toFields(manufacturer: Record<string, number[]>, service: Record<string, number[]>): AdvertField[] {
  // Object.entries は、Ruby の hash.to_a（[キー, 値] の並び）
  const m = Object.entries(manufacturer).map(([key, bytes]): AdvertField => {
    const id = parseCompanyId(key)
    const isSwitchBot = id === SWITCHBOT_COMPANY_ID
    return {
      key: `メーカー ${id === null ? key : `0x${id.toString(16).padStart(4, '0')}`}`,
      bytes,
      hiddenIndices: isSwitchBot ? [0, 1, 2, 3, 4, 5].filter((i) => i < bytes.length) : [],
    }
  })
  const s = Object.entries(service).map(([uuid, bytes]): AdvertField => ({ key: `サービス ${shortUuid(uuid)}`, bytes, hiddenIndices: [] }))
  return [...m, ...s]
}

/** SwitchBot の機器らしいか。名前が「Wo」で始まる（WoHand・WoPresence など）か、メーカー・サービスの番号が合う */
export function looksLikeSwitchBot(name: string | null, fields: readonly AdvertField[]): boolean {
  if (name?.startsWith('Wo')) return true
  return fields.some((f) => f.key === `メーカー 0x${SWITCHBOT_COMPANY_ID.toString(16).padStart(4, '0')}` || f.key === `サービス ${SWITCHBOT_SERVICE_UUID16}`)
}

/** バイトを 16進の文字列にする（例：[0x0a, 0xff] → '0a ff'）。伏せる位置は '**' */
export function toHex(field: AdvertField): string {
  return field.bytes.map((b, i) => (field.hiddenIndices.includes(i) ? '**' : b.toString(16).padStart(2, '0'))).join(' ')
}

/** 2つのバイトの並びで、違う位置。長さが違えば、長い方の範囲で比べる（ないバイトは違うとみなす） */
export function changedIndices(prev: readonly number[], next: readonly number[]): number[] {
  const length = Math.max(prev.length, next.length)
  // Array.from({ length }, (_, i) => i) は Ruby の (0...length).to_a
  return Array.from({ length }, (_, i) => i).filter((i) => prev[i] !== next[i])
}

/**
 * SwitchBot の機器の種類を表す文字。サービスのデータ（fd3d）の先頭のバイトの下 7ビットが、種類の文字になっている
 * （SwitchBotAPI-BLE の文書。例：'T' は温湿度計、'c' はカーテン）。人感センサーPro の文字は、文書では確かめられていない。
 * 名前を流さない機器も多いので、名前の代わりに見分ける手がかりにする。読めなければ null
 */
export function switchBotTypeChar(fields: readonly AdvertField[]): string | null {
  const service = fields.find((f) => f.key === `サービス ${SWITCHBOT_SERVICE_UUID16}`)
  const first = service?.bytes[0]
  if (first === undefined) return null
  // & 0x7f は、先頭のビット（暗号化の印など）を落とす。Ruby の first & 0x7f
  const code = first & 0x7f
  // 表示できる文字（空白〜チルダ）だけを返す
  return code >= 0x20 && code <= 0x7e ? String.fromCharCode(code) : null
}

/**
 * 名前を覚えておく。同じ機器でも、名前を入れた電波と入れない電波が交互に届くことがあるので、
 * 新しい電波に名前がなければ、前の名前を使う。Ruby の next || prev
 */
export function keepName(prev: string | null, next: string | null): string | null {
  return next ?? prev
}

/**
 * 前の受け取りと比べ、変わったデータを返す。前がなければ（初めて届いた）、変化として数えない。
 * 伏せる位置（MAC アドレス）は変わらないはずなので、比べる対象から外さない（変われば、別の機器が混ざった印）
 */
export function diffSnapshot(prev: AdvertSnapshot | null, next: AdvertSnapshot): AdvertChange[] {
  if (prev === null) return []
  return next.fields.flatMap((field) => {
    const before = prev.fields.find((f) => f.key === field.key)
    const changed = changedIndices(before?.bytes ?? [], field.bytes)
    return changed.length === 0 ? [] : [{ t: next.t, key: field.key, changed, hex: toHex(field) }]
  })
}

/** 時刻を「時:分:秒」にする（端末の時刻で。例：15:19:17） */
function clockTime(t: number): string {
  const d = new Date(t)
  // padStart(2, '0') は、Ruby の format('%02d', n)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
}

/**
 * 履歴の1行（画面とコピーで同じ形）。changed が空なら、受け取り始めの値（前回と比べるため）。
 * 例：'15:19:17 WoPresence メーカー 0x0969：9 → ** ** ** ** ** ** 39 cc 00 42 00 84'
 */
export function changeLine(change: AdvertChange, label: string): string {
  const where = change.changed.length === 0 ? '（初め）' : change.changed.join('・')
  return `${clockTime(change.t)} ${label} ${change.key}：${where} → ${change.hex}`
}

/** 受け取り始めの値を、変化の形にする（changed は空）。履歴の最初に入れて、前回の値と比べられるようにする */
export function firstSeen(snapshot: AdvertSnapshot): AdvertChange[] {
  return snapshot.fields.map((field) => ({ t: snapshot.t, key: field.key, changed: [], hex: toHex(field) }))
}

/**
 * 人感センサーPro（WoPresence）の状態。SwitchBot の文書にない機種なので、実機の受け取りから読んだ仮説（2026-12-28）。
 * メーカーのデータ（先頭 6バイトは MAC アドレス）のうち：
 * - 6バイト目：データが変わった回数（1 ずつ増える。検知に限らない）
 * - 7バイト目の 0x40 の位：人を検知している間は 1（cc）、いないと 0（8c）
 * - 8・9バイト目：検知の状態が最後に変わってから の秒数（16ビット。上の位が先）
 * - 11バイト目：まだ分からない（84 → 82 などに変わる）
 * 不在判定を 15秒にしても、立ち止まってから「未検知」になるまで約 30秒かかった。
 */
export interface PresenceState {
  detected: boolean
  secondsSinceChange: number
  changeCount: number
  unknown11: number
}

/** WoPresence のメーカーのデータを読む。形が合わなければ null */
export function readPresence(name: string | null, fields: readonly AdvertField[]): PresenceState | null {
  if (!name?.startsWith('WoPresence')) return null
  const field = fields.find((f) => f.key === `メーカー 0x${SWITCHBOT_COMPANY_ID.toString(16).padStart(4, '0')}`)
  const b = field?.bytes
  if (b === undefined || b.length < 12) return null
  return {
    // & 0x40 は、7バイト目の 0x40 の位だけを取り出す。Ruby の b[7] & 0x40
    detected: (b[7] & 0x40) !== 0,
    // 上の位 × 256 ＋ 下の位。Ruby の (b[8] << 8) | b[9]
    secondsSinceChange: (b[8] << 8) | b[9],
    changeCount: b[6],
    unknown11: b[11],
  }
}
