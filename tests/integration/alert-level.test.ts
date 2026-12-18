/**
 * 【結合テスト】機能7：警戒レベルの判定（docs/01-features.md）
 *
 * [実現したい機能]
 * 画面上部の表示が Lv.0（見守り中）→ Lv.1（注意）→ Lv.2（警戒）と変わる。単発の物音では変わらない。
 * - 普通に歩き続けている間は、ずっと Lv.0
 * - 急に走り出し、叫び声が上がると、2秒以内に Lv.2（通話風の音声と点滅で、周りに知らせる）
 * - クラクション（音だけ）・静かに走り出す（動きだけ）は Lv.1 止まり（周りに聞こえる演出はしない）
 * - クラクションが鳴り止めば、Lv.0 に戻る
 * - 「誤検知なので解除」を押すと Lv.0 に戻り、同じ出来事が続いている間は上がらない
 *
 * [このファイルが担保すること]
 * 合成シナリオ（#7）を、実機と同じ経路（PlaybackSource → 特徴量 → 異常スコア → 警戒レベル）で流したときに、
 * 上の5つが成り立つ。気配の演出（#16）・危険回避の支援（#17）は、このレベルの変化で動く。
 *
 * 状態の移り方の細かい規則（ヒステリシス・3秒の幅など）は、単体テスト tests/unit/alertLevel.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type AlertState, AlertLevelMachine } from '../../src/core/alertLevel.ts'
import type { ScenarioName } from '../../src/sensors/synthetic.ts'
import { at, between, scoreScenario } from './scenario.ts'

/** シナリオを流して、0.5秒ごとの警戒レベルを返す。dismissAt を渡すと、その時刻に「解除」を押す */
async function levelsOf(name: ScenarioName, dismissAt?: number): Promise<AlertState[]> {
  const machine = new AlertLevelMachine()
  const states: AlertState[] = []
  for (const result of await scoreScenario(name)) {
    states.push(machine.push(result))
    if (result.t === dismissAt) states.push(machine.dismiss(result.t))
  }
  return states
}

/** レベルが変わった時刻とレベル（例：['62:0', '71.5:1', '72:2']） */
const changes = (states: AlertState[]) => states.filter((s) => s.changed).map((s) => `${s.t}:${s.level}`)

describe('機能7：警戒レベル — 普通に歩き続ける', () => {
  it('キャリブレーション（62秒まで）のあと、ずっと Lv.0', async () => {
    assert.deepEqual(changes(await levelsOf('normalWalk')), ['62:0'])
  })
})

describe('機能7：警戒レベル — 急に走り出し、叫び声が上がる（70秒）', () => {
  it('1.5秒後に Lv.1、2秒後に Lv.2 に上がり、走っている間は Lv.2 のまま', async () => {
    const states = await levelsOf('suddenRunAndScream')
    assert.deepEqual(changes(states), ['62:0', '71.5:1', '72:2'])
    assert.ok(between(states, 72, 90).every((s) => s.level === 2))
  })

  it('75秒に「解除」を押すと Lv.0 に戻り、走り続けていても（90秒まで）上がらない', async () => {
    const states = await levelsOf('suddenRunAndScream', 75)
    assert.deepEqual(changes(states), ['62:0', '71.5:1', '72:2', '75:0'])
    assert.ok(states.filter((s) => s.t > 75).every((s) => s.level === 0 && s.suppressed))
  })
})

describe('機能7：警戒レベル — 片方だけの変化は Lv.1 止まり', () => {
  it('クラクション（音だけ、70〜72秒）：Lv.1 になり、鳴り止んで 5.5秒後（77.5秒）に Lv.0 に戻る', async () => {
    const states = await levelsOf('hornWhileWalking')
    assert.deepEqual(changes(states), ['62:0', '72:1', '77.5:0'])
    // 音は閾値を超えたが、動きは超えていない（だから Lv.2 にしない）
    assert.equal(at(states, 72).audioRecent, true)
    assert.equal(at(states, 72).motionRecent, false)
  })

  it('静かに走り出す（動きだけ）：Lv.1 になり、走っている間（90秒まで）も Lv.2 にはならない', async () => {
    const states = await levelsOf('quietRun')
    assert.deepEqual(changes(states), ['62:0', '71.5:1'])
  })
})
