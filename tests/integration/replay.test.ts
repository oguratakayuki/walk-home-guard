/**
 * 【結合テスト】機能3：リプレイ・合成データ（docs/01-features.md）
 *
 * [実現したい機能]
 * 録音したファイル（音の WAV ＋ 動きの CSV）や合成したシナリオを流して、実機なしで同じ計算を試せる。
 * - 流すと、0.5秒ごとに「異常スコア」と「警戒レベル」の列が、最後まで途切れずに得られる
 * - 録音ファイルにして読み込んでも、合成データをそのまま流したときと同じ判定になる
 *   （記録モード（#21）で録ったデータで、閾値などを評価できる前提）
 * - 記録モードの記録（生の音を残さず、音の特徴量・動き・速さ・ラベルだけ）を書き出して読み込んでも、
 *   記録したときと同じ判定（動き・移動手段・異常スコア・警戒レベル）に戻る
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
import { DetectionPipeline, type PipelineTick } from '../../src/core/pipeline.ts'
import { detect } from '../../src/sensors/detect.ts'
import { PlaybackSource } from '../../src/sensors/PlaybackSource.ts'
import { Recorder } from '../../src/sensors/recorder.ts'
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

describe('機能3：リプレイ — 記録モードの記録（音は特徴量だけ）を流す（#21）', () => {
  it('busWaitAndRide を記録して書き出し、読み込み直して流すと、記録したときと同じ判定に戻る', async () => {
    // 記録したとき：実機と同じく、入力のイベントを Recorder とパイプラインの両方に渡す
    const original = synthesizeScenario('busWaitAndRide')
    const recorder = new Recorder(original.sampleRate)
    recorder.labels.switchTo('foot', 0)
    const recordedTicks: PipelineTick[] = []
    const pipeline = new DetectionPipeline(original.sampleRate)
    const source = new PlaybackSource('device-like', original, { speed: Infinity })
    await detect(
      { name: source.name, stop: () => source.stop(), start: (listener) => source.start((e) => (recorder.onEvent(e), listener(e))) },
      pipeline,
      (tick) => {
        recorder.onTick(tick)
        recordedTicks.push(tick)
      },
    )

    const files = saveRecording(recorder.toRecording())
    assert.equal(files.wav, undefined) // 生の音は書き出さない
    const replayed = await runRecording(loadRecording(files))

    // 最後の 0.5秒は、記録の側では動きの特徴量が締まらずに出ないことがあるので、短い方にそろえて比べる
    const n = Math.min(recordedTicks.length, replayed.ticks.length)
    assert.ok(n >= recordedTicks.length - 1)
    for (let i = 0; i < n; i++) {
      const [a, b] = [recordedTicks[i], replayed.ticks[i]]
      assert.equal(b.t, a.t)
      assert.equal(b.activity, a.activity, `t=${a.t} の動き`)
      assert.equal(b.transport.mode, a.transport.mode, `t=${a.t} の移動手段`)
      assert.equal(b.alert.level, a.alert.level, `t=${a.t} の警戒レベル`)
      // CSV に書くと小数の桁で丸められることはない（JavaScript の数値の文字列は、読み戻すと同じ値になる）
      assert.equal(b.anomaly.d2, a.anomaly.d2, `t=${a.t} の d²`)
    }
  })
})
