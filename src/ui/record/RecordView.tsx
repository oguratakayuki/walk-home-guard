/**
 * 記録モードの画面（#21）。実機で、動き・速さ・音の特徴量と、その場のラベルを記録する（開発者向け）。
 *
 * 画面の上から：
 * 1. 記録中の表示（常に上に出す）：経過時間・何を記録しているか・今の区間・最後に保存した時点
 * 2. 開始・停止。始める前だけ「生の音も残す」を選べる（既定はオフ。上限 5分）
 * 3. 区間のボタン（徒歩・待つ・バス…）と印のボタン（信号で停止…）。ポケットの中で押さないよう、ロックできる
 * 4. センサーの状態（解析ビューと同じ DevicePanel）
 * 5. 保存した記録の一覧：解析ビューで開く・書き出す・消す
 */
import { useCallback, useEffect, useState } from 'react'
import { namedRecordingFiles, saveRecording } from '../../sensors/recordingFiles.ts'
import { exportRecordingFiles } from '../../sensors/recordingExport.ts'
import { EVENT_MARKS, TRANSPORT_SEGMENTS } from '../../sensors/recordingLabels.ts'
import { deleteSession, listSessions, loadSession, type RecordingSession } from '../../sensors/recordingStore.ts'
import type { Recording } from '../../sensors/SensorSource.ts'
import { DevicePanel } from '../analysis/DevicePanel.tsx'
import { EVENT_MARK_LABELS, labelTitle, TRANSPORT_SEGMENT_LABELS } from '../analysis/labels.ts'
import { useRecording } from './useRecording.ts'

