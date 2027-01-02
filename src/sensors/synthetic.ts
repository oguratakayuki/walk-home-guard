/**
 * 合成データ（シナリオ）を作る。
 *
 * 実機なしで、しかも毎回同じ結果で、検知の流れを試すためのデータ。
 * 「普通に歩く → 急に走り出す＋叫び声」のような区間（Segment）を並べると、
 * 音の波形・加速度とジャイロの値・異常の区間の正解ラベルが一式で作られる。
 *
 * 本物の音や歩き方を精密に再現するものではない。特徴量（音の大きさ・高さの偏り、揺れの大きさ・
 * 歩行のリズム）が、想定どおりの向きに変わることを確かめるための、単純なモデルにしている。
 * 実際のデータでの確認は、記録モード（M4）で集めたデータで行う。
 */
import { createGaussian, createRng } from '../core/random.ts'
import type { MotionSample, SpeedSample, Vec3 } from '../core/signals.ts'
import type { Label, Recording } from './SensorSource.ts'

/**
 * 体の動き：止まっている／歩く／走る／電車に乗っている／バスに乗っている／もみ合う（つかまれて振りほどく）／
 * スマホを手に持って立つ（手の震えで、止まっているより揺れる。#82）／
 * スマホをポケット・バッグに入れて歩く（左右の足で揺れ方が違い、揺れも回転も大きい。#83）／
 * スマホを手に持って、腕を振って歩く（腕の振りの揺れで 1歩ごとの揺れが埋もれ、回転が 2歩ごとにくり返す。#120）。
 * 電車・バス・もみ合い・手に持って立つは、歩行のリズムがない動き。#56（歩いている間だけ警戒する）で、見分けられるかを確かめる
 */
export type Gait = 'still' | 'desk' | 'walk' | 'run' | 'pocketWalk' | 'swingWalk' | 'train' | 'bus' | 'struggle' | 'handheld'

/**
 * 周りの音：静か／街の雑音（車の走行音のような低い音）／叫び声／クラクション／
 * 車内の走行音（街の雑音より大きく、低い）／車内放送（走行音に、低めの声が重なる）
 */
export type Sound = 'quiet' | 'street' | 'scream' | 'horn' | 'rumble' | 'announcement'

