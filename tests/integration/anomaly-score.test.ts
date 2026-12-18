/**
 * 【結合テスト】機能6：異常スコア（docs/01-features.md）
 *
 * [実現したい機能]
 * 最初の約60秒を「普段の状態」として覚え、そこからの外れ具合を1つの数値（異常スコア d²）にする。その数値で、
 * - 普通に歩き続けている間は、閾値（普段なら 0.1% しか出ない値）をほぼ超えない
 * - 急に走り出し、叫び声が上がると、すぐ（0.5秒後）に閾値を大きく超える
 * - 走り続けても、その状態を「普段」として覚えず、スコアが高いまま保たれる
 * - クラクションのような一時的な音では閾値を超えるが、鳴り止めば1秒で戻る
 *   （音だけ・動きだけの変化で Lv.2 にしないのは、警戒レベル（#10）の役目）
 *
 * [このファイルが担保すること]
 * 合成シナリオ（#7）を、実機・リプレイと同じ経路（PlaybackSource → 音・動きの特徴量 → 特徴ベクトル → 異常スコア）で
 * 流したときに、上の4つが成り立つ。警戒レベル（#10）の結合テストは、この結果の上に作る。
 *
 * 個々の部品（Welford 法・χ² 分布・ベースラインの凍結）の振る舞いは、単体テスト
 * tests/unit/stats.test.ts・tests/unit/anomaly.test.ts で確かめる。RSpec でいえば feature spec にあたる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type AnomalyResult, AnomalyScorer } from '../../src/core/anomaly.ts'
import { type AudioFeatures, AudioFeatureExtractor } from '../../src/core/audioFeatures.ts'
import { FEATURES, featureVector, VARIANCE_FLOOR } from '../../src/core/featureVector.ts'
import { type MotionFeatures, MotionFeatureExtractor } from '../../src/core/motionFeatures.ts'
import { PlaybackSource } from '../../src/sensors/PlaybackSource.ts'
import { type ScenarioName, synthesizeScenario } from '../../src/sensors/synthetic.ts'

/**
 * シナリオを流して、0.5秒ごとの異常スコアを返す。
 * 音と動きの特徴量は別々の時刻に出来上がるので、同じ時刻の両方がそろったら特徴ベクトルにする
 * （この組み合わせは、パイプライン（#11）で src/ に移す予定）
 */
async function scoreScenario(name: ScenarioName): Promise<AnomalyResult[]> {
  const recording = synthesizeScenario(name)
  const audioExtractor = new AudioFeatureExtractor(recording.sampleRate)
  const motionExtractor = new MotionFeatureExtractor()
  const scorer = new AnomalyScorer(FEATURES.length, { varianceFloor: VARIANCE_FLOOR })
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

function at(results: AnomalyResult[], t: number): AnomalyResult {
  const found = results.find((r) => Math.abs(r.t - t) < 1e-9)
  assert.ok(found, `t=${t} の異常スコアがない`)
  return found
}

function between(results: AnomalyResult[], from: number, to: number): AnomalyResult[] {
  return results.filter((r) => r.t >= from && r.t <= to)
}

const normal = scoreScenario('normalWalk')
const scream = scoreScenario('suddenRunAndScream')
const horn = scoreScenario('hornWhileWalking')

describe('機能6：異常スコア — 普通に歩き続ける', () => {
  it('キャリブレーション（最初の 60秒）のあと、閾値を超えるのは 1% 未満', async () => {
    const scored = (await normal).filter((r) => !r.calibrating)
    assert.ok(scored.length > 0)
    const over = scored.filter((r) => r.d2 > r.threshold)
    assert.ok(over.length / scored.length < 0.01, `${over.length}/${scored.length}: ${over.map((r) => `${r.t}=${r.d2.toFixed(1)}`)}`)
  })
})

describe('機能6：異常スコア — 急に走り出し、叫び声が上がる（70秒）', () => {
  it('0.5秒後に、閾値の 10倍を超える', async () => {
    const r = at(await scream, 70.5)
    assert.ok(r.d2 > 10 * r.threshold, `${r.d2} / ${r.threshold}`)
  })

  it('走り続けている間（90秒まで）、閾値を超えたまま。普段の状態は更新しない', async () => {
    for (const r of between(await scream, 70.5, 90)) {
      assert.ok(r.d2 > r.threshold, `${r.t}: ${r.d2}`)
      assert.equal(r.baselineUpdated, false, `${r.t}`)
    }
  })
})

describe('機能6：異常スコア — クラクション（70〜72秒）', () => {
  it('鳴っている間は閾値を超え、鳴り止んで 1秒後（73秒）からは閾値を下回る', async () => {
    // 実際の値は、鳴っている間 約 900〜1,000、73秒以降は最大 9.9（閾値 27.9）
    const results = await horn
    for (const r of between(results, 70.5, 72)) assert.ok(r.d2 > r.threshold, `${r.t}: ${r.d2}`)
    for (const r of between(results, 73, 90)) assert.ok(r.d2 < r.threshold, `${r.t}: ${r.d2}`)
  })
})
