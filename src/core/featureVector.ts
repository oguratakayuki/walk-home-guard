/**
 * 音と動きの特徴量を、異常スコアに渡す1本のベクトル（特徴ベクトル）にまとめる。
 *
 * どの特徴量を入れるかと、分散の下限は、ここで決める。理由は docs/05-math.md の 3。
 */
import type { AudioFeatures } from './audioFeatures.ts'
import type { MotionFeatures } from './motionFeatures.ts'

interface FeatureSpec {
  /** 画面やログに出す名前 */
  name: string
  /** 音・動きの特徴量から値を取り出す */
  pick: (audio: AudioFeatures, motion: MotionFeatures) => number
  /**
   * 分散の下限（その単位の2乗）。「これより小さな揺れは、普段のばらつきとして扱う」大きさの2乗。
   * 立ち止まっている間の歩行のリズム（ずっと 0）のように、分散が 0 になると、
   * ほんの少しの変化で d² が際限なく大きくなるのを防ぐ
   */
  varianceFloor: number
}

/**
 * 特徴ベクトルに入れる特徴量。
 * - 音の大きさは rmsDb ではなく snrDb を使う（周りの騒がしさが変わっただけで、異常としない）
 * - 揺れは accelMean ではなく accelStd を使う（平均は重力でほぼ一定で、標準偏差と同じ向きに動く）
 * - stepStrength は使わない（歩いているかは stepHz が 0 かどうかで表れる）
 */
export const FEATURES: readonly FeatureSpec[] = [
  { name: 'snrDb', pick: (a) => a.snrDb, varianceFloor: 1 ** 2 },
  { name: 'centroidHz', pick: (a) => a.centroidHz, varianceFloor: 50 ** 2 },
  { name: 'highRatio', pick: (a) => a.highRatio, varianceFloor: 0.01 ** 2 },
  { name: 'fluxDb', pick: (a) => a.fluxDb, varianceFloor: 1 ** 2 },
  { name: 'accelStd', pick: (_, m) => m.accelStd, varianceFloor: 0.05 ** 2 },
  { name: 'jerkMax', pick: (_, m) => m.jerkMax, varianceFloor: 1 ** 2 },
  { name: 'stepHz', pick: (_, m) => m.stepHz, varianceFloor: 0.05 ** 2 },
  { name: 'gyroMean', pick: (_, m) => m.gyroMean, varianceFloor: 0.5 ** 2 },
  { name: 'pitchChangeDeg', pick: (_, m) => m.pitchChangeDeg, varianceFloor: 0.5 ** 2 },
]

export const FEATURE_NAMES: readonly string[] = FEATURES.map((f) => f.name)
export const VARIANCE_FLOOR: readonly number[] = FEATURES.map((f) => f.varianceFloor)

/** 同じ時刻の音と動きの特徴量から、特徴ベクトルを作る */
export function featureVector(audio: AudioFeatures, motion: MotionFeatures): number[] {
  return FEATURES.map((f) => f.pick(audio, motion))
}
