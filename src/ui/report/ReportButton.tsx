/**
 * 「ここが危ないと思った」ボタン（#200）。見守り画面に置く。
 *
 * 1. 押すと、種類のボタン（暗い・人通りがない・つけられた・声をかけられた・その他）が出る
 * 2. 種類を押すと、今の位置を1回だけ受け取り、約100m の区画と時間帯に丸めて、reportApi に渡す
 * 3. 「登録しました」と出す。今はモックなので、端末の外には送っていないことも出す
 *
 * 正確な位置は、この部品の中で丸めてから渡す（toPostRequest）。覚えておかない。
 */
import { useState } from 'react'
import { HAZARD_KIND_LABELS, HAZARD_KINDS, type HazardKind, toPostRequest } from '../../core/hazardReport.ts'
import { TIME_BANDS } from '../../core/placeInfo.ts'
import { currentPosition } from '../../sensors/RouteRecorder.ts'
import { reportApi, reportApiIsMock } from './reportApi.ts'

// 画面の状態。'choosing' は種類を選んでいる間。done と failed は、結果の文を持つ
type Step = { kind: 'idle' } | { kind: 'choosing' } | { kind: 'sending' } | { kind: 'done'; text: string } | { kind: 'failed'; text: string }

export function ReportButton() {
  const [step, setStep] = useState<Step>({ kind: 'idle' })

  async function send(kind: HazardKind) {
    setStep({ kind: 'sending' })
    try {
      const at = await currentPosition()
      const now = Date.now()
      // getTimezoneOffset は「UTC − 端末の時刻」（日本なら -540）なので、符号を返す
      const request = toPostRequest(kind, at, now, -new Date(now).getTimezoneOffset())
      await reportApi.post(request)
      const band = TIME_BANDS.find((b) => b.id === request.band)?.label ?? request.band
      const where = reportApiIsMock ? '見本の API なので、端末の外には送っていません' : '送りました'
      setStep({ kind: 'done', text: `「${HAZARD_KIND_LABELS[kind]}」を登録しました（約100m の区画・${band}）。${where}` })
    } catch (e) {
      setStep({ kind: 'failed', text: e instanceof Error ? e.message : String(e) })
    }
  }

  if (step.kind === 'choosing' || step.kind === 'sending') {
    return (
      <div className="report">
        <p className="note">何がありましたか？（位置は約100m の区画に、時刻は時間帯に丸めます）</p>
        <div className="report-kinds">
          {HAZARD_KINDS.map((kind) => (
            <button key={kind} type="button" disabled={step.kind === 'sending'} onClick={() => send(kind)}>
              {HAZARD_KIND_LABELS[kind]}
            </button>
          ))}
        </div>
        <button type="button" disabled={step.kind === 'sending'} onClick={() => setStep({ kind: 'idle' })}>
          やめる
        </button>
      </div>
    )
  }

  return (
    <div className="report">
      <button type="button" className="report-open" onClick={() => setStep({ kind: 'choosing' })}>
        ここが危ないと思った
      </button>
      {step.kind === 'done' && (
        <p className="note" aria-live="polite">
          {step.text}
        </p>
      )}
      {step.kind === 'failed' && <p className="guard-notice">⚠ 登録できませんでした：{step.text}</p>}
    </div>
  )
}
