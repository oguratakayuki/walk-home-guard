/**
 * 検知のパイプライン。音と動きのサンプルを受け取り、0.5秒ごとに「特徴量 → 異常スコア → 警戒レベル」までを求める。
 *
 * ```
 * pushAudio(samples) ─▶ 音の特徴量（0.5秒ごと）─┐
 *                                                ├─▶ 待ち合わせ ─▶ 特徴ベクトル ─▶ 異常スコア ─▶ 警戒レベル
 * pushMotion(sample) ─▶ 動きの特徴量（0.5秒ごと）┘
 * pushSpeed(sample)  ─▶ 移動手段（歩きか乗り物か）の判定にだけ使う
 * pushHandling(s)   ─▶ スマホを操作中か（#103）。記録・解析ビューに残す。Lv.2 の判定は、既定では変わらない（#113）
 *
 * 今の動き（motionActivity.ts）・移動手段（transport.ts）から、警戒レベルを上げてよいか（risePolicy.ts）を決めて、
 * 警戒レベルに渡す（ADR-006）。その間で、大きな揺れを、回転のくり返しと速さで見直す（activityReview.ts、#120）。
 * ```
 *
 * 音と動きの特徴量は、別々の呼び出しで出来上がる（音は 1024 サンプルごと、動きは約17ms ごとに届く）。
 * そこで、同じ時刻の両方がそろうまで待ち合わせてから、1本の特徴ベクトルにする。
 *
 * 入力の種類（マイク・録音の再生・合成データ）は知らない。SensorSource とつなぐのは
 * src/sensors/detect.ts の役目（core はブラウザの API にも sensors にも依存しない決まり）。
 * 処理の流れは docs/03-processing-flow.md の 2。
 */
import { type ActivityReviewOptions, reviewActivity } from './activityReview.ts'
import { type AlertOptions, AlertLevelMachine, type AlertState } from './alertLevel.ts'
import { type AnomalyOptions, type AnomalyResult, AnomalyScorer } from './anomaly.ts'
import { type AudioFeatureOptions, type AudioFeatures, AudioFeatureExtractor } from './audioFeatures.ts'
import { type HandlingOptions, type HandlingSample, HandlingTracker } from './handling.ts'
import { FEATURE_GROUPS, FEATURES, featureVector, UPPER_ONLY, VARIANCE_FLOOR } from './featureVector.ts'
import { type Activity, isOnFoot, type MotionActivityOptions, MotionActivityTracker } from './motionActivity.ts'
import { type MotionFeatureOptions, type MotionFeatures, MotionFeatureExtractor } from './motionFeatures.ts'
import { type PlacementOptions, PlacementTracker } from './placement.ts'
import { RisePolicy, type RisePolicyOptions } from './risePolicy.ts'
import { type TransportOptions, type TransportState, TransportTracker } from './transport.ts'
import type { MotionSample, SpeedSample } from './signals.ts'

export interface PipelineOptions {
  audio?: AudioFeatureOptions
  motion?: MotionFeatureOptions
  /** 分散の下限・まとまり・上側だけを見るかは、featureVector.ts の決まりを使う。それ以外を変えたいときに渡す */
  anomaly?: Omit<AnomalyOptions, 'varianceFloor' | 'groups' | 'upperOnly'>
  alert?: AlertOptions
  motionActivity?: MotionActivityOptions
  transport?: TransportOptions
  rise?: RisePolicyOptions
  review?: ActivityReviewOptions
  handling?: HandlingOptions
  placement?: PlacementOptions
  /**
   * 片方だけが届いて、待ち合わせを待っている特徴量の上限（件数）。既定 20（0.5秒ごとなら 10秒分）。
   * 片方の入力が止まったときに、待ちが増え続けないようにする
   */
  maxPending?: number
}

