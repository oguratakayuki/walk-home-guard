/**
 * 結合テストの共通部品：合成シナリオや録音を、実機と同じ経路で流す。
 *
 * PlaybackSource → detect → DetectionPipeline（特徴量 → 特徴ベクトル → 異常スコア → 警戒レベル）。
 * アプリ本体と同じ部品を通すので、ここで確かめた結果を、そのまま実機での動きの説明に使える。
 *
 * ファイル名が .test.ts ではないので、これ自体はテストとして流れない。
 */
import assert from 'node:assert/strict'
import type { AlertState } from '../../src/core/alertLevel.ts'
import type { AnomalyResult } from '../../src/core/anomaly.ts'
import { DetectionPipeline, type PipelineOptions, type PipelineTick } from '../../src/core/pipeline.ts'
import { detect } from '../../src/sensors/detect.ts'
import { PlaybackSource } from '../../src/sensors/PlaybackSource.ts'
import type { Recording } from '../../src/sensors/SensorSource.ts'
import { type ScenarioName, synthesizeScenario } from '../../src/sensors/synthetic.ts'

export interface RunResult {
  /** 0.5秒ごとの判定の結果 */
  ticks: PipelineTick[]
  /** 警戒レベルの並び。ticks の alert に、「解除」を押したときの状態を挟んだもの */
  states: AlertState[]
}

/**
 * 録音を待たずに流す。dismissAt を渡すと、その時刻の判定のあとに「解除」を押す。
 * options で判定の設定を変えられる（ある判定を止めたときと比べるため。#147）
 */
export async function runRecording(recording: Recording, dismissAt?: number, options?: PipelineOptions): Promise<RunResult> {
  const pipeline = new DetectionPipeline(recording.sampleRate, options)
  const ticks: PipelineTick[] = []
  const states: AlertState[] = []
  await detect(new PlaybackSource('test', recording, { speed: Infinity }), pipeline, (tick) => {
    ticks.push(tick)
    states.push(tick.alert)
    if (tick.t === dismissAt) states.push(pipeline.dismiss(tick.t))
  })
  return { ticks, states }
}

/** シナリオを流して、0.5秒ごとの判定の結果を返す */
export function runScenario(name: ScenarioName, dismissAt?: number): Promise<RunResult> {
  return runRecording(synthesizeScenario(name), dismissAt)
}

/** シナリオを流して、0.5秒ごとの異常スコアを返す（音・動きのまとまりごとの d² も含む） */
export async function scoreScenario(name: ScenarioName): Promise<AnomalyResult[]> {
  return (await runScenario(name)).ticks.map((tick) => tick.anomaly)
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
