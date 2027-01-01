/**
 * 記録モードの画面（#21）。実機で、動き・速さ・音の特徴量と、その場のラベルを記録する（開発者向け）。
 *
 * 画面の上から：
 * 1. 記録中の表示（常に上に出す）：経過時間・何を記録しているか・今の区間・最後に保存した時点
 * 2. 開始・停止。始める前だけ「生の音も残す」を選べる（既定はオフ。上限 5分）
 * 3. 区間のボタン（徒歩・待つ・バス…）と印のボタン（信号で停止…）。ポケットの中で押さないよう、ロックできる。
 *    印は、押すと 1秒だけ押した色になり、すぐ下に「付けました」と出る（押せたか分からず何度も押すのを防ぐ。2027-01-01 の実地）
 * 4. テストの場面（#183）：もみ合い・後ろからの接近を、置き場所と長さを選んで始める。5秒あとに音で始まり、音で終わる
 * 5. センサーの状態（解析ビューと同じ DevicePanel）
 * 6. 保存した記録の一覧：解析ビューで開く・書き出す・消す
 */
import { useCallback, useEffect, useState } from 'react'
import { namedRecordingFiles, saveRecording } from '../../sensors/recordingFiles.ts'
import { exportRecordingFiles } from '../../sensors/recordingExport.ts'
import {
  EVENT_MARKS,
  type EventMark,
  type Placement,
  PLACEMENTS,
  SCENE_DURATIONS_SEC,
  type TestScene,
  TEST_SCENES,
  TRANSPORT_SEGMENTS,
} from '../../sensors/recordingLabels.ts'
import { deleteSession, listSessions, loadSession, type RecordingSession } from '../../sensors/recordingStore.ts'
import type { Recording } from '../../sensors/SensorSource.ts'
import { DevicePanel } from '../analysis/DevicePanel.tsx'
import { EVENT_MARK_LABELS, labelTitle, PLACEMENT_LABELS, TEST_SCENE_LABELS, TRANSPORT_SEGMENT_LABELS } from '../analysis/labels.ts'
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
  /** 最後に付けた印と、その時刻（印のボタンのすぐ下に出す） */
  const [lastMark, setLastMark] = useState<{ mark: EventMark; atSec: number } | null>(null)
  /** 押した色にしている印（1秒で戻す） */
  const [flashing, setFlashing] = useState<EventMark | null>(null)
  /** 「消す」を一度押した記録の id（もう一度押すと消す） */
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null)
  // テストの場面の選択（#183）
  const [scene, setScene] = useState<TestScene>('scuffle_arm')
  const [placement, setPlacement] = useState<Placement>('pocket')
  const [sceneSec, setSceneSec] = useState<number>(SCENE_DURATIONS_SEC[0])

  const refresh = useCallback(() => {
    listSessions()
      .then(setSessions)
      .catch((e: unknown) => setMessage(`一覧を読めませんでした：${e instanceof Error ? e.message : String(e)}`))
  }, [])
  const { status, device, health, recorder, error, savedSec, start, stop, switchTo, mark, beginScene, cancelScene } = useRecording(refresh)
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
  const nowSec = recorder?.elapsedSec ?? 0
  // 今のテストの場面。終わりの時刻を過ぎていれば、ここでラベルになり null が返る
  const pending = recorder?.labels.pendingScene(nowSec) ?? null
  const sceneCount = recorder?.labels.labels(nowSec).filter((l) => l.name.startsWith('scene:')).length ?? 0

  return (
    <div className="record">
      {active && recorder && counts && (
        <section className="rec-banner" aria-live="polite">
          <strong>● 記録中 {clock(recorder.elapsedSec)}</strong>
          <span>
            記録しているもの：動き（{counts.motion}）・速さと精度（{counts.speed}）・位置（{counts.position}）・気圧（{counts.pressure}）・衛星（
            {counts.gnss}）・音の特徴量（{counts.audioFeatures}）／生の音：
            {keepRawAudio ? `オン（${Math.round(counts.rawAudioSec)}秒${counts.rawAudioFull ? '・上限に達しました' : ''}）` : 'オフ'}
          </span>
          <span>
            今の区間：{current === null ? 'まだ選んでいない' : TRANSPORT_SEGMENT_LABELS[current]}／端末に保存：
            {savedSec === null ? 'まだ' : `${clock(savedSec)} まで`}
          </span>
        </section>
      )}

      <p className="note">
        開発者向け：実機で、判定の調整に使うデータを記録します。緯度経度・気圧・衛星の受かり方も記録します（#185）。記録は端末の中に保存し、「書き出す」を押したときだけ外に出します。書き出したファイルには、家や勤め先の場所が入ります。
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
                aria-pressed={flashing === m}
                disabled={locked}
                onClick={() => {
                  mark(m)
                  setLastMark({ mark: m, atSec: recorder?.elapsedSec ?? 0 })
                  setFlashing(m)
                  // 1秒たったら色を戻す。その間に別の印を押していたら、そちらの色は残す（関数で渡すと、その時の値と比べられる）
                  setTimeout(() => setFlashing((now) => (now === m ? null : now)), 1000)
                }}
              >
                {EVENT_MARK_LABELS[m]}
              </button>
            ))}
          </div>
          {/* role="status" は、読み上げにも変わったことを知らせる */}
          <p className="note" role="status">
            {lastMark ? `✓ 「${EVENT_MARK_LABELS[lastMark.mark]}」を ${clock(lastMark.atSec)} に付けました` : '押すと、ここに「付けました」と出ます'}
          </p>

          <h3>テストの場面（もみ合い・後ろからの接近）</h3>
          <p className="note">
            「始める」を押すと 5秒を数えます。その間にスマホをしまってください。「ピッ」で始まり、「ピッピッ」で終わります。振動はしません。
          </p>
          <div className="controls">
            <label>
              場面
              <select value={scene} onChange={(e) => setScene(e.target.value as TestScene)} disabled={pending !== null}>
                {TEST_SCENES.map((s) => (
                  <option key={s} value={s}>
                    {TEST_SCENE_LABELS[s]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              置き場所
              <select value={placement} onChange={(e) => setPlacement(e.target.value as Placement)} disabled={pending !== null}>
                {PLACEMENTS.map((p) => (
                  <option key={p} value={p}>
                    {PLACEMENT_LABELS[p]}
                  </option>
                ))}
              </select>
            </label>
            <label>
              長さ
              <select value={sceneSec} onChange={(e) => setSceneSec(Number(e.target.value))} disabled={pending !== null}>
                {SCENE_DURATIONS_SEC.map((s) => (
                  <option key={s} value={s}>
                    {s}秒
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="controls">
            {pending === null ? (
              <button type="button" disabled={locked} onClick={() => beginScene(scene, placement, sceneSec)}>
                始める
              </button>
            ) : (
              <button type="button" disabled={locked} onClick={cancelScene}>
                やめる（残さない）
              </button>
            )}
          </div>
          <p className="note" aria-live="polite">
            {pending === null
              ? `終えた場面：${sceneCount}件`
              : nowSec < pending.startSec
                ? `${TEST_SCENE_LABELS[pending.scene]}（${PLACEMENT_LABELS[pending.placement]}）：あと ${Math.ceil(pending.startSec - nowSec)}秒で始まります`
                : `${TEST_SCENE_LABELS[pending.scene]}（${PLACEMENT_LABELS[pending.placement]}）：場面の途中です。残り ${Math.ceil(pending.endSec - nowSec)}秒`}
          </p>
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
