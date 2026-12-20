/**
 * Spike #25：画面を消しても、マイクと加速度で計測を続けられるかを調べる試験の画面（spike-25.html）。
 *
 * 1. 「開始」で、マイクと加速度のイベントを受け取り始める。音は AudioWorklet（public/spike/rms-processor.js）が
 *    0.5秒ずつ数えて送ってくる。届くたびに、届いた時刻・その間の加速度のイベントの数・画面が見えているかを記録する
 * 2. アプリ版（Capacitor）で「フォアグラウンドサービスを使う」をオンにすると、通知欄に「計測中」を出して、
 *    Android にアプリを止めないよう頼む（マイクの種類のサービス）
 * 2'. 「画面を消しても WebView を止めない」（案 A）をオンにすると、画面が消えても WebView に「見えている」と
 *    思わせ続ける（android の KeepVisibleWebView）。この間は document.visibilityState が変わらないので、
 *    画面が本当に見えているかは、アプリ側のイベント（windowVisibility）で記録する
 * 3. 「停止」で、記録を要約して画面に出す（summary.ts）。記録は localStorage にも残すので、
 *    途中でアプリが落ちても、次に開いたときに要約を見られる
 *
 * React を使わず、DOM を直接書き換える。Spike の一時的な画面で、部品の再利用がないため。
 * 結果を ADR に残したら、記録モード（#21）に取り込むか消す。
 */
import { Capacitor, registerPlugin } from '@capacitor/core'
import { ForegroundService, ServiceType } from '@capawesome-team/capacitor-android-foreground-service'
import { formatSummary, type Session, summarize } from './summary.ts'

const STORAGE_KEY = 'spike25:session'

/**
 * アプリ側（android/.../WebViewVisibilityPlugin.java）のプラグイン。registerPlugin は、名前で Java のクラスとつなぐ。
 * 型は自分で書く（Java から型は作られない）
 */
interface WebViewVisibility {
  setKeepVisible(options: { enabled: boolean }): Promise<void>
  addListener(event: 'windowVisibility', listener: (data: { visible: boolean }) => void): Promise<{ remove: () => Promise<void> }>
}
const webViewVisibility = registerPlugin<WebViewVisibility>('WebViewVisibility')

/** id で要素を取り出す。HTML に必ずあるものだけを使うので、見つからなければ止める */
function element<T extends HTMLElement>(id: string): T {
  const found = document.getElementById(id)
  if (!found) throw new Error(`#${id} がない`)
  return found as T
}

const startButton = element<HTMLButtonElement>('start')
const stopButton = element<HTMLButtonElement>('stop')
const fgsCheckbox = element<HTMLInputElement>('fgs')
const keepVisibleCheckbox = element<HTMLInputElement>('keepVisible')
const statusText = element('status')
const summaryText = element('summary')

const isNative = Capacitor.isNativePlatform()
element('mode').textContent = isNative ? '動いている場所：アプリ版（Capacitor）' : '動いている場所：ブラウザ（PWA）'
fgsCheckbox.checked = isNative
fgsCheckbox.disabled = !isNative
keepVisibleCheckbox.checked = isNative
keepVisibleCheckbox.disabled = !isNative

/** 画面が本当に見えているか。案 A の間は document.visibilityState が使えないので、アプリ側のイベントで更新する */
let screenVisible = true

/** 計測中の状態。停止中は null */
let running: {
  session: Session
  context: AudioContext
  stream: MediaStream
  timer: number
  onMotion: () => void
  onVisibility: () => void
  removeNativeListener: (() => Promise<void>) | null
} | null = null

/** 前のかたまりが届いてからの、加速度のイベントの数 */
let motionSinceLastBlock = 0

startButton.addEventListener('click', () => {
  start().catch((error: unknown) => {
    statusText.textContent = `開始できなかった：${String(error)}`
  })
})
stopButton.addEventListener('click', () => {
  stop().catch((error: unknown) => {
    statusText.textContent = `停止で失敗：${String(error)}`
  })
})

