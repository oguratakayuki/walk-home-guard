/**
 * 合成データ（シナリオ）を作る。
 *
 * 実機なしで、しかも毎回同じ結果で、検知の流れを試すためのデータ。
 * 「普通に歩く → 急に走り出す＋叫び声」のような区間（Segment）を並べると、
 * 音の波形・加速度とジャイロの値・異常の区間の正解ラベルが一式で作られる。
 *
 * 本物の音や歩き方を精密に再現するものではない。特徴量（音の大きさ・高さの偏り、揺れの大きさ・
 * 歩行のリズム）が、想定どおりの向きに変わることを確かめるための、単純なモデルにしている。
 * 実際のデータでの確認は、記録モード（M3）で集めたデータで行う。
 */
import { createGaussian, createRng } from '../core/random.ts'
import type { MotionSample, Vec3 } from '../core/signals.ts'
import type { Label, Recording } from './SensorSource.ts'

/** 体の動き：止まっている／歩く／走る */
export type Gait = 'still' | 'walk' | 'run'

/** 周りの音：静か／街の雑音（車の走行音のような低い音）／叫び声／クラクション */
export type Sound = 'quiet' | 'street' | 'scream' | 'horn'

export interface Segment {
  durationSec: number
  gait: Gait
  sound: Sound
  /** 異常の区間なら、そのラベル名。続く区間に同じ名前を付けると、1つのラベルにまとめる */
  label?: string
}

export interface SyntheticOptions {
  /** 乱数の種。同じ種なら、同じデータになる */
  seed?: number
  /** 音のサンプリング周波数（Hz）。スマホのマイクに合わせて 48000 を既定にする */
  sampleRate?: number
  /** 加速度センサーの周波数（Hz）。Android の Chrome は約 60Hz */
  motionRateHz?: number
}

/**
 * 用意しておくシナリオ。最初の 60秒はキャリブレーション（普段の状態を覚える時間）に使う想定で、
 * どのシナリオも 60秒以上の「普通に歩く」から始める。
 */
export const SCENARIOS = {
  /** 普通に歩くだけ。警戒レベルが上がってはいけない（誤検知の確認） */
  normalWalk: [{ durationSec: 90, gait: 'walk', sound: 'street' }],
  /** 急に走り出し、叫び声が上がる。Lv.2 まで上がってほしい（検知の確認） */
  suddenRunAndScream: [
    { durationSec: 70, gait: 'walk', sound: 'street' },
    { durationSec: 4, gait: 'run', sound: 'scream', label: 'runAndScream' },
    { durationSec: 16, gait: 'run', sound: 'street', label: 'runAndScream' },
  ],
  /** 歩いている途中で、近くでクラクションが鳴る。音だけの変化なので Lv.2 にはならないでほしい */
  hornWhileWalking: [
    { durationSec: 70, gait: 'walk', sound: 'street' },
    { durationSec: 2, gait: 'walk', sound: 'horn' },
    { durationSec: 18, gait: 'walk', sound: 'street' },
  ],
  /** 静かに走り出す（ジョギング・信号に間に合うよう走る）。動きだけの変化なので Lv.2 にはならないでほしい */
  quietRun: [
    { durationSec: 70, gait: 'walk', sound: 'street' },
    { durationSec: 20, gait: 'run', sound: 'street' },
  ],
} satisfies Record<string, Segment[]>
// `satisfies` は「この型に合っているか」を確かめるだけで、値の型を広げない。
// そのため、keyof typeof SCENARIOS が 'normalWalk' | 'suddenRunAndScream' | ... のまま残る

export type ScenarioName = keyof typeof SCENARIOS

/** 用意したシナリオから Recording を作る */
export function synthesizeScenario(name: ScenarioName, options: SyntheticOptions = {}): Recording {
  return synthesize(SCENARIOS[name], options)
}

