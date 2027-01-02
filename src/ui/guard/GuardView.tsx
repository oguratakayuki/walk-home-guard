/**
 * 見守り画面（#15）。夜道で、片手で使う。
 *
 * 画面の上から：
 * 1. 今の状態（いちばん大きい字）：準備中 ／ 周りの状態を覚えています（残り約 n秒） ／ Lv.0〜2
 * 2. 気づいてほしいこと：センサーが止まった・警戒を休んでいる・解除のあと
 * 3. 大きな「誤検知なので解除」ボタン（見守り中は、どのレベルでも出す。docs/01-features.md）
 * 4. 見守りの開始・停止
 * 5. 画面を消してよいか（アプリ版は消してよい。ブラウザは消すと止まる）
 * 6. 「ここが危ないと思った」（#200。見守りの前でも中でも押せる）
 *
 * 文は guardStatus.ts で決める（単体テストで確かめる）。ここは並べるだけ。
 */
import { useEffect } from 'react'
import { ReportButton } from '../report/ReportButton.tsx'
import { guardStatus } from './guardStatus.ts'
import { useGuard } from './useGuard.ts'

/** 画面を消してよいかを、画面の文にする */
function screenText(keepAlive: string, wakeLock: 'unused' | 'on' | 'failed'): string {
  if (keepAlive === 'on') return '画面を消しても見守りは続きます（通知欄に「見守り中」）'
  if (keepAlive === 'pending') return '画面を消しても続けられるかを確かめています'
  if (keepAlive !== 'unsupported') return `⚠ 画面を消すと止まります。つけたままにしてください（${keepAlive}）`
  // ブラウザ（PWA）
  if (wakeLock === 'on') return 'ブラウザでは画面を消すと止まるので、画面をつけたままにしています'
  if (wakeLock === 'failed') return '⚠ 画面をつけたままにできませんでした。画面を消すと見守りが止まります'
  return 'ブラウザでは、画面を消すと見守りが止まります'
}

export function GuardView({ onRunningChange }: { onRunningChange: (running: boolean) => void }) {
  const { state, tick, health, device, wakeLock, error, start, stop, dismiss } = useGuard()
  const running = state === 'running'
  const status = guardStatus(tick, health)

  // 見守り中は、上のタブを切り替えられないようにする（画面を離れると見守りが止まるため）
  useEffect(() => onRunningChange(running), [running, onRunningChange])

  if (!running) {
    return (
      <section className="guard">
        <p className="lead">帰り道の見守り</p>
        <p className="note">
          マイクと加速度センサーの値は、この端末の中だけで処理します。外部には送信しません。音そのものは保存しません。
        </p>
        <p className="note">始めると、最初の約 1分、歩いている間に「いつもの帰り道の様子」を覚えます。</p>
        {error && <p className="guard-notice">⚠ 始められませんでした：{error}</p>}
        <button type="button" className="guard-start" onClick={start}>
          見守りを始める
        </button>
        <ReportButton />
      </section>
    )
  }

  // レベルが出ていれば（キャリブレーションのあと）、解除を押せる
  const canDismiss = tick !== null && tick.alert.level !== null
  return (
    <section className="guard">
      {/* aria-live：画面の読み上げで、変わったときに読み上げる */}
      <div className={`guard-status ${status.tone}`} aria-live="polite">
        <p className="guard-title">{status.title}</p>
        <p className="guard-detail">{status.detail}</p>
      </div>
      {status.notices.map((notice) => (
        <p key={notice} className="guard-notice">
          {notice}
        </p>
      ))}
      <button type="button" className="guard-dismiss" onClick={dismiss} disabled={!canDismiss}>
        誤検知なので解除
      </button>
      <button type="button" className="guard-stop" onClick={stop}>
        見守りを止める
      </button>
      {device && <p className="note">{screenText(device.keepAlive, wakeLock)}</p>}
      <ReportButton />
    </section>
  )
}
