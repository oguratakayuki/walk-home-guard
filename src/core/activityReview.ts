/**
 * ①の見直し（ADR-006 の追記、#120）。「もみ合いらしい」動きを、回転のくり返しと速さで見直す。
 *
 * 手に持って腕を振って歩くと、腕の振りの揺れで 1歩ごとの揺れが埋もれ、歩くリズムが取れない。
 * ①（motionActivity.ts）の決まりは「リズムがなく、揺れか回転が大きい」なので、もみ合いになっていた
 * （実機 12/27 の 120回中 100回、12/26 の 270回中 156回）。
 *
 * | ①の結果 | 回転のくり返し（gyroRepeat） | ②の速さ | 見直した結果 |
 * |---|---|---|---|
 * | もみ合い | 0.6 以上 | 歩く速さ（時速 3〜7km） | 歩く |
 * | もみ合い | 0.6 以上 | 分からない（地下・屋内・始めた直後） | もみ合いのまま（見逃しを避ける） |
 * | もみ合い | 0.6 以上 | それ以外（止まっている・速い） | もみ合いのまま |
 * | もみ合い | 0.6 未満（不規則） | どれでも | もみ合いのまま |
 * | もみ合い以外 | — | — | そのまま |
 *
 * - くり返しと速さの両方を条件にする。バッグを前後に引っ張り合う場面は、くり返しても前に進まない。
 *   歩いている途中につかまれると、速さは数秒残るが、回転は不規則になる
 * - 歩く速さの帯は、②の「歩く速さ」（時速 2〜9km）より狭くする。止まっていても GPS の速さは時速 1〜2km 揺れ、
 *   もみ合いを歩くと取り違えるのは見逃しの向き（危ない向き）の誤りだから
 * - 速さは②の結果（TransportState.speedMps）から受け取る。速さを直接読むのは②だけ（地下の扱い #129 もそのまま効く）
 *
 * 使う側：警戒の方針（risePolicy.ts）と、普段の状態を覚えるか（pipeline.ts）。②（transport.ts）には渡さない。
 * ②の速さを使って見直すので、②が見直した結果を使うと、ぐるりと回ってしまうため。
 */
import type { Activity } from './motionActivity.ts'
import type { MotionFeatures } from './motionFeatures.ts'
import type { TransportState } from './transport.ts'

export interface ActivityReviewOptions {
  /** 腕を振っているとみなす、回転のくり返しの強さの下限。既定 0.6（実機の腕振り 0.97〜0.98、合成のもみ合い 0.33〜0.37） */
  minGyroRepeat?: number
  /** 歩いているとみなす速さの帯（m/s）。既定 時速 3〜7km */
  walkMinMps?: number
  walkMaxMps?: number
}

export const ACTIVITY_REVIEW_DEFAULTS: Readonly<Required<ActivityReviewOptions>> = {
  minGyroRepeat: 0.6,
  // 時速 km ÷ 3.6 = m/s
  walkMinMps: 3 / 3.6,
  walkMaxMps: 7 / 3.6,
}

/** ①の結果を見直す。もみ合いらしいが、腕を振って歩く速さで進んでいれば「歩く」にする */
export function reviewActivity(
  activity: Activity,
  motion: MotionFeatures,
  transport: TransportState,
  options: ActivityReviewOptions = {},
): Activity {
  if (activity !== 'struggle') return activity
  const o = { ...ACTIVITY_REVIEW_DEFAULTS, ...options }
  const speed = transport.speedMps
  const walkingPace = speed !== null && speed >= o.walkMinMps && speed <= o.walkMaxMps
  return motion.gyroRepeat >= o.minGyroRepeat && walkingPace ? 'walk' : activity
}
