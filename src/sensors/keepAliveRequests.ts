/**
 * 画面を消しても動かす仕組み（keepAlive.ts）を、いくつかの機能で分け合うための計算（#185）。
 *
 * フォアグラウンドサービスは、アプリに 1つだけ。記録モードとルートの登録が同時に使うと、
 * 後から止めた方が、もう一方の分まで止めてしまう。そこで、使っている機能の頼みをすべて覚え、
 * それらを合わせた 1つの頼み（マイクを使うか・位置を使うか・通知の文）にする。最後の 1つがやめたら止める。
 *
 * ブラウザの API に触れないので、Node のテストで確かめられる（tests/unit/keepAliveRequests.test.ts）。
 */

/** 1つの機能の頼み */
export interface KeepAliveRequest {
  /** 位置の種類を使う */
  location: boolean
  /** マイクの種類を使う */
  microphone: boolean
  /** 通知の題と本文 */
  title: string
  body: string
}

/**
 * 頼みを合わせる。どれかが使うなら、その種類を使う（Ruby の requests.any?(&:location)）。
 * 通知の文は、1つならそのまま、2つ以上なら「・」でつなぐ。頼みがなければ null（止める）
 */
export function combineRequests(requests: readonly KeepAliveRequest[]): KeepAliveRequest | null {
  if (requests.length === 0) return null
  if (requests.length === 1) return requests[0]
  return {
    location: requests.some((r) => r.location),
    microphone: requests.some((r) => r.microphone),
    title: requests.map((r) => r.title).join('・'),
    body: requests.map((r) => r.body).join('／'),
  }
}

/** 2つの頼みが、同じサービスの形か（同じなら、出し直さなくてよい） */
export function sameRequest(a: KeepAliveRequest | null, b: KeepAliveRequest | null): boolean {
  if (a === null || b === null) return a === b
  return a.location === b.location && a.microphone === b.microphone && a.title === b.title && a.body === b.body
}
