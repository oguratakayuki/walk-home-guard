/**
 * 結合テストの共通部品：合成シナリオを、実機と同じ経路で異常スコアまで流す。
 *
 * PlaybackSource → 音・動きの特徴量 → 特徴ベクトル → 異常スコア。
 * 音と動きの特徴量は別々の時刻に出来上がるので、同じ時刻の両方がそろったら特徴ベクトルにする
 * （この組み合わせは、パイプライン（#11）で src/ に移す予定）。
 *
 * ファイル名が .test.ts ではないので、これ自体はテストとして流れない。
 */
import assert from 'node:assert/strict'
import { type AnomalyResult, AnomalyScorer } from '../../src/core/anomaly.ts'
import { type AudioFeatures, AudioFeatureExtractor } from '../../src/core/audioFeatures.ts'
import { FEATURE_GROUPS, FEATURES, featureVector, VARIANCE_FLOOR } from '../../src/core/featureVector.ts'
import { type MotionFeatures, MotionFeatureExtractor } from '../../src/core/motionFeatures.ts'
import { PlaybackSource } from '../../src/sensors/PlaybackSource.ts'
import { type ScenarioName, synthesizeScenario } from '../../src/sensors/synthetic.ts'

/** シナリオを流して、0.5秒ごとの異常スコアを返す（音・動きのまとまりごとの d² も含む） */
export async function scoreScenario(name: ScenarioName): Promise<AnomalyResult[]> {
  const recording = synthesizeScenario(name)
  const audioExtractor = new AudioFeatureExtractor(recording.sampleRate)
  const motionExtractor = new MotionFeatureExtractor()
  const scorer = new AnomalyScorer(FEATURES.length, { varianceFloor: VARIANCE_FLOOR, groups: FEATURE_GROUPS })
  const audioByT = new Map<number, AudioFeatures>()
  const motionByT = new Map<number, MotionFeatures>()
  const results: AnomalyResult[] = []

  const join = (t: number) => {
    const audio = audioByT.get(t)
    const motion = motionByT.get(t)
    if (!audio || !motion) return
    results.push(scorer.push(t, featureVector(audio, motion)))
    audioByT.delete(t)
    motionByT.delete(t)
  }

  await new PlaybackSource('test', recording, { speed: Infinity }).start((e) => {
    if (e.kind === 'audio') {
      for (const f of audioExtractor.push(e.samples)) {
        audioByT.set(f.t, f)
        join(f.t)
      }
    } else if (e.kind === 'motion') {
      for (const f of motionExtractor.push(e)) {
        motionByT.set(f.t, f)
        join(f.t)
      }
    }
  })
  return results
}

/** 時刻 t の値。`t` を持つものなら何でもよい（型引数 T。Ruby ならダックタイピング） */
export function at<T extends { t: number }>(items: T[], t: number): T {
  const found = items.find((item) => Math.abs(item.t - t) < 1e-9)
  assert.ok(found, `t=${t} の値がない`)
  return found
}

/** 時刻が [from, to] の範囲の値 */
export function between<T extends { t: number }>(items: T[], from: number, to: number): T[] {
  return items.filter((item) => item.t >= from && item.t <= to)
}
