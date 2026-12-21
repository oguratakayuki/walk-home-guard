/**
 * 判定ログの操作（#80）。解析ビューで「この端末のマイクとセンサー」を計測している間・止めたあとに出す。
 *
 * - 「今していること」のボタン：押すと、ログに1行入る。判定（乗り物らしい など）と、実際の状態を見比べるため
 * - 「ログをコピー」：文字を選ばずに、ボタン1つでクリップボードに入れる（長押しでの選択は、長い文字だと固まる）
 * - 今の行の数と大きさを出す。直近 3時間より古い行は、ログの側で捨てている
 */
import { useState } from 'react'
import type { ActivityLog } from '../../core/activityLog.ts'

const MARKS = ['歩いている', '立っている', '座っている', '乗り物'] as const

/** クリップボードに入れる。使えないとき（古いブラウザ・許可がない）は、隠した入力欄を使う昔の方法で試す */
async function copyText(text: string): Promise<void> {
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

export function LogPanel({ log, nowT }: { log: ActivityLog; nowT: number }) {
  const [message, setMessage] = useState('')
  // 画面は 0.5秒ごとの判定で描き直されるので、大きさはその都度求める（数十KB なので軽い）
  const text = log.toText()
  const kb = (new TextEncoder().encode(text).length / 1024).toFixed(1)

  const mark = (label: string) => {
    log.mark(nowT, label)
    setMessage(`「${label}」を記録しました`)
  }

  const copy = async () => {
    try {
      await copyText(log.toText())
      setMessage(`コピーしました（${log.lineCount} 行）`)
    } catch (e) {
      setMessage(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <section className="detail">
      <h3>判定ログ</h3>
      <p className="note">今していることを押すと、ログに残ります。判定と見比べるのに使います。</p>
      <div className="controls">
        {MARKS.map((label) => (
          <button key={label} type="button" onClick={() => mark(label)}>
            {label}
          </button>
        ))}
      </div>
      <div className="controls">
        <button type="button" onClick={copy}>
          ログをコピー
        </button>
        <span className="note">
          {log.lineCount} 行・{kb} KB（直近 3時間まで）
        </span>
      </div>
      {message && <p className="note">{message}</p>}
    </section>
  )
}