/** 0.5秒ごとの判定の結果。画面・ログ・解析ビューは、これを受け取る */
export interface PipelineTick {
  t: number
  audio: AudioFeatures
  motion: MotionFeatures
  /** 特徴ベクトル（featureVector.ts の FEATURES の順） */
  x: number[]
  /** 今の動き（歩く・小さな揺れ など。#56）。大きな揺れを、回転のくり返しと速さで見直したあと（#120） */
  activity: Activity
  /** ①（motionActivity.ts）の結果そのもの。見直す前。②（移動手段）はこちらを使う */
  rawActivity: Activity
  /** 移動手段（歩き・乗り物・分からない。#82・ADR-006） */
  transport: TransportState
  /** 机などに置いてあるか（#147）。置いてある間は、上げない・普段の状態を覚えない */
  placed: boolean
  anomaly: AnomalyResult
  alert: AlertState
}

/** 判定の周期（秒）。音・動きの特徴量の周期と同じにする */
const BLOCK_SEC = 0.5

export class DetectionPipeline {
  /** 音のサンプリング周波数（Hz）。届いた音のかたまりと合っているかを、つなぐ側で確かめるのに使う */
  readonly sampleRate: number
  private readonly audioExtractor: AudioFeatureExtractor
  private readonly motionExtractor: MotionFeatureExtractor
  private readonly scorer: AnomalyScorer
  private readonly machine: AlertLevelMachine
  private readonly motionActivity: MotionActivityTracker
  private readonly transport: TransportTracker
  private readonly risePolicy: RisePolicy
  private readonly reviewOptions: ActivityReviewOptions
  private readonly handling: HandlingTracker
  private readonly placement: PlacementTracker
  private readonly maxPending: number

  /**
   * 待ち合わせ中の特徴量。キーは「0.5秒の何個目か」（整数）。
   * 時刻の小数（2.5 など）をそのままキーにすると、計算の誤差で 2.5000000001 になったときに
   * 待ち合わせられないので、整数に丸める。Map は Ruby の Hash と同じく、入れた順を覚えている
   */
  private readonly pendingAudio = new Map<number, AudioFeatures>()
  private readonly pendingMotion = new Map<number, MotionFeatures>()

  /**
   * @param sampleRate 音のサンプリング周波数（Hz）。マイクなら AudioContext.sampleRate、録音なら WAV の値
   */
  constructor(sampleRate: number, options: PipelineOptions = {}) {
    this.sampleRate = sampleRate
    const blockSec = { blockSec: BLOCK_SEC }
    // `{ ...a, ...b }` は、a に b を上書きした新しいオブジェクト。Ruby の a.merge(b)
    this.audioExtractor = new AudioFeatureExtractor(sampleRate, { ...options.audio, ...blockSec })
    this.motionExtractor = new MotionFeatureExtractor({ ...options.motion, ...blockSec })
    this.scorer = new AnomalyScorer(FEATURES.length, {
      ...options.anomaly,
      varianceFloor: VARIANCE_FLOOR,
      groups: FEATURE_GROUPS,
      upperOnly: UPPER_ONLY,
    })
    this.machine = new AlertLevelMachine(options.alert)
    this.motionActivity = new MotionActivityTracker(options.motionActivity)
    this.transport = new TransportTracker(options.transport)
    this.risePolicy = new RisePolicy(options.rise)
    this.reviewOptions = options.review ?? {}
    this.handling = new HandlingTracker(options.handling)
    this.placement = new PlacementTracker(options.placement)
    this.maxPending = options.maxPending ?? 20
  }

  /** 音のサンプルを渡す。この呼び出しで出来上がった判定の結果を、古い順に返す（0件のことが多い） */
  pushAudio(samples: Float32Array): PipelineTick[] {
    return this.audioExtractor.push(samples).flatMap((f) => this.arrive(this.pendingAudio, f))
  }

  /**
   * 求め済みの音の特徴量（0.5秒分）を渡す。返すものは pushAudio と同じ。
   * 記録モード（#21）は生の音を残さず特徴量だけを残すので、その記録を再生するときに使う
   */
  pushAudioFeatures(features: AudioFeatures): PipelineTick[] {
    return this.arrive(this.pendingAudio, features)
  }

  /** 動きのサンプル（加速度・ジャイロ1回分）を渡す。返すものは pushAudio と同じ */
  pushMotion(sample: MotionSample): PipelineTick[] {
    return this.motionExtractor.push(sample).flatMap((f) => this.arrive(this.pendingMotion, f))
  }