/** 秒を「分:秒」にする（例：754 → 12:34） */
function clock(sec: number): string {
  const s = Math.floor(sec)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 記録の名前（始めた日時） */
function sessionTitle(session: RecordingSession): string {
  return new Date(session.startedAtMs).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

interface Props {
  /** 記録中かどうかが変わったとき（記録中は、上のタブを切り替えられないようにする） */
  onRecordingChange: (recording: boolean) => void
  /** 保存した記録を、解析ビューで開く */
  onOpen: (name: string, recording: Recording) => void
}

export function RecordView({ onRecordingChange, onOpen }: Props) {
  const [sessions, setSessions] = useState<RecordingSession[]>([])
  const [keepRawAudio, setKeepRawAudio] = useState(false)
  const [locked, setLocked] = useState(false)
  const [message, setMessage] = useState('')
  /** 「消す」を一度押した記録の id（もう一度押すと消す） */
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)

  const refresh = useCallback(() => {
    listSessions()
      .then(setSessions)
      .catch((e: unknown) => setMessage(`一覧を読めませんでした：${e instanceof Error ? e.message : String(e)}`))
  }, [])
  const { status, device, health, recorder, error, savedSec, start, stop, switchTo, mark } = useRecording(refresh)
  const active = status === 'recording' || status === 'stopping' || (status === 'failed' && recorder !== null)

  // 最初に一覧を読む（[] は「最初の1回だけ」）
  useEffect(refresh, [refresh])
  useEffect(() => onRecordingChange(active), [active, onRecordingChange])

  const withMessage = (work: () => Promise<void>, doneText: string) => {
    setMessage('…')
    work()
      .then(() => setMessage(doneText))
      .catch((e: unknown) => setMessage(`できませんでした：${e instanceof Error ? e.message : String(e)}`))
  }

  const open = (session: RecordingSession) =>
    withMessage(async () => onOpen(`記録 ${sessionTitle(session)}`, await loadSession(session)), '')

  const exportFiles = (session: RecordingSession) =>
    withMessage(async () => {
      const files = namedRecordingFiles(saveRecording(await loadSession(session)), new Date(session.startedAtMs))
      await exportRecordingFiles(files, `記録 ${sessionTitle(session)}`)
    }, '書き出しました（共有シートで送り先を選んだ場合）')

  const remove = (session: RecordingSession) => {
    if (confirmDelete !== session.id) {
      setConfirmDelete(session.id)
      return
    }
    setConfirmDelete(null)
    withMessage(async () => {
      await deleteSession(session.id)
      refresh()
    }, '消しました')
  }

  const counts = recorder?.counts
  const current = recorder?.labels.current ?? null

  return (
    <div className="record">
      {active && recorder && counts && (
        <section className="rec-banner" aria-live="polite">
          <strong>● 記録中 {clock(recorder.elapsedSec)}</strong>
          <span>
            記録しているもの：動き（{counts.motion}）・速さと精度（{counts.speed}）・音の特徴量（{counts.audioFeatures}）／生の音：
            {keepRawAudio ? `オン（${Math.round(counts.rawAudioSec)}秒${counts.rawAudioFull ? '・上限に達しました' : ''}）` : 'オフ'}
          </span>
          <span>
            今の区間：{current === null ? 'まだ選んでいない' : TRANSPORT_SEGMENT_LABELS[current]}／端末に保存：
            {savedSec === null ? 'まだ' : `${clock(savedSec)} まで`}
          </span>
        </section>
      )}

      <p className="note">
        開発者向け：実機で、判定の調整に使うデータを記録します。緯度経度は記録しません。記録は端末の中に保存し、「書き出す」を押したときだけ外に出します。
      </p>

      <section className="controls">
        {active ? (
          <button type="button" onClick={() => void stop()} disabled={locked || status === 'stopping'}>
            停止して保存
          </button>
        ) : (
          <>
            <button type="button" onClick={() => start({ keepRawAudio })}>
              記録を始める
            </button>
            <label className="inline">
              <input type="checkbox" checked={keepRawAudio} onChange={(e) => setKeepRawAudio(e.target.checked)} />
              生の音も残す（自分の声で試すときだけ。上限 5分）
            </label>
          </>
        )}
        {active && (
          <button type="button" aria-pressed={locked} onClick={() => setLocked((v) => !v)}>
            {locked ? '🔒 ロック中（押して外す）' : 'ボタンをロック'}
          </button>
        )}
      </section>
      {error && <p className="note">⚠️ {error}</p>}

      {active && (
        <>
          <h3>区間（今の移動の手段）</h3>
          <div className="controls">
            {TRANSPORT_SEGMENTS.map((segment) => (
              <button key={segment} type="button" aria-pressed={current === segment} disabled={locked} onClick={() => switchTo(segment)}>
                {TRANSPORT_SEGMENT_LABELS[segment]}
              </button>
            ))}
          </div>
          <h3>印（その場で起きたこと）</h3>
          <div className="controls">
            {EVENT_MARKS.map((m) => (
              <button
                key={m}
                type="button"
                disabled={locked}
                onClick={() => {
                  mark(m)
                  setMessage(`「${EVENT_MARK_LABELS[m]}」を ${clock(recorder?.elapsedSec ?? 0)} に付けました`)
                }}
              >
                {EVENT_MARK_LABELS[m]}
              </button>
            ))}
          </div>
        </>
      )}
      {message && <p className="note">{message}</p>}

      {device && <DevicePanel device={device} health={health} />}

      <section>
        <h3>保存した記録</h3>
        {sessions.length === 0 && <p className="note">まだありません。</p>}
        <ul className="sessions">
          {sessions.map((session) => (
            <li key={session.id} className="detail">
              <div>
                {sessionTitle(session)}・{clock(session.durationSec)}・ラベル {session.labels.length} 件
                {session.keepRawAudio && '・生の音あり'}
                {/* 記録中の記録は、止めるまで一覧に出ない（一覧は止めたときに読み直す）。ここで未完了なら、途中で止められたもの */}
                {!session.finished && '・⚠️ 途中で止まった記録（そこまでは開けます）'}
              </div>
              {session.labels.length > 0 && <div className="note">{[...new Set(session.labels.map((l) => labelTitle(l.name)))].join('・')}</div>}
              <div className="controls">
                <button type="button" onClick={() => open(session)} disabled={active}>
                  解析ビューで開く
                </button>
                <button type="button" onClick={() => exportFiles(session)} disabled={active}>
                  書き出す
                </button>
                <button type="button" onClick={() => remove(session)} disabled={active}>
                  {confirmDelete === session.id ? 'もう一度押すと消します' : '消す'}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
