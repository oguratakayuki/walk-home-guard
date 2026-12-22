/**
 * 合成シナリオ・記録したファイル（#21）、またはこの端末のマイクとセンサーを流し、0.5秒ごとの判定の結果（PipelineTick）を集めるフック。
 *
 * 流れは実機・結合テストと同じ：入力（PlaybackSource・DeviceSource）→ detect → DetectionPipeline。
 * 画面で見た結果が、そのまま tests/integration の結果と一致する。
 *
 * フック（use で始まる関数）は、React の部品の中で状態を持つための仕組み。
 * Rails でいえば、コントローラのインスタンス変数に近いが、値が変わると画面が自動で描き直される。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ActivityLog } from '../../core/activityLog.ts'
import { DetectionPipeline, type PipelineTick } from '../../core/pipeline.ts'
import { detect } from '../../sensors/detect.ts'
import { DeviceSource } from '../../sensors/DeviceSource.ts'
import type { SensorHealth } from '../../sensors/health.ts'
import { PlaybackSource } from '../../sensors/PlaybackSource.ts'
import type { Recording, SensorSource } from '../../sensors/SensorSource.ts'
import { type ScenarioName, synthesizeScenario } from '../../sensors/synthetic.ts'

export type ReplayStatus = 'idle' | 'preparing' | 'playing' | 'done' | 'stopped' | 'failed'

/** 流すもの：合成シナリオの名前、または 'device'（この端末のマイクとセンサー。#14） */
export type ReplayInput = ScenarioName | 'device'

export interface Replay {
  status: ReplayStatus
  /** 再生中・再生したシナリオ。実機のときは null */
  recording: Recording | null
  /** 実機のときの入力（設定が効いているか・周波数を画面に出すため）。シナリオのときは null */
  device: DeviceSource | null
  /** 音・動きのセンサーが止まっていないか。まだ確かめていなければ null */
  health: SensorHealth | null
  /** 判定ログ（#80）。実機のときだけ。シナリオのときは null */
  log: ActivityLog | null
  /** 始められなかった理由（マイクの許可がない など） */
  error: string | null
  /** これまでに出た判定の結果（古い順） */
  ticks: PipelineTick[]
  /** speed：1 が等倍、Infinity は待たずに一気に計算する（実機では使わない） */
  play: (input: ReplayInput, speed: number) => void
  /** 記録したファイル（記録モード #21 で書き出したもの）を流す */
  playRecording: (name: string, recording: Recording, speed: number) => void
  stop: () => void
}

export function useReplay(): Replay {
  const [status, setStatus] = useState<ReplayStatus>('idle')
  const [recording, setRecording] = useState<Recording | null>(null)
  const [device, setDevice] = useState<DeviceSource | null>(null)
  const [health, setHealth] = useState<SensorHealth | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [log, setLog] = useState<ActivityLog | null>(null)
  const [ticks, setTicks] = useState<PipelineTick[]>([])
  // useRef は、描き直しをまたいで値を覚えておく箱（.current）。値を変えても描き直しは起きない。
  // 再生中の入力を止めるために、今の入力を覚えておく
  const sourceRef = useRef<SensorSource | null>(null)
  // 再生の通し番号。再生中にもう一度「再生」を押したとき、古い再生の結果で画面を上書きしないために使う
  const runRef = useRef(0)
  // 「停止」を押した再生の通し番号。準備中に押されたときは、再生を始めない
  const stoppedRunRef = useRef(0)

  const stop = useCallback(() => {
    stoppedRunRef.current = runRef.current
    sourceRef.current?.stop()
    // setStatus に関数を渡すと、今の値を受け取って次の値を返せる（古い値を見て上書きしないため）
    setStatus((s) => (s === 'playing' || s === 'preparing' ? 'stopped' : s))
  }, [])

  // useCallback は、関数を描き直しのたびに作り直さないようにする（中で使う値が変わったときだけ作り直す）
  const play = useCallback((input: ReplayInput | { name: string; recording: Recording }, speed: number) => {
    sourceRef.current?.stop()
    const runId = ++runRef.current
    const isCurrent = () => runId === runRef.current
    setStatus('preparing')
    setTicks([])
    setHealth(null)
    setError(null)

    /** 入力を流し、結果を集める。シナリオでも実機でも同じ */
    const consume = async (source: SensorSource, pipeline: DetectionPipeline, activityLog: ActivityLog | null) => {
      sourceRef.current = source
      setStatus('playing')
      // 0.5秒ごとに setTicks すると、10倍速では 1秒に 20回描き直す。結果はいったん配列にため、
      // 画面の描き直し（1秒に約60回）に合わせてまとめて渡す
      const collected: PipelineTick[] = []
      let frame = 0
      const flush = () => {
        frame = 0
        if (isCurrent()) setTicks([...collected]) // 新しい配列を渡さないと、React が変化に気づかない
      }
      try {
        await detect(
          source,
          pipeline,
          (tick) => {
            collected.push(tick)
            activityLog?.push(tick) // `?.` は、null なら呼ばない（Ruby の &.）
            if (frame === 0) frame = requestAnimationFrame(flush)
          },
          (h) => {
            activityLog?.health(h)
            if (isCurrent()) setHealth(h)
          },
        )
        if (isCurrent()) setStatus((s) => (s === 'stopped' ? s : 'done'))
      } catch (e) {
        // マイクの許可がない・AudioWorklet が読み込めない など
        if (isCurrent()) {
          setError(e instanceof Error ? e.message : String(e))
          setStatus('failed')
        }
      } finally {
        cancelAnimationFrame(frame)
        flush()
      }
    }

    if (input === 'device') {
      // 実機：ボタンを押した直後に始める（setTimeout を挟むと、ブラウザが音を始めさせないことがある）
      const source = new DeviceSource()
      const activityLog = new ActivityLog(Date.now())
      setRecording(null)
      setDevice(source)
      setLog(activityLog)
      void consume(source, new DetectionPipeline(source.sampleRate), activityLog)
      return
    }

    // 合成（数百万サンプル）と「一気に計算」は、画面を止めてしまう。先に「準備中」を描かせるため、
    // setTimeout で一度ブラウザに順番を返してから始める
    setDevice(null)
    setLog(null)
    setTimeout(() => {
      if (!isCurrent() || stoppedRunRef.current === runId) return
      const rec = typeof input === 'string' ? synthesizeScenario(input) : input.recording
      const name = typeof input === 'string' ? input : input.name
      setRecording(rec)
      void consume(new PlaybackSource(name, rec, { speed }), new DetectionPipeline(rec.sampleRate), null)
    }, 30)
  }, [])

  const playRecording = useCallback(
    (name: string, recording: Recording, speed: number) => play({ name, recording }, speed),
    [play],
  )

  // 画面を離れる（部品が消える）ときに、再生を止める。useEffect が返す関数は、後片付けとして呼ばれる
  useEffect(() => stop, [stop])

  return { status, recording, device, health, log, error, ticks, play, playRecording, stop }
}
