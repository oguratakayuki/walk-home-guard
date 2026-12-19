/**
 * 【結合テスト】機能3：リプレイ・合成データ（docs/01-features.md）
 *
 * [実現したい機能]
 * 録音したファイル（音の WAV ＋ 動きの CSV）や合成したシナリオを流して、実機なしで同じ計算を試せる。
 * - 流すと、0.5秒ごとに「異常スコア」と「警戒レベル」の列が、最後まで途切れずに得られる
 * - 録音ファイルにして読み込んでも、合成データをそのまま流したときと同じ判定になる
 *   （記録モード（M4）で録ったデータで、閾値などを評価できる前提）
 *
 * [このファイルが担保すること]
 * 合成シナリオを WAV ＋ CSV に保存し、読み込み直して、実機と同じ経路
 * （PlaybackSource → detect → DetectionPipeline）で最後まで流したときに、上の2つが成り立つ。
 * Issue #11 の完了の条件「合成シナリオを最後まで流し、各時刻のスコアとレベルの列が得られる」にあたる。
 *
 * ファイルの形式の細かい扱い（2ch・BOM・壊れた WAV など）は tests/unit/recordingFiles.test.ts、
 * 音と動きの待ち合わせは tests/unit/pipeline.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AlertState } from '../../src/core/alertLevel.ts'
import { loadRecording, saveRecording } from '../../src/sensors/recordingFiles.ts'
import { SCENARIOS, type ScenarioName, synthesizeScenario } from '../../src/sensors/synthetic.ts'
import { runRecording } from './scenario.ts'

/** レベルが変わった時刻とレベル（例：['62:0', '71.5:1', '72:2']） */
const changes = (states: AlertState[]) => states.filter((s) => s.changed).map((s) => `${s.t}:${s.level}`)

describe('機能3：リプレイ — 合成シナリオを最後まで流す', () => {
  it('2秒から 89.5秒まで、0.5秒ごとに途切れずに、異常スコアと警戒レベルが得られる', async () => {
    const { ticks } = await runRecording(synthesizeScenario('suddenRunAndScream'))
    // 動きの窓がたまる 2秒から始まる。最後の 0.5秒（90秒の分）は、次のサンプルが来ないと締まらないので出ない
    assert.equal(ticks.length, 176)
    ticks.forEach((tick, i) => assert.equal(tick.t, 2 + i * 0.5))
    for (const tick of ticks) {
      assert.ok(Number.isFinite(tick.anomaly.d2))
      assert.ok(tick.x.every(Number.isFinite), `t=${tick.t} の特徴ベクトルに NaN・Infinity がある`)
    }
    // キャリブレーション（最初の 60秒）のあいだはレベルなし、そのあとは毎回レベルがある
    const scored = ticks.filter((t) => !t.anomaly.calibrating)
    assert.equal(scored[0].t, 62)
    assert.ok(ticks.every((t) => (t.anomaly.calibrating ? t.alert.level === null : t.alert.level !== null)))
  })
})

describe('機能3：リプレイ — 録音ファイル（WAV ＋ CSV）にして流す', () => {
  // 4つのシナリオそれぞれで確かめる。for で it を作るのは、RSpec の each で example を作るのと同じ
  for (const name of Object.keys(SCENARIOS) as ScenarioName[]) {
    it(`${name}：ファイルにして読み込んでも、レベルの変わり方が同じで、d² の差は 0.5% 未満`, async () => {
      const recording = synthesizeScenario(name)
      const direct = await runRecording(recording)
      const replayed = await runRecording(loadRecording(saveRecording(recording)))

      assert.deepEqual(changes(replayed.states), changes(direct.states))
      assert.equal(replayed.ticks.length, direct.ticks.length)
      // 音を 16bit に丸めた分だけ、特徴量がわずかに変わる。実測は最大 0.07%。
      // d² が閾値より小さいときは、閾値に対する差で比べる（上側だけを見るので d² が 0 になることがあり、0 で割れない）
      direct.ticks.forEach((tick, i) => {
        if (tick.anomaly.calibrating) return
        const scale = Math.max(tick.anomaly.d2, tick.anomaly.threshold)
        const relative = Math.abs(replayed.ticks[i].anomaly.d2 - tick.anomaly.d2) / scale
        assert.ok(relative < 0.005, `t=${tick.t}：d² の差 ${(relative * 100).toFixed(3)}%`)
      })
    })
  }
})
