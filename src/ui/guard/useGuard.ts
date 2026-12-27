/**
 * 見守り画面（#15）で、この端末のマイクとセンサーで見守りを始め・止め、解除を渡すフック。
 *
 * 流れは記録モード・解析ビューの実機の入力と同じ：DeviceSource → detect → DetectionPipeline。
 * 見守りでは、判定の結果を貯めない（最新の 1件だけを持つ）。記録や書き出しは記録モード（#21）の役目。
 *
 * 画面を消さない（Wake Lock）のは、ブラウザ（PWA）のときだけ。
 * - ブラウザでは、画面を消すと計測が止まる（ADR-001）。つけたままにするしかない
 * - アプリ版は、画面を消しても計測が続く（ADR-004、DeviceSource が始める）。つけたままにすると、
 *   ポケットの中で誤って触る・電池が減るので、消せるようにしておく
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { DetectionPipeline, type PipelineTick } from '../../core/pipeline.ts'
import { detect } from '../../sensors/detect.ts'
import { DeviceSource } from '../../sensors/DeviceSource.ts'
import type { SensorHealth } from '../../sensors/health.ts'
import { canKeepAlive } from '../../sensors/keepAlive.ts'

export type GuardRunState = 'idle' | 'running' | 'failed'

export interface GuardControl {
  state: GuardRunState
  /** 最新の判定の結果。まだ届いていなければ null */
  tick: PipelineTick | null
  health: SensorHealth | null
  /** 見守り中の入力（画面を消しても続けられるかを出すため） */
  device: DeviceSource | null
  /** 画面を消さないようにできたか（ブラウザのときだけ使う） */
  wakeLock: 'unused' | 'on' | 'failed'
  error: string | null
  start: () => void
  stop: () => void
  /** 「誤検知なので解除」 */
  dismiss: () => void
}

export function useGuard(): GuardControl {
  const [state, setState] = useState<GuardRunState>('idle')
  const [tick, setTick] = useState<PipelineTick | null>(null)
  const [health, setHealth] = useState<SensorHealth | null>(null)
  const [device, setDevice] = useState<DeviceSource | null>(null)
  const [wakeLock, setWakeLock] = useState<GuardControl['wakeLock']>('unused')
  const [error, setError] = useState<string | null>(null)
  // useRef は、描き直しをまたいで値を覚えておく箱（.current）。値を変えても描き直しは起きない
  const sourceRef = useRef<DeviceSource | null>(null)
  const pipelineRef = useRef<DetectionPipeline | null>(null)
  const lastTickRef = useRef<PipelineTick | null>(null)
  const sentinelRef = useRef<WakeLockSentinel | null>(null)
  /** 見守り中か（画面に戻ったときに、画面を消さない設定をかけ直すかを決める） */
  const runningRef = useRef(false)

  /** ブラウザのときだけ、画面を消さないように頼む。断られても見守りは続ける（理由は画面に出す） */
  const requestWakeLock = useCallback(async () => {
    if (canKeepAlive() || !runningRef.current) return
    try {
      sentinelRef.current = await navigator.wakeLock.request('screen')
      setWakeLock('on')
    } catch {
      // 電池の節約モード・対応していないブラウザ など
      setWakeLock('failed')
    }
  }, [])

  const releaseWakeLock = useCallback(() => {
    sentinelRef.current?.release().catch(() => {})
    sentinelRef.current = null
    setWakeLock('unused')
  }, [])

  const start = useCallback(() => {
    // ボタンを押した直後にマイクを始める（間に待ちを挟むと、ブラウザが音を始めさせないことがある）
    const source = new DeviceSource()
    const pipeline = new DetectionPipeline(source.sampleRate)
    sourceRef.current = source
    pipelineRef.current = pipeline
    lastTickRef.current = null
    runningRef.current = true
    setDevice(source)
    setTick(null)
    setHealth(null)
    setError(null)
    setState('running')
    void requestWakeLock()
    detect(
      source,
      pipeline,
      (t) => {
        lastTickRef.current = t
        setTick(t)
      },
      setHealth,
    ).catch((e: unknown) => {
      // マイクの許可がない など。始めたものを片付けてから、理由を出す
      runningRef.current = false
      source.stop()
      releaseWakeLock()
      setDevice(null)
      setError(e instanceof Error ? e.message : String(e))
      setState('failed')
    })
  }, [requestWakeLock, releaseWakeLock])

  const stop = useCallback(() => {
    runningRef.current = false
    sourceRef.current?.stop()
    sourceRef.current = null
    pipelineRef.current = null
    releaseWakeLock()
    setDevice(null)
    setTick(null)
    setState((s) => (s === 'failed' ? s : 'idle'))
  }, [releaseWakeLock])

  const dismiss = useCallback(() => {
    const pipeline = pipelineRef.current
    const last = lastTickRef.current
    // 時刻は、最後の判定の時刻（計測の時計）。判定がまだなければ、解除するものもない
    if (pipeline === null || last === null || last.alert.level === null) return
    const alert = pipeline.dismiss(last.t)
    const next = { ...last, alert }
    lastTickRef.current = next
    setTick(next)
  }, [])

  // 画面を消さない設定は、ほかのアプリに移ると外される。戻ってきたら、かけ直す
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') void requestWakeLock()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [requestWakeLock])

  // 画面を離れる（部品が消える）ときは止める。useEffect が返す関数は、後片付けとして呼ばれる
  useEffect(() => stop, [stop])

  return { state, tick, health, device, wakeLock, error, start, stop, dismiss }
}
