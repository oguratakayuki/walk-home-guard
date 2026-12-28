/**
 * 文字をクリップボードに入れる（解析ビューの判定ログ #80・BLE の履歴 #37 で使う）。
 *
 * 長い文字を長押しで選ぶと、途中で切れたり固まったりするので、ボタン1つで入れる。
 */

/** クリップボードに入れる。使えないとき（古いブラウザ・許可がない）は、隠した入力欄を使う昔の方法で試す */
export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text)
    return
  } catch {
    // 下の方法で試す
  }
  const area = document.createElement('textarea')
  area.value = text
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  const ok = document.execCommand('copy')
  area.remove()
  if (!ok) throw new Error('クリップボードに入れられませんでした')
}