async function start(): Promise<void> {
  // ブラウザによる音の自動加工（自動音量調整・雑音除去・エコー除去）をオフにする（#14 と同じ設定）
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { autoGainControl: false, noiseSuppression: false, echoCancellation: false },
  })
  const useFgs = isNative && fgsCheckbox.checked
  const keepVisible = isNative && keepVisibleCheckbox.checked
  if (useFgs) {
    // マイクの許可を得たあと（画面が見えている間）に始める。Android 14 以降は、この順でないと
    // マイクの種類のフォアグラウンドサービスを始められない
    await ForegroundService.requestPermissions()
    await ForegroundService.startForegroundService({
      id: 25,
      title: '計測中（試験 #25）',
      body: '画面を消しても計測が続くかを試しています',
      smallIcon: 'ic_stat_monitor',
      serviceType: ServiceType.Microphone,
      silent: true,
    })
  }

  const context = new AudioContext()
  await context.audioWorklet.addModule('/spike/rms-processor.js')
  const source = context.createMediaStreamSource(stream)
  const worklet = new AudioWorkletNode(context, 'rms-processor')
  // 出力先につながっていないと、処理が呼ばれないブラウザがある。音は出さないよう、音量 0 を挟む
  const mute = context.createGain()
  mute.gain.value = 0
  source.connect(worklet).connect(mute).connect(context.destination)

  const session: Session = {
    mode: isNative ? `native${useFgs ? '-fgs' : ''}${keepVisible ? '-visible' : ''}` : 'pwa',
    startedAt: Date.now(),
    blocks: [],
    ticks: [],
    visibility: [],
    audioStates: [],
  }
  motionSinceLastBlock = 0

  worklet.port.onmessage = (event: MessageEvent<{ seq: number; rmsDb: number }>) => {
    session.blocks.push({
      seq: event.data.seq,
      rmsDb: event.data.rmsDb,
      wall: Date.now(),
      motion: motionSinceLastBlock,
      visible: screenVisible,
    })
    motionSinceLastBlock = 0
    // 20件（10秒）ごとに保存する。毎回だと書き込みが多い
    if (session.blocks.length % 20 === 0) save(session)
    statusText.textContent = `計測中：${(session.blocks.length / 2).toFixed(0)}秒、音の大きさ ${event.data.rmsDb.toFixed(1)} dBFS`
  }
  // AudioContext が止められた（suspended・interrupted）ことも記録に残す
  context.onstatechange = () => session.audioStates.push({ wall: Date.now(), state: context.state })

  const onMotion = () => {
    motionSinceLastBlock += 1
  }
  screenVisible = true
  const recordVisibility = (visible: boolean) => {
    // 同じ状態が続けて届いたら（ブラウザとアプリの両方から届くなど）、1つにまとめる
    if (visible === screenVisible) return
    screenVisible = visible
    session.visibility.push({ wall: Date.now(), visible })
  }
  const onVisibility = () => recordVisibility(document.visibilityState === 'visible')
  window.addEventListener('devicemotion', onMotion)
  document.addEventListener('visibilitychange', onVisibility)
  let removeNativeListener: (() => Promise<void>) | null = null
  if (isNative) {
    const handle = await webViewVisibility.addListener('windowVisibility', ({ visible }) => recordVisibility(visible))
    removeNativeListener = handle.remove
    await webViewVisibility.setKeepVisible({ enabled: keepVisible })
  }
  const timer = window.setInterval(() => session.ticks.push(Date.now()), 1000)

  running = { session, context, stream, timer, onMotion, onVisibility, removeNativeListener }
  startButton.disabled = true
  stopButton.disabled = false
  statusText.textContent = '計測中'
}

async function stop(): Promise<void> {
  if (!running) return
  const { session, context, stream, timer, onMotion, onVisibility, removeNativeListener } = running
  running = null
  window.clearInterval(timer)
  window.removeEventListener('devicemotion', onMotion)
  document.removeEventListener('visibilitychange', onVisibility)
  stream.getTracks().forEach((track) => track.stop())
  await context.close()
  if (session.mode.startsWith('native-fgs')) await ForegroundService.stopForegroundService()
  if (removeNativeListener) {
    await removeNativeListener()
    await webViewVisibility.setKeepVisible({ enabled: false })
  }

  save(session)
  show(session)
  startButton.disabled = false
  stopButton.disabled = true
  statusText.textContent = '停止中'
}

function save(session: Session): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(session))
}

function load(): Session | null {
  const saved = localStorage.getItem(STORAGE_KEY)
  return saved ? (JSON.parse(saved) as Session) : null
}

function show(session: Session): void {
  summaryText.textContent = formatSummary(summarize(session))
}

element('copy').addEventListener('click', () => {
  void navigator.clipboard.writeText(summaryText.textContent ?? '')
})
element('copy-raw').addEventListener('click', () => {
  void navigator.clipboard.writeText(localStorage.getItem(STORAGE_KEY) ?? '')
})
element('clear').addEventListener('click', () => {
  localStorage.removeItem(STORAGE_KEY)
  summaryText.textContent = '（まだない）'
})

// 前回の記録があれば、要約を出す（途中でアプリが落ちた場合も、10秒ごとの保存までは残っている）
const previous = load()
if (previous) show(previous)
