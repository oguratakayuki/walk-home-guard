/**
 * 音と動きの特徴量を、異常スコアに渡す1本のベクトル（特徴ベクトル）にまとめる。
 *
 * どの特徴量を入れるかと、分散の下限は、ここで決める。理由は docs/05-math.md の 3。
 */
import type { FeatureGroup } from './anomaly.ts'
import type { AudioFeatures } from './audioFeatures.ts'
import type { MotionFeatures } from './motionFeatures.ts'

interface FeatureSpec {
  /** 画面やログに出す名前 */
  name: string
  /** 音・動きのどちらの特徴量か */
  group: 'audio' | 'motion'
  /** 音・動きの特徴量から値を取り出す */
  pick: (audio: AudioFeatures, motion: MotionFeatures) => number
  /**
   * 分散の下限（その単位の2乗）。「これより小さな揺れは、普段のばらつきとして扱う」大きさの2乗。
   * 立ち止まっている間の歩行のリズム（ずっと 0）のように、分散が 0 になると、
   * ほんの少しの変化で d² が際限なく大きくなるのを防ぐ
   */
  varianceFloor: number
  /**
   * 上側（普段より大きい）だけを異常とみなすか。大声・甲高い音・急な揺れ・速いリズム・急な回転のように、
   * 大きくなる向きだけが危険のしるしの特徴量は true。立ち止まる・静かになるのを異常としないため（#56）
   */
  upperOnly: boolean
}

/**
 * 特徴ベクトルに入れる特徴量。
 * - 音の大きさは rmsDb ではなく snrDb を使う（周りの騒がしさが変わっただけで、異常としない）
 * - 揺れは accelMean ではなく accelStd を使う（平均は重力でほぼ一定で、標準偏差と同じ向きに動く）
 * - stepStrength は使わない（歩いているかは stepHz が 0 かどうかで表れる）
 */
export const FEATURES: readonly FeatureSpec[] = [
  { name: 'snrDb', group: 'audio', pick: (a) => a.snrDb, varianceFloor: 1 ** 2, upperOnly: true },
  { name: 'centroidHz', group: 'audio', pick: (a) => a.centroidHz, varianceFloor: 50 ** 2, upperOnly: true },
  { name: 'highRatio', group: 'audio', pick: (a) => a.highRatio, varianceFloor: 0.01 ** 2, upperOnly: true },
  { name: 'fluxDb', group: 'audio', pick: (a) => a.fluxDb, varianceFloor: 1 ** 2, upperOnly: true },
  { name: 'accelStd', group: 'motion', pick: (_, m) => m.accelStd, varianceFloor: 0.05 ** 2, upperOnly: true },
  { name: 'jerkMax', group: 'motion', pick: (_, m) => m.jerkMax, varianceFloor: 1 ** 2, upperOnly: true },
  { name: 'stepHz', group: 'motion', pick: (_, m) => m.stepHz, varianceFloor: 0.05 ** 2, upperOnly: true },
  { name: 'gyroMean', group: 'motion', pick: (_, m) => m.gyroMean, varianceFloor: 0.5 ** 2, upperOnly: true },
  // 傾きの変化は絶対値（どちらに傾いても正）なので、大きくなる向きだけが「構え直す・落とす」のしるし
  { name: 'pitchChangeDeg', group: 'motion', pick: (_, m) => m.pitchChangeDeg, varianceFloor: 0.5 ** 2, upperOnly: true },
]

export const FEATURE_NAMES: readonly string[] = FEATURES.map((f) => f.name)
export const VARIANCE_FLOOR: readonly number[] = FEATURES.map((f) => f.varianceFloor)
export const UPPER_ONLY: readonly boolean[] = FEATURES.map((f) => f.upperOnly)

/** 位置の番号を集める。Ruby の each_index.select { ... } */
function indicesWhere(test: (f: FeatureSpec) => boolean): number[] {
  return FEATURES.flatMap((f, i) => (test(f) ? [i] : []))
}

/** Lv.2 の「動き」として見るまとまりの名前（傾きの変化を除く。#103 で操作中だけ、#113 でいつも） */
export const MOTION_WITHOUT_TILT = 'motionWithoutTilt'

/**
 * Lv.2 の「音」として見るまとまりの名前（音の大きさ snrDb と急な変化 fluxDb だけ。#120）。
 * スマホをポケットから出すと、布にこもっていた音が開けて、高い音の割合（centroidHz・highRatio）だけが大きく外れる。
 * 同時に揺れも外れるので、音の全部を見ると、出すだけで Lv.2 になった（実機 2026-12-25・12-27）。
 * 叫び声・物の壊れる音は、大きさか急な変化が外れる（合成の叫び声で snrDb の z が 25、fluxDb が 17〜19）
 */
export const AUDIO_LOUD = 'audioLoud'

/**
 * まとまり。異常スコアで、まとまりごとの d² を出すのに使う（警戒レベルの「音と動きの両方」）。
 * 動きは、全部（motion）と、傾きの変化を除いたもの（motionWithoutTilt）の2つを出す。音も、全部（audio）と、大きさと急な変化だけ（audioLoud）の2つを出す。
 * スマホを手に取る・ポケットから出し入れすると傾きの変化だけが大きく外れるので、Lv.2 では後者で「動きが超えたか」を見る
 * （#103 で操作中だけ、#113 でいつも。alertLevel.ts）。音の Lv.2 は audioLoud で見る（#120）。全体（audio・motion）は解析ビューで見比べるのに残す
 */
export const FEATURE_GROUPS: readonly FeatureGroup[] = [
  ...(['audio', 'motion'] as const).map((group) => ({ name: group, indices: indicesWhere((f) => f.group === group) })),
  { name: MOTION_WITHOUT_TILT, indices: indicesWhere((f) => f.group === 'motion' && f.name !== 'pitchChangeDeg') },
  { name: AUDIO_LOUD, indices: indicesWhere((f) => f.name === 'snrDb' || f.name === 'fluxDb') },
]

/** 同じ時刻の音と動きの特徴量から、特徴ベクトルを作る */
export function featureVector(audio: AudioFeatures, motion: MotionFeatures): number[] {
  return FEATURES.map((f) => f.pick(audio, motion))
}
