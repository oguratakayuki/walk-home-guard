/**
 * 記録モード（#21）で、この端末のマイクとセンサーを計測しながら記録し、数秒ごとに端末の中へ保存するフック。
 *
 * 流れ：DeviceSource → detect → DetectionPipeline（実機と同じ判定）。入力のイベントと判定の結果を、
 * Recorder にも渡してためる。5秒ごとに増えた分（Recorder.drain()）を IndexedDB に足す（recordingStore.ts）。
 * アプリが途中で止められても、最後に保存したところまでは残る。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { DetectionPipeline } from '../../core/pipeline.ts'
import { detect } from '../../sensors/detect.ts'
import { DeviceSource } from '../../sensors/DeviceSource.ts'
import type { SensorHealth } from '../../sensors/health.ts'
import { Recorder } from '../../sensors/recorder.ts'
import type { EventMark, Placement, TestScene, TransportSegment } from '../../sensors/recordingLabels.ts'
import { beep } from './beep.ts'
import { appendChunk, createSession, type RecordingSession } from '../../sensors/recordingStore.ts'
import type { SensorSource } from '../../sensors/SensorSource.ts'

/** 端末の中に保存する間隔（秒）。画面は 1秒ごとに描き直す */
const SAVE_EVERY_SEC = 5

export type RecordingStatus = 'idle' | 'recording' | 'stopping' | 'failed'

export interface RecordingControl {
  status: RecordingStatus
  /** 記録中の入力（センサーの状態を画面に出すため） */
  device: DeviceSource | null
  health: SensorHealth | null
  /** 記録中のもの。記録していなければ null */
  recorder: Recorder | null
  /** 始められなかった・保存できなかった理由 */
  error: string | null
  /** 最後に端末の中に保存した時点（記録の秒）。まだなら null */
  savedSec: number | null
  start: (options: { keepRawAudio: boolean }) => void
  stop: () => Promise<void>
  switchTo: (segment: TransportSegment) => void
  mark: (mark: EventMark) => void
  /** テストの場面を始める（#183）。数え終わりと終わりに、音で知らせる */
  beginScene: (scene: TestScene, placement: Placement, durationSec: number) => void
  cancelScene: () => void
}

