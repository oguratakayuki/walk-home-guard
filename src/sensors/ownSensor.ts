/**
 * 「自分のセンサー」として登録した機器の番号を、端末の中に覚える（#37）。
 *
 * 近くの家の SwitchBot の機器も、同じ形の電波を流している。自分のセンサーの電波だけを使うため、
 * 最初に1回だけ選んで登録する。番号は Android の Bluetooth の機器の番号（MAC アドレス）。
 * 端末の localStorage にだけ置き、外には送らない（CLAUDE.md の「送らない」の決まり）。
 */

const KEY = 'walk-home-guard.ownSensor'

/** 登録した機器の番号。なければ null */
export function loadOwnSensor(): string | null {
  // localStorage は、ブラウザ（WebView）の中に文字列を覚える入れ物。Rails の cookies に近いが、サーバには送られない
  return typeof localStorage === 'undefined' ? null : localStorage.getItem(KEY)
}

/** 登録する。null なら登録を外す */
export function saveOwnSensor(deviceId: string | null): void {
  if (typeof localStorage === 'undefined') return
  if (deviceId === null) localStorage.removeItem(KEY)
  else localStorage.setItem(KEY, deviceId)
}
