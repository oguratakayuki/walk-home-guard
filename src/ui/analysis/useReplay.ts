/**
 * 合成シナリオを再生し、0.5秒ごとの判定の結果（PipelineTick）を集めるフック。
 *
 * 流れは実機・結合テストと同じ：synthesizeScenario → PlaybackSource → detect → DetectionPipeline。
 * 画面で見た結果が、そのまま tests/integration の結果と一致する。
 *
 * フック（use で始まる関数）は、React の部品の中で状態を持つための仕組み。
 * Rails でいえば、コントローラのインスタンス変数に近いが、値が変わると画面が自動で描き直される。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { DetectionPipeline, type PipelineTick } from '../../core/pipeline.ts'
import { detect } from '../../sensors/detect.ts'
import { PlaybackSource } from '../../sensors/PlaybackSource.ts'
import type { Recording } from '../../sensors/SensorSource.ts'
import { type ScenarioName, synthesizeScenario } from '../../sensors/synthetic.ts'

export type ReplayStatus = 'idle' | 'preparing' | 'playing' | 'done' | 'stopped'

export interface Replay {
  status: ReplayStatus
  /** 再生中・再生したシナリオ。まだなければ null */
  recording: Recording | null
  /** これまでに出た判定の結果（古い順） */
  ticks: PipelineTick[]
  /** speed：1 が等倍、Infinity は待たずに一気に計算する */
  play: (name: ScenarioName, speed: number) => void
  stop: () => void
}

export function useReplay(): Replay {
  const [status, setStatus] = useState<ReplayStatus>('idle')
  const [recording, setRecording] = useState<Recording | null>(null)
  const [ticks, setTicks] = useState<PipelineTick[]>([])
  // useRef は、描き直しをまたいで値を覚えておく箱（.current）。値を変えても描き直しは起きない。
  // 再生中の入力を止めるために、今の入力を覚えておく
  const sourceRef = useRef<PlaybackSource | null>(null)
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
  const play = useCallback((name: ScenarioName, speed: number) => {
    sourceRef.current?.stop()
    const run = ++runRef.current
    const isCurrent = () => run === runRef.current
    setStatus('preparing')
    setTicks([])

    // 合成（数百万サンプル）と「一気に計算」は、画面を止めてしまう。先に「準備中」を描かせるため、
    // setTimeout で一度ブラウザに順番を返してから始める
    setTimeout(async () => {
      if (!isCurrent() || stoppedRunRef.current === run) return
      const rec = synthesizeScenario(name)
      const source = new PlaybackSource(name, rec, { speed })
      const pipeline = new DetectionPipeline(rec.sampleRate)
      sourceRef.current = source
      setRecording(rec)
      setStatus('playing')

      // 0.5秒ごとに setTicks すると、10倍速では 1秒に 20回描き直す。結果はいったん配列にため、
      // 画面の描き直し（1秒に約60回）に合わせてまとめて渡す
      const collected: PipelineTick[] = []
      let frame = 0
      const flush = () => {
        frame = 0
        if (isCurrent()) setTicks([...collected]) // 新しい配列を渡さないと、React が変化に気づかない
      }
      await detect(source, pipeline, (tick) => {
        collected.push(tick)
        if (frame === 0) frame = requestAnimationFrame(flush)
      })
      cancelAnimationFrame(frame)
      flush()
      if (isCurrent()) setStatus((s) => (s === 'stopped' ? s : 'done'))
    }, 30)
  }, [])

  // 画面を離れる（部品が消える）ときに、再生を止める。useEffect が返す関数は、後片付けとして呼ばれる
  useEffect(() => stop, [stop])

  return { status, recording, ticks, play, stop }
}