  /**
   * 移動の速さ（GPS）を渡す。乗り物の中かどうかの判定にだけ使う（#82）。判定の結果は返さない
   * （次の pushAudio・pushMotion の判定から効く）
   */
  pushSpeed(sample: SpeedSample): void {
    this.transport.pushSpeed(sample)
  }

  /**
   * スマホの操作の知らせ（画面へのタッチ・このアプリが前に出た・裏に回った。#103）を渡す。判定の結果は返さない
   * （次の判定から効く）
   */
  pushHandling(sample: HandlingSample): void {
    this.handling.push(sample)
  }

  /** 「誤検知なので解除」を押した。警戒レベルの状態機械にそのまま渡す */
  dismiss(t: number): AlertState {
    return this.machine.dismiss(t)
  }

  /**
   * 片方の特徴量が届いた。もう片方がそろっていれば判定して、結果を1件の配列で返す。
   * そろっていなければ待ちに入れて、空の配列を返す（flatMap で消える）
   */
  private arrive<F extends { t: number }>(mine: Map<number, F>, features: F): PipelineTick[] {
    const key = Math.round(features.t / BLOCK_SEC)
    mine.set(key, features)
    const audio = this.pendingAudio.get(key)
    const motion = this.pendingMotion.get(key)
    if (!audio || !motion) {
      trimOldest(mine, this.maxPending)
      return []
    }
    // そろった時刻と、それより古い待ちを捨てる。古い待ちは、もう片方が来ない時刻のもの
    // （動きは窓がたまる最初の 2秒は出ないので、その間の音の特徴量など）
    dropUpTo(this.pendingAudio, key)
    dropUpTo(this.pendingMotion, key)

    const x = featureVector(audio, motion)
    // ① 体の動き → ② 移動手段 → ①の見直し → 上げてよいか（警戒の方針）の順に決める（ADR-006）
    const rawActivity = this.motionActivity.push(motion)
    const transport = this.transport.push(motion.t, rawActivity)
    // 大きな揺れだが、腕を振って歩く速さで進んでいれば「歩く」（#120）。②には渡さない（②の速さで見直すため）
    const reviewed = reviewActivity(rawActivity, motion, transport, this.reviewOptions)
    // 置いてある間の「歩く・走る」は、リズムの探し方が雑音を拾ったもの。「揺れない」にする（#147）。
    // こうしないと、机の上で普段の状態を覚え、直近 2分に歩いたことにもなる
    const placed = this.placement.push(motion)
    const activity: Activity = placed && isOnFoot(reviewed) ? 'still' : reviewed
    // 「普段の状態」は、歩いている間だけ覚える（走る・止まる・乗り物の中は覚えない。#56）。手に持って腕を振る歩きも覚える
    const anomaly = this.scorer.push(audio.t, x, activity === 'walk')
    // 大きな揺れを「歩く」に見直したら、その動きの外れは腕振りで説明できる。Lv.2 の「動き」に数えない（#102）
    const motionExplained = rawActivity === 'largeShake' && activity === 'walk'
    // 上げてよいかの結果は alert.gated に残る
    // 置いてある間は上げない（#147）。警戒の方針の記憶（直近に歩いたか）は、置いてある間も進める
    const mayRise = this.risePolicy.push(motion.t, activity, transport) && !placed
    const alert = this.machine.push(anomaly, mayRise, this.handling.isHandling(audio.t), motionExplained)
    return [{ t: audio.t, audio, motion, x, activity, rawActivity, transport, placed, anomaly, alert }]
  }
}

/** キーが key 以下のものを消す。Ruby の hash.reject! { |k, _| k <= key } */
function dropUpTo<V>(map: Map<number, V>, key: number): void {
  for (const k of map.keys()) if (k <= key) map.delete(k)
}

/** 件数が上限を超えたら、古いもの（先に入れたもの）から消す */
function trimOldest<V>(map: Map<number, V>, max: number): void {
  for (const k of map.keys()) {
    if (map.size <= max) return
    map.delete(k)
  }
}