/** 区間の並びから、音・動き・ラベルを作る */
export function synthesize(segments: Segment[], options: SyntheticOptions = {}): Recording {
  const sampleRate = options.sampleRate ?? 48000
  const motionRateHz = options.motionRateHz ?? 60
  const rng = createRng(options.seed ?? 1)
  const gaussian = createGaussian(rng)

  const durationSec = segments.reduce((sum, segment) => sum + segment.durationSec, 0)
  const audio = new Float32Array(Math.round(durationSec * sampleRate))
  const motion: MotionSample[] = []

  // 歩行の位相は、区間をまたいでも途切れないように通しで持つ（急に位相が飛ぶと、ありえない加速度になる）
  let gaitPhase = 0
  let startSec = 0
  for (const segment of segments) {
    const endSec = startSec + segment.durationSec
    fillAudio(audio, sampleRate, startSec, endSec, segment.sound, gaussian)

    const gait = GAIT_PARAMS[segment.gait]
    const first = Math.ceil(startSec * motionRateHz)
    for (let i = first; i / motionRateHz < endSec; i++) {
      gaitPhase += (2 * Math.PI * gait.stepHz) / motionRateHz
      motion.push(motionSample(i / motionRateHz, gaitPhase, gait, gaussian))
    }
    startSec = endSec
  }

  return { durationSec, sampleRate, audio, motion, labels: collectLabels(segments) }
}

// ---- 動き ----

interface GaitParams {
  /** 1秒あたりの歩数（歩行のリズム） */
  stepHz: number
  /** 上下の揺れの大きさ（m/s²） */
  bounce: number
  /** 左右の揺れの大きさ（m/s²）。左右の足で1往復するので、歩数の半分の周期になる */
  sway: number
  /** 回転の揺れの大きさ（度/秒） */
  turn: number
  /** 加速度の雑音の標準偏差（m/s²） */
  accelNoise: number
  /** 回転の雑音の標準偏差（度/秒） */
  rotationNoise: number
}

const GAIT_PARAMS: Record<Gait, GaitParams> = {
  still: { stepHz: 0, bounce: 0, sway: 0, turn: 0, accelNoise: 0.05, rotationNoise: 0.5 },
  walk: { stepHz: 1.8, bounce: 2, sway: 0.7, turn: 15, accelNoise: 0.3, rotationNoise: 3 },
  run: { stepHz: 2.8, bounce: 7, sway: 2, turn: 50, accelNoise: 1, rotationNoise: 10 },
}

/** 重力加速度（m/s²） */
const G = 9.81
/** スマホを手に持って画面を見ている傾き（画面が水平から 60° 起きている）。重力は y と z に分かれる */
const HOLD_ANGLE_RAD = (60 * Math.PI) / 180
const GRAVITY: Vec3 = { x: 0, y: G * Math.sin(HOLD_ANGLE_RAD), z: G * Math.cos(HOLD_ANGLE_RAD) }

function motionSample(t: number, phase: number, gait: GaitParams, gaussian: () => number): MotionSample {
  // 上下の揺れは、重力と同じ向きに足す。左右の揺れは x 方向に、歩数の半分の周期で足す
  const bounce = gait.bounce * Math.sin(phase)
  const sway = gait.sway * Math.sin(phase / 2)
  const up = { y: Math.sin(HOLD_ANGLE_RAD), z: Math.cos(HOLD_ANGLE_RAD) }
  return {
    t,
    accel: {
      x: sway + gait.accelNoise * gaussian(),
      y: GRAVITY.y + bounce * up.y + gait.accelNoise * gaussian(),
      z: GRAVITY.z + bounce * up.z + gait.accelNoise * gaussian(),
    },
    rotationRate: {
      x: gait.rotationNoise * gaussian(),
      y: gait.rotationNoise * gaussian(),
      // 歩くと、体の向きが左右に小さく振れる（鉛直の軸まわりの回転）
      z: gait.turn * Math.sin(phase / 2) + gait.rotationNoise * gaussian(),
    },
  }
}

// ---- 音 ----