export function useRecording(onSaved: () => void): RecordingControl {
  const [status, setStatus] = useState<RecordingStatus>('idle')
  const [device, setDevice] = useState<DeviceSource | null>(null)
  const [health, setHealth] = useState<SensorHealth | null>(null)
  const [recorder, setRecorder] = useState<Recorder | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [savedSec, setSavedSec] = useState<number | null>(null)
  // 画面を1秒ごとに描き直すための数（記録の秒数・ためた量を出す）。値そのものは使わない
  const [, setRedraw] = useState(0)
  // useRef は、描き直しをまたいで値を覚えておく箱（.current）。値を変えても描き直しは起きない
  const sourceRef = useRef<SensorSource | null>(null)
  const recorderRef = useRef<Recorder | null>(null)
  const sessionRef = useRef<Promise<RecordingSession> | null>(null)
  /** 保存を順番に行うためのつなぎ（前の保存が終わってから、次を始める） */
  const savingRef = useRef<Promise<void>>(Promise.resolve())
  const timerRef = useRef<number | null>(null)
  /** テストの場面の音を鳴らす予約（やめる・止めるときに取り消す） */
  const sceneTimersRef = useRef<number[]>([])
  // onSaved は、画面が描き直されるたびに新しい関数になりうる。stop を作り直さない（作り直すと、後片付けで記録が止まる）よう、箱に入れて最新を呼ぶ
  const onSavedRef = useRef(onSaved)
  useEffect(() => {
    onSavedRef.current = onSaved
  }, [onSaved])

  /** 増えた分を、端末の中に足す。finished なら「停止で終えた」と書く */
  const save = useCallback((finished: boolean): Promise<void> => {
    const rec = recorderRef.current
    const sessionPromise = sessionRef.current
    if (rec === null || sessionPromise === null) return savingRef.current
    savingRef.current = savingRef.current.then(async () => {
      try {
        const session = await sessionPromise
        const now = rec.elapsedSec
        sessionRef.current = appendChunk(session, rec.drain(), { durationSec: now, labels: rec.labels.labels(now), finished })
        await sessionRef.current
        setSavedSec(now)
      } catch (e) {
        // 保存できなくても、計測は止めない（画面に理由を出す。端末の空きがない など）
        setError(`端末の中に保存できませんでした：${e instanceof Error ? e.message : String(e)}`)
      }
    })
    return savingRef.current
  }, [])

  const start = useCallback(
    ({ keepRawAudio }: { keepRawAudio: boolean }) => {
      // 実機：ボタンを押した直後にマイクを始める（間に待ちを挟むと、ブラウザが音を始めさせないことがある）
      // 記録モードでは、接近センサー（BLE の画面で登録した自分のセンサー）も記録する（#37）。
      // 緯度経度・気圧・衛星も記録する（#185。PM 2026-12-30。見守りでは記録しない。ADR-003 の追記）
      const source = new DeviceSource(undefined, { proximity: true, recordPosition: true })
      const rec = new Recorder(source.sampleRate, { keepRawAudio })
      const pipeline = new DetectionPipeline(source.sampleRate)
      sourceRef.current = source
      recorderRef.current = rec
      sessionRef.current = createSession({ startedAtMs: Date.now(), sampleRate: source.sampleRate, keepRawAudio })
      savingRef.current = Promise.resolve()
      setDevice(source)
      setRecorder(rec)
      setHealth(null)
      setError(null)
      setSavedSec(null)
      setStatus('recording')
      let secs = 0
      timerRef.current = window.setInterval(() => {
        setRedraw((n) => n + 1)
        secs += 1
        if (secs % SAVE_EVERY_SEC === 0) void save(false)
      }, 1000)

      // 入力のイベントを、パイプラインに渡す前に Recorder にも渡す
      const recording: SensorSource = {
        name: source.name,
        stop: () => source.stop(),
        start: (listener) =>
          source.start((event) => {
            rec.onEvent(event)
            listener(event)
          }),
      }
      detect(recording, pipeline, (tick) => rec.onTick(tick), setHealth).catch((e: unknown) => {
        // マイクの許可がない など
        setError(e instanceof Error ? e.message : String(e))
        setStatus('failed')
      })
    },
    [save],
  )

  const stop = useCallback(async () => {
    const rec = recorderRef.current
    if (rec === null) return
    setStatus('stopping')
    if (timerRef.current !== null) window.clearInterval(timerRef.current)
    timerRef.current = null
    sourceRef.current?.stop()
    clearSceneTimers(sceneTimersRef)
    rec.labels.close(rec.elapsedSec)
    await save(true)
    recorderRef.current = null
    sessionRef.current = null
    setRecorder(null)
    setDevice(null)
    setStatus((s) => (s === 'failed' ? s : 'idle'))
    onSavedRef.current()
  }, [save])

  // ラベルのボタン。時刻は、最後に届いたイベントの時刻（計測の時計）
  const switchTo = useCallback((segment: TransportSegment) => {
    const rec = recorderRef.current
    if (rec === null) return
    rec.labels.switchTo(segment, rec.elapsedSec)
    setRedraw((n) => n + 1)
  }, [])

  const mark = useCallback((m: EventMark) => {
    const rec = recorderRef.current
    if (rec === null) return
    rec.labels.mark(m, rec.elapsedSec)
    setRedraw((n) => n + 1)
  }, [])

  // テストの場面（#183）。ラベルの時刻は、押した時刻から決まる（LabelTimeline.beginScene）。
  // 音は予約して鳴らすだけ。画面が消えて予約が遅れても、ラベルの時刻はずれない
  const beginScene = useCallback((scene: TestScene, placement: Placement, durationSec: number) => {
    const rec = recorderRef.current
    if (rec === null) return
    clearSceneTimers(sceneTimersRef)
    // 押したときに 1回鳴らす（押したことの合図。ブラウザに音を始めさせる意味もある。beep.ts）
    beep('ready')
    const now = rec.elapsedSec
    const pending = rec.labels.beginScene(scene, placement, durationSec, now)
    const at = (sec: number, work: () => void) => sceneTimersRef.current.push(window.setTimeout(work, (sec - now) * 1000))
    at(pending.startSec, () => beep('start'))
    at(pending.endSec, () => {
      beep('end')
      setRedraw((n) => n + 1)
    })
    setRedraw((n) => n + 1)
  }, [])

  const cancelScene = useCallback(() => {
    const rec = recorderRef.current
    if (rec === null) return
    clearSceneTimers(sceneTimersRef)
    rec.labels.cancelScene(rec.elapsedSec)
    setRedraw((n) => n + 1)
  }, [])

  // 画面を離れる（部品が消える）ときは、保存して止める。useEffect が返す関数は、後片付けとして呼ばれる
  useEffect(
    () => () => {
      void stop()
    },
    [stop],
  )

  return { status, device, health, recorder, error, savedSec, start, stop, switchTo, mark, beginScene, cancelScene }
}

/** 予約した音を取り消す */
function clearSceneTimers(timers: { current: number[] }): void {
  for (const id of timers.current) window.clearTimeout(id)
  timers.current = []
}
