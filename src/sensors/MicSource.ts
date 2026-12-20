/**
 * 実機のマイクを SensorSource として使う（#14）。音のかたまり（AudioChunk）を、共通の時計の時刻つきで流す。
 *
 * 1. getUserMedia で、ブラウザによる音の自動加工（自動の音量調整・雑音除去・エコー除去）をオフにする。
 *    オンのままだと、叫び声が小さくされ、特徴量がゆがむ（リスク R1、#28）。実際にオフになったかは
 *    track.getSettings() で確かめ、info に残す（機種によっては、オフにしても効くことがある）
 * 2. AudioContext を 48kHz で作る。パイプラインを先に作れるよう、周波数を決めておく（マイクが違う周波数なら、ブラウザが変換する）
 * 3. AudioWorklet（public/audio/capture-processor.js）が 1024 サンプルずつ送ってくる。かたまりの時刻は
 *    AudioContext の時計なので、getOutputTimestamp() で画面側の時計（performance.now()）に直してから、
 *    計測開始からの秒にする
 * 4. AudioContext が止められたら（suspended など）、自動で再開する。#25 の実機の試験で、画面が見えている間に
 *    1回止められ、音が 4.6秒途切れた（ADR-004）。途切れた分は detect の AudioAligner が無音で埋める
 * 5. マイクの許可を得たら、onPermitted を呼ぶ。DeviceSource が、画面を消しても計測を続ける仕組み（keepAlive.ts）を
 *    ここで始める（Android は、マイクの許可のあとでないと、マイクを使うフォアグラウンドサービスを始めさせない）
 */
import type { SensorListener, SensorSource } from './SensorSource.ts'

/** getSettings() が返す、自動の加工の設定の値 */
export type SettingValue = boolean | string | undefined

/** 実機のマイクの状態。画面（解析ビュー・見守り画面）で、設定が効いているかを確かめるのに使う */
export interface MicInfo {
  sampleRate: number
  /**
   * track.getSettings() の値。false ならオフになっている。undefined はブラウザが答えない（不明）。
   * エコー除去は、新しいブラウザでは 'all'・'remote-only' のような文字列で答えることもある（どれもオンの意味）
   */
  autoGainControl: SettingValue
  noiseSuppression: SettingValue
  echoCancellation: SettingValue
  /** AudioContext を自動で再開した回数 */
  resumeCount: number
}

/** AudioWorklet から届くメッセージ */
interface CaptureMessage {
  contextTime: number
  samples: Float32Array
}

export class MicSource implements SensorSource {
  readonly name = 'mic'
  readonly sampleRate: number
  info: MicInfo | null = null
  private context: AudioContext | null = null
  private stream: MediaStream | null = null
  private finish: (() => void) | null = null
  private readonly onPermitted: () => Promise<void>

  /** @param onPermitted マイクの許可を得た直後に呼ぶ（既定は何もしない） */
  constructor(sampleRate = 48000, onPermitted: () => Promise<void> = async () => {}) {
    this.sampleRate = sampleRate
    this.onPermitted = onPermitted
  }

  /**
   * @param startedAtMs 計測を始めた時刻（performance.now() の値）。動きと同じ時計にそろえるため、
   *   DeviceSource から渡す。単独で使うときは、呼んだ時刻
   */
  async start(listener: SensorListener, startedAtMs = performance.now()): Promise<void> {
    // AudioContext は、ボタンを押した直後（await の前）に作る。ブラウザは、操作の直後でないと音を始めさせないため
    const context = new AudioContext({ sampleRate: this.sampleRate })
    this.context = context
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { autoGainControl: false, noiseSuppression: false, echoCancellation: false },
    })
    this.stream = stream
    await this.onPermitted()
    // getAudioTracks()[0] は、マイクの音の流れ。getSettings() は、実際に使われている設定を返す
    const settings = stream.getAudioTracks()[0]?.getSettings() ?? {}
    this.info = {
      sampleRate: context.sampleRate,
      autoGainControl: settings.autoGainControl,
      noiseSuppression: settings.noiseSuppression,
      echoCancellation: settings.echoCancellation,
      resumeCount: 0,
    }

    // import.meta.env.BASE_URL は、公開先の先頭のパス（GitHub Pages では /walk-home-guard/ になる。#18）
    await context.audioWorklet.addModule(`${import.meta.env.BASE_URL}audio/capture-processor.js`)
    const worklet = new AudioWorkletNode(context, 'capture-processor')
    worklet.port.onmessage = (event: MessageEvent<CaptureMessage>) => {
      listener({
        kind: 'audio',
        t: this.toSeconds(event.data.contextTime, startedAtMs),
        sampleRate: context.sampleRate,
        samples: event.data.samples,
      })
    }
    // 止められたら、自動で再開する。'interrupted' は型にない状態もあるので、文字列で比べる
    context.onstatechange = () => {
      const state: string = context.state
      if (this.context === context && state !== 'running' && state !== 'closed') {
        if (this.info) this.info.resumeCount += 1
        context.resume().catch(() => {
          // 再開できなければ、音が届かなくなる。detect の HealthMonitor が「音が止まった」と知らせる
        })
      }
    }

    // 出力先につながっていないと、処理が呼ばれないブラウザがある。音は出さないよう、音量 0 を挟む（#25 と同じ）
    const mute = context.createGain()
    mute.gain.value = 0
    context.createMediaStreamSource(stream).connect(worklet).connect(mute).connect(context.destination)
    if (context.state !== 'running') await context.resume()

    // stop() が呼ばれるまで待つ。new Promise の resolve を覚えておき、stop() で呼ぶ
    await new Promise<void>((resolve) => {
      this.finish = resolve
    })
  }

  stop(): void {
    const context = this.context
    this.context = null
    this.stream?.getTracks().forEach((track) => track.stop())
    this.stream = null
    void context?.close()
    this.finish?.()
    this.finish = null
  }

  /**
   * AudioContext の時計の時刻（秒）を、計測開始からの秒に直す。
   * getOutputTimestamp() は、AudioContext の時計と performance.now() の、同じ瞬間の値の組を返す。
   * まだ音の出力が始まっていない（値が 0）ときは、届いた時刻からかたまりの長さを引いて代わりにする
   */
  private toSeconds(contextTime: number, startedAtMs: number): number {
    const stamp = this.context?.getOutputTimestamp()
    if (stamp?.contextTime && stamp.performanceTime) {
      const performanceMs = stamp.performanceTime + (contextTime - stamp.contextTime) * 1000
      return (performanceMs - startedAtMs) / 1000
    }
    return (performance.now() - startedAtMs) / 1000 - 1024 / this.sampleRate
  }
}