/** 街の雑音の音の大きさ（RMS）。おおよそ -34 dBFS */
const STREET_RMS = 0.02
/**
 * 叫び声・クラクションの振幅。どちらも RMS が街の雑音の 15〜20 倍（約 +24dB）になるようにする。
 * 実際には、近くの叫び声やクラクション（100dB 前後）と街の雑音（60〜70dB）の差は 30dB 以上ある
 */
const SCREAM_AMPLITUDE = 0.4
const HORN_AMPLITUDE = 0.35
/** マイク自体の雑音（RMS） */
const FLOOR_RMS = 0.002

function fillAudio(
  audio: Float32Array,
  sampleRate: number,
  startSec: number,
  endSec: number,
  sound: Sound,
  gaussian: () => number,
): void {
  const first = Math.round(startSec * sampleRate)
  const last = Math.min(Math.round(endSec * sampleRate), audio.length)

  // 街の雑音は、白色雑音を低域通過フィルタ（1次）に通して、低い音に偏らせる（車の走行音のイメージ）。
  // y[n] = a·y[n-1] + (1-a)·w[n]。a が 1 に近いほど低い音だけが残る（遮断周波数 約300Hz）
  const a = Math.exp((-2 * Math.PI * 300) / sampleRate)
  // フィルタを通すと分散が (1-a)/(1+a) 倍に小さくなるので、通したあとの RMS が STREET_RMS になるよう入力を大きくする
  const inputScale = STREET_RMS * Math.sqrt((1 + a) / (1 - a))
  let lowpassed = 0
  let tonePhase = 0

  for (let n = first; n < last; n++) {
    const t = n / sampleRate
    let value = FLOOR_RMS * gaussian()
    if (sound !== 'quiet') {
      lowpassed = a * lowpassed + (1 - a) * inputScale * gaussian()
      value += lowpassed
    }
    if (sound === 'scream') {
      // 叫び声：基本周波数 約900Hz の声に、6Hz の揺れ（ビブラート）を付け、倍音（2〜5倍）を重ねる。
      // 位相は周波数を少しずつ積み上げて求める（周波数が変わっても波形が途切れないように）
      const f0 = 900 + 40 * Math.sin(2 * Math.PI * 6 * t)
      tonePhase += (2 * Math.PI * f0) / sampleRate
      let voice = 0
      for (let k = 1; k <= 5; k++) voice += Math.sin(k * tonePhase) / k
      value += SCREAM_AMPLITUDE * voice * envelope(t - startSec, endSec - startSec)
    } else if (sound === 'horn') {
      // クラクション：大きいが、低めの2つの音（約440Hz と 554Hz）の和音
      const horn = Math.sin(2 * Math.PI * 440 * t) + Math.sin(2 * Math.PI * 554 * t)
      value += HORN_AMPLITUDE * horn * envelope(t - startSec, endSec - startSec)
    }
    // マイクの値は -1〜1 に収まるので、はみ出た分は切る（実際のマイクの音割れと同じ）
    audio[n] = Math.max(-1, Math.min(1, value))
  }
}

/** 音の出だしと終わりを 20ms かけて滑らかにする（急に始まると、ありえない「プツッ」という音が入る） */
function envelope(elapsed: number, duration: number): number {
  const fade = 0.02
  return Math.min(1, elapsed / fade, (duration - elapsed) / fade)
}

// ---- ラベル ----

/** 同じ label が続く区間を、1つのラベルにまとめる */
function collectLabels(segments: Segment[]): Label[] {
  const labels: Label[] = []
  let startSec = 0
  for (const segment of segments) {
    const endSec = startSec + segment.durationSec
    const previous = labels.at(-1) // 配列の最後の要素。Ruby の labels.last
    if (segment.label && previous?.name === segment.label && previous.endSec === startSec) {
      previous.endSec = endSec
    } else if (segment.label) {
      labels.push({ name: segment.label, startSec, endSec })
    }
    startSec = endSec
  }
  return labels
}