export interface Segment {
  durationSec: number
  gait: Gait
  sound: Sound
  /** 異常の区間なら、そのラベル名。続く区間に同じ名前を付けると、1つのラベルにまとめる */
  label?: string
  /**
   * 乗り物の加速（正）・減速（負）の大きさ（m/s²）。電車・バスの発車とブレーキ。既定 0。
   * 電車の発車・ブレーキは 0.5〜1 m/s² くらい
   */
  longitudinal?: number
  /**
   * 移動の速さ（km/h）。指定した区間だけ、1秒ごとに速さを入れる（GPS。#82）。
   * どの区間にも指定しなければ、速さのない（位置が取れない）データになる
   */
  speedKmh?: number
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
  /** 信号で 40秒立ち止まり、また歩く。止まっただけで上がってはいけない（#56） */
  stopAtSignal: [
    { durationSec: 70, gait: 'walk', sound: 'street' },
    { durationSec: 40, gait: 'still', sound: 'street' },
    { durationSec: 30, gait: 'walk', sound: 'street' },
  ],
  /** 駅で 4分待ってから歩き出す。歩き出したときに上がってはいけない（「普段」が立ち止まりに寄らない。#56） */
  longWaitThenWalk: [
    { durationSec: 70, gait: 'walk', sound: 'street' },
    { durationSec: 240, gait: 'still', sound: 'street' },
    { durationSec: 40, gait: 'walk', sound: 'street' },
  ],
  /**
   * 駅まで歩き、ホームで待って電車に乗る。発車・車内放送・ブレーキのあと、降りて歩く。
   * 乗っている間は上がってはいけない（#56）
   */
  trainRide: [
    { durationSec: 70, gait: 'walk', sound: 'street' },
    { durationSec: 40, gait: 'still', sound: 'street' },
    { durationSec: 20, gait: 'train', sound: 'rumble', longitudinal: 0.8 },
    { durationSec: 60, gait: 'train', sound: 'rumble' },
    { durationSec: 8, gait: 'train', sound: 'announcement' },
    { durationSec: 40, gait: 'train', sound: 'rumble' },
    { durationSec: 15, gait: 'train', sound: 'rumble', longitudinal: -1 },
    { durationSec: 30, gait: 'walk', sound: 'street' },
  ],
  /** バス停で待ってバスに乗る。段差・曲がり角・停留所での停車のあと、降りて歩く。乗っている間は上がってはいけない（#56） */
  busRide: [
    { durationSec: 70, gait: 'walk', sound: 'street' },
    { durationSec: 30, gait: 'still', sound: 'street' },
    { durationSec: 15, gait: 'bus', sound: 'rumble', longitudinal: 1 },
    { durationSec: 60, gait: 'bus', sound: 'rumble' },
    { durationSec: 10, gait: 'bus', sound: 'rumble', longitudinal: -1.2 },
    { durationSec: 20, gait: 'still', sound: 'rumble' },
    { durationSec: 15, gait: 'bus', sound: 'rumble', longitudinal: 1 },
    { durationSec: 60, gait: 'bus', sound: 'rumble' },
    { durationSec: 30, gait: 'walk', sound: 'street' },
  ],
  /**
   * バス停まで歩き、スマホを手に持って 2分待ってからバスに乗る。停留所で止まり、降りる停留所で止まってから歩く。速さ（GPS）つき（#82）。
   * 実機では、バス待ちの手の震えが「小さな揺れ」と同じ大きさになり、乗り物の中と誤った。
   * 速さがあれば、待っている間は乗り物の中にならず、乗っている間は上がらないでほしい
   */
  busWaitAndRide: [
    { durationSec: 70, gait: 'walk', sound: 'street', speedKmh: 5 },
    { durationSec: 120, gait: 'handheld', sound: 'street', speedKmh: 0 },
    { durationSec: 15, gait: 'bus', sound: 'rumble', longitudinal: 1, speedKmh: 20 },
    { durationSec: 60, gait: 'bus', sound: 'rumble', speedKmh: 35 },
    { durationSec: 10, gait: 'bus', sound: 'rumble', longitudinal: -1.2, speedKmh: 15 },
    { durationSec: 20, gait: 'still', sound: 'rumble', speedKmh: 0 },
    { durationSec: 15, gait: 'bus', sound: 'rumble', longitudinal: 1, speedKmh: 20 },
    { durationSec: 60, gait: 'bus', sound: 'rumble', speedKmh: 35 },
    { durationSec: 10, gait: 'bus', sound: 'rumble', longitudinal: -1.2, speedKmh: 10 },
    { durationSec: 8, gait: 'still', sound: 'rumble', speedKmh: 0 }, // 降りる停留所で止まり、ドアまで
    { durationSec: 40, gait: 'walk', sound: 'street', speedKmh: 4 },
  ],
  /**
   * 手に持って歩き、ポケットに入れて歩き、また手に持ち、またポケットに入れる（#91）。
   * ポケットでは揺れ（約 2 → 4 m/s²）・回転（約 10 → 70 度/秒）が大きく変わるので、「普段」に追いつけないと上がり続ける。
   * 初めてポケットに入れたときは Lv.1 が出てよいが、Lv.2 にはならず、覚えたあとの持ち替えでは上がらないでほしい
   */
  switchHolding: [
    { durationSec: 90, gait: 'walk', sound: 'street' },
    { durationSec: 120, gait: 'pocketWalk', sound: 'street' },
    { durationSec: 90, gait: 'walk', sound: 'street' },
    { durationSec: 120, gait: 'pocketWalk', sound: 'street' },
  ],
  /** 信号で立ち止まったところを、つかまれてもみ合い、叫ぶ。そのあと走って逃げる。Lv.2 まで上がってほしい（#56） */
  grabbedAfterStop: [
    { durationSec: 70, gait: 'walk', sound: 'street' },
    { durationSec: 15, gait: 'still', sound: 'street' },
    { durationSec: 6, gait: 'struggle', sound: 'scream', label: 'grabbed' },
    { durationSec: 9, gait: 'run', sound: 'street', label: 'grabbed' },
  ],
  /**
   * 歩いている途中で、スマホを手に持ち、腕を振って歩く。速さ（GPS）つき（#120）。
   * 腕の振りの揺れで歩くリズムが取れず、①は「大きな揺れ」と判定する。回転のくり返しと速さで「歩く」に見直し、
   * Lv.2 にならず、普段の状態として覚えてほしい。持ち方が変わった直後の Lv.1 は出てよい（#91 と同じ）
   */
  swingWalk: [
    { durationSec: 70, gait: 'walk', sound: 'street', speedKmh: 4.5 },
    { durationSec: 120, gait: 'swingWalk', sound: 'street', speedKmh: 4.5 },
  ],
  /**
   * 腕を振って歩き出した 3秒後に、大きな声が 1.5秒（#102。実機 2026-12-23 で、歩き出してスマホを振った直後に大きな音が入った）。
   * 振り始めは、腕振りがまだ普段の状態に入っていないので、動きが外れる。音と重なっても、腕を振って歩いていると見直したら
   * Lv.2 にせず、Lv.1 止まりにしてほしい
   */
  swingWalkThenLoud: [
    { durationSec: 70, gait: 'walk', sound: 'street', speedKmh: 4.5 },
    { durationSec: 3, gait: 'swingWalk', sound: 'street', speedKmh: 4.5 },
    { durationSec: 1.5, gait: 'swingWalk', sound: 'scream', speedKmh: 4.5 },
    { durationSec: 25, gait: 'swingWalk', sound: 'street', speedKmh: 4.5 },
  ],
  /**
   * 歩いている途中に、つかまれてもみ合い、叫ぶ。GPS の速さは、歩く速さのまま残る（速さは遅れて届くため。#120）。
   * 回転は不規則なので、見直しで「歩く」にせず、今までどおり Lv.2 まで上がってほしい
   */
  grabbedWhileWalking: [
    { durationSec: 70, gait: 'walk', sound: 'street', speedKmh: 4.5 },
    { durationSec: 6, gait: 'struggle', sound: 'scream', label: 'grabbed', speedKmh: 4.5 },
    { durationSec: 9, gait: 'run', sound: 'street', label: 'grabbed', speedKmh: 4.5 },
  ],
  /** 立ち止まったところを、声を出さずにもみ合う。音がないので Lv.1 止まりでよいが、見逃してはいけない（#56） */
  silentStruggle: [
    { durationSec: 70, gait: 'walk', sound: 'street' },
    { durationSec: 15, gait: 'still', sound: 'street' },
    { durationSec: 10, gait: 'struggle', sound: 'street', label: 'struggle' },
  ],
  /**
   * 歩いたあと、スマホを机に置く。1分後に物が当たり（2秒の大きな揺れと大きな音）、また静かになる（#147）。
   * 置いてある（静かなまま 30秒）ので、当たっても上げないでほしい。歩いてから 2分以内なので、置いてあると見分けなければ上がる
   */
  deskBump: [
    { durationSec: 70, gait: 'walk', sound: 'street' },
    { durationSec: 60, gait: 'desk', sound: 'street' },
    { durationSec: 2, gait: 'struggle', sound: 'scream', label: 'bump' },
    { durationSec: 30, gait: 'desk', sound: 'street' },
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
  const speed: SpeedSample[] = []

  // 歩行の位相は、区間をまたいでも途切れないように通しで持つ（急に位相が飛ぶと、ありえない加速度になる）
  let gaitPhase = 0
  let startSec = 0
  const irregular = newIrregularState()
  for (const segment of segments) {
    const endSec = startSec + segment.durationSec
    fillAudio(audio, sampleRate, startSec, endSec, segment.sound, gaussian)
    // 速さは 1秒ごと（整数の秒）。乱数を使わない（ほかのシナリオの値を変えないため）
    if (segment.speedKmh !== undefined) {
      for (let t = Math.ceil(startSec); t < endSec; t++) speed.push({ t, speedMps: segment.speedKmh / 3.6 })
    }

    const first = Math.ceil(startSec * motionRateHz)
    for (let i = first; i / motionRateHz < endSec; i++) {
      const t = i / motionRateHz
      if (segment.gait === 'still' || segment.gait === 'desk' || segment.gait === 'walk' || segment.gait === 'run' || segment.gait === 'pocketWalk' || segment.gait === 'swingWalk') {
        const gait = GAIT_PARAMS[segment.gait]
        gaitPhase += (2 * Math.PI * gait.stepHz) / motionRateHz
        motion.push(motionSample(t, gaitPhase, gait, gaussian))
      } else {
        // 歩行のリズムがない動き（乗り物・もみ合い）。歩く・走るの乱数の使い方は変えない（既存のシナリオの値を保つ）
        const params = IRREGULAR_PARAMS[segment.gait]
        motion.push(irregularSample(t, params, segment.longitudinal ?? 0, irregular, motionRateHz, gaussian, rng))
      }
    }
    startSec = endSec
  }

  const recording: Recording = { durationSec, sampleRate, audio, motion, labels: collectLabels(segments) }
  // 速さのないシナリオは、これまでと同じ形のまま（speed を持たない）
  if (speed.length > 0) recording.speed = speed
  return recording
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
  /**
   * 左右の足の揺れの違い（上下の揺れに対する、2歩ぶんの周期の揺れの割合）。既定 0（手に持って歩く）。
   * ポケット・バッグでは、片方の足の側で大きく揺れる。実機（2026-12-22）では、歩行のリズムが半分に見えた
   */
  asymmetry?: number
}

const GAIT_PARAMS: Record<'still' | 'desk' | 'walk' | 'run' | 'pocketWalk' | 'swingWalk', GaitParams> = {
  still: { stepHz: 0, bounce: 0, sway: 0, turn: 0, accelNoise: 0.05, rotationNoise: 0.5 },
  // 机に置いたスマホ（#147）。実機（12/23 19:53）の揺れ 0.005〜0.02 m/s²・回転 0〜0.1 度/秒に合わせた値
  desk: { stepHz: 0, bounce: 0, sway: 0, turn: 0, accelNoise: 0.01, rotationNoise: 0.05 },
  walk: { stepHz: 1.8, bounce: 2, sway: 0.7, turn: 15, accelNoise: 0.3, rotationNoise: 3 },
  run: { stepHz: 2.8, bounce: 7, sway: 2, turn: 50, accelNoise: 1, rotationNoise: 10 },
  // 実機のポケット・バッグの歩行（揺れの中央 4〜5 m/s²・回転 70〜90 度/秒）に合わせた値
  pocketWalk: { stepHz: 1.9, bounce: 4.5, sway: 1.5, turn: 110, accelNoise: 0.6, rotationNoise: 8, asymmetry: 0.7 },
  // 手に持って腕を振る（#120）。腕の振り（2歩で1往復）の揺れが、1歩ごとの揺れより ずっと大きい（bounce × asymmetry = 4.5 m/s²）。
  // 回転も 2歩ごとにくり返す。実機（12/26・12/27）の揺れ 3〜5 m/s²・回転 130〜190 度/秒・リズムなしに合わせた値
  swingWalk: { stepHz: 1.8, bounce: 0.3, sway: 0.5, turn: 220, accelNoise: 0.5, rotationNoise: 10, asymmetry: 15 },
}

/** 重力加速度（m/s²） */
const G = 9.81
/** スマホを手に持って画面を見ている傾き（画面が水平から 60° 起きている）。重力は y と z に分かれる */
const HOLD_ANGLE_RAD = (60 * Math.PI) / 180
const GRAVITY: Vec3 = { x: 0, y: G * Math.sin(HOLD_ANGLE_RAD), z: G * Math.cos(HOLD_ANGLE_RAD) }

function motionSample(t: number, phase: number, gait: GaitParams, gaussian: () => number): MotionSample {
  // 上下の揺れは、重力と同じ向きに足す。左右の揺れは x 方向に、歩数の半分の周期で足す
  // 左右の足の違いは、2歩ぶんの周期（phase / 2）の上下の揺れとして足す
  const bounce = gait.bounce * (Math.sin(phase) + (gait.asymmetry ?? 0) * Math.sin(phase / 2))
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

/**
 * 歩行のリズムがない動き（電車・バス・もみ合い）の大きさ。
 *
 * | 動き     | モデル |
 * |----------|--------|
 * | 電車     | ゆっくりした横揺れ（約0.7Hz）と、細かい振動。発車・ブレーキで前後の加速度がかかる |
 * | バス     | 電車より大きな横揺れと振動。段差の衝撃（ときどき）と、曲がり角での回転 |
 * | もみ合い | 腕ごと振り回される、大きく不規則な加速度と回転（約3Hz までの成分）。リズムはない |
 * | 手に持って立つ | ゆっくりした手の揺れと、細かい震え。実機のバス待ちの揺れ（0.10〜0.32 m/s²・回転 2〜13 度/秒）に合わせた |
 */
interface IrregularParams {
  /** 横揺れの周波数（Hz）と大きさ（m/s²） */
  rockHz: number
  rock: number
  /** 細かい振動の標準偏差（m/s²） */
  vibration: number
  /** 段差の衝撃の、1秒あたりの回数と大きさ（m/s²） */
  bumpRate: number
  bump: number
  /** 曲がり角での回転の大きさ（度/秒）。約20秒周期で左右に曲がる */
  turn: number
  /** 不規則な大きな動き（低域通過した雑音）の大きさ。加速度（m/s²）と回転（度/秒） */
  jolt: number
  joltRotation: number
  /** 回転の雑音の標準偏差（度/秒） */
  rotationNoise: number
}

const IRREGULAR_PARAMS: Record<'train' | 'bus' | 'struggle' | 'handheld', IrregularParams> = {
  train: { rockHz: 0.7, rock: 0.3, vibration: 0.15, bumpRate: 0, bump: 0, turn: 2, jolt: 0, joltRotation: 0, rotationNoise: 1 },
  bus: { rockHz: 0.5, rock: 0.5, vibration: 0.3, bumpRate: 0.3, bump: 3, turn: 10, jolt: 0, joltRotation: 0, rotationNoise: 2 },
  handheld: { rockHz: 0.3, rock: 0.15, vibration: 0.15, bumpRate: 0, bump: 0, turn: 4, jolt: 0, joltRotation: 0, rotationNoise: 2 },
  struggle: { rockHz: 0, rock: 0, vibration: 0.5, bumpRate: 0, bump: 0, turn: 0, jolt: 6, joltRotation: 120, rotationNoise: 10 },
}

/** 不規則な動きの、サンプルをまたいで続く状態（低域通過の途中の値・段差の衝撃の残り） */
interface IrregularState {
  jolt: Vec3
  joltRotation: Vec3
  bumpLeft: number
}

function newIrregularState(): IrregularState {
  return { jolt: { x: 0, y: 0, z: 0 }, joltRotation: { x: 0, y: 0, z: 0 }, bumpLeft: 0 }
}

function irregularSample(
  t: number,
  params: IrregularParams,
  longitudinal: number,
  state: IrregularState,
  rateHz: number,
  gaussian: () => number,
  rng: () => number,
): MotionSample {
  // 不規則な大きな動き：白色雑音を 1次の低域通過フィルタ（約3Hz）に通す。フィルタで小さくなる分だけ入力を大きくする
  const a = Math.exp((-2 * Math.PI * 3) / rateHz)
  const gain = Math.sqrt((1 + a) / (1 - a)) * (1 - a)
  const lowpass = (previous: number, size: number) => a * previous + gain * size * gaussian()
  if (params.jolt > 0) {
    state.jolt = { x: lowpass(state.jolt.x, params.jolt), y: lowpass(state.jolt.y, params.jolt), z: lowpass(state.jolt.z, params.jolt) }
    state.joltRotation = {
      x: lowpass(state.joltRotation.x, params.joltRotation),
      y: lowpass(state.joltRotation.y, params.joltRotation),
      z: lowpass(state.joltRotation.z, params.joltRotation),
    }
  }
  // 段差の衝撃：ときどき起き、0.1秒で消える上下の加速度
  if (params.bumpRate > 0 && rng() < params.bumpRate / rateHz) state.bumpLeft = 0.1
  const bump = state.bumpLeft > 0 ? params.bump : 0
  state.bumpLeft = Math.max(0, state.bumpLeft - 1 / rateHz)

  const rock = params.rock * Math.sin(2 * Math.PI * params.rockHz * t)
  const up = { y: Math.sin(HOLD_ANGLE_RAD), z: Math.cos(HOLD_ANGLE_RAD) }
  // 進む向きの加速度は、画面の上方向（y）と手前方向（z）の、水平な成分に入る（手前に倒れる向き）
  const forward = { y: Math.cos(HOLD_ANGLE_RAD), z: -Math.sin(HOLD_ANGLE_RAD) }
  return {
    t,
    accel: {
      x: rock + state.jolt.x + params.vibration * gaussian(),
      y: GRAVITY.y + bump * up.y + longitudinal * forward.y + state.jolt.y + params.vibration * gaussian(),
      z: GRAVITY.z + bump * up.z + longitudinal * forward.z + state.jolt.z + params.vibration * gaussian(),
    },
    rotationRate: {
      x: state.joltRotation.x + params.rotationNoise * gaussian(),
      y: state.joltRotation.y + params.rotationNoise * gaussian(),
      z: params.turn * Math.sin((2 * Math.PI * t) / 20) + state.joltRotation.z + params.rotationNoise * gaussian(),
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
/** 車内の走行音の大きさ（RMS）。街の雑音の 3倍（+9.5dB）。電車・バスの中は 70〜80dB くらいで、夜の街より大きい */
const RUMBLE_RMS = 0.06
/** 車内放送の声の振幅。走行音の上で聞き取れる大きさ */
const ANNOUNCEMENT_AMPLITUDE = 0.12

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

  if (sound === 'rumble' || sound === 'announcement') {
    fillVehicleAudio(audio, sampleRate, first, last, startSec, endSec, sound, gaussian)
    return
  }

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

/**
 * 車内の音：走行音（約150Hz より低い音に偏った雑音）と、車内放送（低めの声 約220Hz に、音節ごとの強弱を付ける）。
 * 街の雑音と別の関数にしたのは、既存のシナリオの乱数の使い方を変えないため
 */
function fillVehicleAudio(
  audio: Float32Array,
  sampleRate: number,
  first: number,
  last: number,
  startSec: number,
  endSec: number,
  sound: 'rumble' | 'announcement',
  gaussian: () => number,
): void {
  const a = Math.exp((-2 * Math.PI * 150) / sampleRate)
  const inputScale = RUMBLE_RMS * Math.sqrt((1 + a) / (1 - a))
  let lowpassed = 0
  let tonePhase = 0
  for (let n = first; n < last; n++) {
    const t = n / sampleRate
    lowpassed = a * lowpassed + (1 - a) * inputScale * gaussian()
    let value = FLOOR_RMS * gaussian() + lowpassed
    if (sound === 'announcement') {
      // 声の高さは少し揺らし、1秒に 4音節くらいの強弱を付ける（人が話す速さ）
      const f0 = 220 + 15 * Math.sin(2 * Math.PI * 1.5 * t)
      tonePhase += (2 * Math.PI * f0) / sampleRate
      let voice = 0
      for (let k = 1; k <= 8; k++) voice += Math.sin(k * tonePhase) / k
      const syllable = 0.5 + 0.5 * Math.sin(2 * Math.PI * 4 * t)
      value += ANNOUNCEMENT_AMPLITUDE * voice * syllable * envelope(t - startSec, endSec - startSec)
    }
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
