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
 * - 歩いて移動している間だけ上げる（#56）：信号で立ち止まる・駅で待つ・電車やバスに乗る、では上がらない。
 *   ただし、立ち止まったところをつかまれる場面は見逃さない
 *
 * [このファイルが担保すること]
 * 合成シナリオ（#7）を、実機と同じ経路（PlaybackSource → detect → DetectionPipeline：特徴量 → 異常スコア → 警戒レベル）で流したときに、
 * 上の6つが成り立つ。気配の演出（#16）・危険回避の支援（#17）は、このレベルの変化で動く。
 *
 * 状態の移り方の細かい規則（ヒステリシス・3秒の幅など）は、単体テスト tests/unit/alertLevel.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { AlertState } from '../../src/core/alertLevel.ts'
import { type ScenarioName, synthesize, synthesizeScenario } from '../../src/sensors/synthetic.ts'
import { at, between, runRecording, runScenario } from './scenario.ts'

/** シナリオを流して、0.5秒ごとの警戒レベルを返す。dismissAt を渡すと、その時刻に「解除」を押す */
async function levelsOf(name: ScenarioName, dismissAt?: number): Promise<AlertState[]> {
  return (await runScenario(name, dismissAt)).states
}

/** レベルが変わった時刻とレベル（例：['62:0', '71.5:1', '72:2']） */
const changes = (states: AlertState[]) => states.filter((s) => s.changed).map((s) => `${s.t}:${s.level}`)

describe('機能7：警戒レベル — 普通に歩き続ける', () => {
  it('キャリブレーション（62秒まで）のあと、ずっと Lv.0', async () => {
    assert.deepEqual(changes(await levelsOf('normalWalk')), ['62:0'])
  })
})

describe('機能7：警戒レベル — 急に走り出し、叫び声が上がる（70秒）', () => {
  it('2秒後に Lv.2 に上がり（Lv.1 は飛ばす）、走っている間は Lv.2 のまま', async () => {
    // #56 で「普段どおり」の d² が 0 近くになり、ならした値が閾値に届くのが 0.5秒遅れた。
    // そのため Lv.1 と Lv.2 の条件が同じ 72秒に満たされ、まっすぐ Lv.2 になる（#56 より前は 71.5秒に Lv.1）
    const states = await levelsOf('suddenRunAndScream')
    assert.deepEqual(changes(states), ['62:0', '72:2'])
    assert.ok(between(states, 72, 90).every((s) => s.level === 2))
  })

  it('75秒に「解除」を押すと Lv.0 に戻り、走り続けていても（90秒まで）上がらない', async () => {
    const states = await levelsOf('suddenRunAndScream', 75)
    assert.deepEqual(changes(states), ['62:0', '72:2', '75:0'])
    assert.ok(states.filter((s) => s.t > 75).every((s) => s.level === 0 && s.suppressed))
  })
})

describe('機能7：警戒レベル — 片方だけの変化は Lv.1 止まり', () => {
  it('クラクション（音だけ、70〜72秒）：Lv.1 になり、鳴り止んで 4.5秒後（76.5秒）に Lv.0 に戻る', async () => {
    const states = await levelsOf('hornWhileWalking')
    assert.deepEqual(changes(states), ['62:0', '72:1', '76.5:0'])
    // 音は閾値を超えたが、動きは超えていない（だから Lv.2 にしない）
    assert.equal(at(states, 72).audioRecent, true)
    assert.equal(at(states, 72).motionRecent, false)
  })

  it('静かに走り出す（動きだけ）：Lv.1 になり、走っている間（90秒まで）も Lv.2 にはならない', async () => {
    const states = await levelsOf('quietRun')
    assert.deepEqual(changes(states), ['62:0', '72:1'])
  })
})

describe('機能7：警戒レベル — 歩いて移動している間だけ上げる（#56）', () => {
  // #56 より前は、立ち止まると「揺れが普段より小さい」ことが異常とされ、信号待ちで Lv.1、電車・バスで Lv.2 になっていた
  it('信号で 40秒立ち止まって、また歩く：ずっと Lv.0。立ち止まる・歩き出す瞬間にも、上げるのを休まない（#73）', async () => {
    const { ticks, states } = await runScenario('stopAtSignal')
    assert.deepEqual(changes(states), ['62:0'])
    // 前は、歩き出した 110.5秒に 0.5秒だけ「小さな揺れ」になり、「休む」→ 0.5秒後に「再開」と出ていた
    assert.ok(ticks.every((t) => !t.alert.gated))
  })

  it('駅で 4分待ってから歩き出す：ずっと Lv.0（#56 より前は、待っている間に Lv.2）', async () => {
    assert.deepEqual(changes(await levelsOf('longWaitThenWalk')), ['62:0'])
  })

  it('15分座ってから歩き出す：Lv.0 のまま（座っている間を「普段」として覚えない）', async () => {
    // 座っている間も覚えると、「普段」が座っている状態に寄り、歩き出しただけで Lv.1 になる（実測 972秒）。
    // 15分は長いので、音を 16kHz にして速くする（特徴量は 16kHz でも同じように出る。リスク R5）
    const recording = synthesize(
      [
        { durationSec: 70, gait: 'walk', sound: 'street' },
        { durationSec: 900, gait: 'still', sound: 'street' },
        { durationSec: 60, gait: 'walk', sound: 'street' },
      ],
      { sampleRate: 16000, seed: 5 },
    )
    assert.deepEqual(changes((await runRecording(recording)).states), ['62:0'])
  })

  it('電車に乗る（発車・車内放送・ブレーキ）：ずっと Lv.0。乗っている間は「乗り物の中」で、上げるのを止めている', async () => {
    const { ticks, states } = await runScenario('trainRide')
    assert.deepEqual(changes(states), ['62:0'])
    // 乗ってから 10秒（131秒）〜降りる（253秒）まで
    assert.ok(between(ticks, 131, 253).every((t) => t.transport.mode === 'vehicle' && t.alert.gated))
    // 降りて 5秒歩くと、また上げられる
    assert.equal(at(ticks, 263).alert.gated, false)
  })

  it('バスに乗る（段差・曲がり角・停留所での停車）：ずっと Lv.0', async () => {
    // バスの揺れは、段差で一瞬「歩く」「走る」に見えることがある。乗り物の中は、5秒続けて歩くまで続く
    assert.deepEqual(changes(await levelsOf('busRide')), ['62:0'])
  })

  it('立ち止まったところをつかまれ、もみ合って叫ぶ（85秒）：2秒後に Lv.2', async () => {
    assert.deepEqual(changes(await levelsOf('grabbedAfterStop')), ['62:0', '87:2'])
  })

  it('立ち止まったところで、声を出さずにもみ合う（85秒）：2秒後に Lv.1（音がないので Lv.2 にはしない）', async () => {
    assert.deepEqual(changes(await levelsOf('silentStruggle')), ['62:0', '87:1'])
  })
})

describe('機能7：警戒レベル — 位置の速さで、乗り物の中かどうかを決める（#82）', () => {
  // busWaitAndRide：歩く（〜70秒）→ 手に持ってバスを待つ（〜190秒）→ バス（190〜380秒。停留所で止まる 275〜295秒）
  // → 降りる停留所で止まる（380〜388秒）→ 降りて歩く（388〜428秒）。速さ（GPS）は 1秒ごと
  it('速さがあれば、バス待ち（手の震えが小さな揺れ）は乗り物の中にならず、上げられるまま', async () => {
    const { ticks } = await runScenario('busWaitAndRide')
    const waiting = between(ticks, 70, 189.5)
    assert.ok(waiting.every((t) => t.transport.mode !== 'vehicle' && !t.alert.gated))
    // 手の震えは、0.5秒ごとの見分けでは「小さな揺れ」のまま（動きだけでは区別できない、の再現）
    const vehicleLike = waiting.filter((t) => t.activity === 'smallShake').length
    assert.ok(vehicleLike / waiting.length > 0.9, `小さな揺れ ${vehicleLike}/${waiting.length}`)
  })

  it('速さがなければ（位置の許可がない）、同じバス待ちが乗り物の中になる（#82 より前の実機の誤り）', async () => {
    const recording = synthesizeScenario('busWaitAndRide')
    delete recording.speed
    const { ticks } = await runRecording(recording)
    // 待ち始めて 8.5秒（78.5秒）で、乗り物の中になる（歩き終わりの 1.5秒は「歩く」のまま保つ。#83）
    assert.ok(between(ticks, 78.5, 189.5).every((t) => t.transport.mode === 'vehicle'))
  })

  it('バスに乗っている間（停留所の停車も含む）は乗り物の中で、止まってから歩く速さが 20秒続くと出る。レベルはずっと Lv.0', async () => {
    const { ticks, states } = await runScenario('busWaitAndRide')
    assert.deepEqual(changes(states), ['62:0'])
    const enter = ticks.find((t) => t.transport.mode === 'vehicle')!.t
    const exit = ticks.find((t) => t.t > enter && t.transport.mode !== 'vehicle')!.t
    // 190秒から時速 20km が 10秒。速さは同じ時刻の動きの判定のあとに届くので、効くのは次の 0.5秒から
    assert.equal(enter, 200.5)
    // 380〜387秒に時速 0km（止まった）。388秒から時速 4km が 20件（388〜407秒）。入るときと同じく、効くのは次の 0.5秒から
    assert.equal(exit, 407.5)
    assert.ok(between(ticks, 190.5, 407).every((t) => t.alert.gated)) // 速さが効くのは 190.5秒から
  })
})

/**
 * [ポケット・バッグの中で歩く]（#83）
 * 実機（2026-12-22）では、ポケット・バッグの中で歩くと、左右の足の揺れの違いでリズムが半分に見え、
 * 揺れ（4〜5 m/s²）・回転（70〜90 度/秒）が大きいので、歩いているのに「もみ合い」と判定された（10秒に最大 18回）。
 * もみ合いは、乗り物の中でも上げるのを再開させ、乗り物から降りたかの判定（#82）も遅らせる。
 * 合成の「ポケットで歩く」（揺れ・回転を実機の値に合わせた）を流して、歩いている間に「もみ合い」が出ないことを担保する。
 */
describe('機能7：警戒レベル — ポケット・バッグの中で歩く（#83）', () => {
  it('ポケットで歩き続けても、「もみ合い」と判定せず、ずっと Lv.0', async () => {
    const { ticks, states } = await runRecording(synthesize([{ durationSec: 180, gait: 'pocketWalk', sound: 'street' }]))
    // 窓が埋まる最初の 2秒を除く
    const struggles = between(ticks, 2.5, 180).filter((t) => t.activity === 'largeShake')
    assert.deepEqual(struggles.map((t) => t.t), [])
    assert.deepEqual(changes(states), ['62:0'])
  })
})

/**
 * [手に持って腕を振って歩く]（#120、ADR-006 の追記）
 * 実機（12/26・12/27）で、手に持って腕を振って歩くと、歩くリズムが取れず、もみ合いと判定された（12/27 は 120回中 100回）。
 * もみ合いは乗り物の中でも上げてよい動きで、普段の状態としても覚えない。
 * 回転が 2歩ごとにくり返し、歩く速さで進んでいれば「歩く」に見直すことを担保する。
 * 速さが分からない間（地下・屋内）は、見逃しを避けるため、もみ合いのままにする（PM 2026-12-27）
 */
describe('機能7：警戒レベル — 手に持って腕を振って歩く（#120）', () => {
  it('歩く速さなら、もみ合いにせず「歩く」。Lv.2 にはならない。持ち方が変わった直後の Lv.1 は、覚え直すと Lv.0 に戻る', async () => {
    const { ticks, states } = await runScenario('swingWalk')
    const swinging = between(ticks, 72, 190)
    assert.ok(swinging.every((t) => t.rawActivity === 'largeShake' || t.rawActivity === 'walk'), '①は、大きな揺れ（見直す前）')
    assert.deepEqual(swinging.filter((t) => t.activity === 'largeShake').map((t) => t.t), [])
    assert.ok(states.every((s) => s.level !== 2))
    assert.equal(states.at(-1)!.level, 0)
  })

  it('速さが分からなければ、もみ合いのまま（見逃しを避ける向き）', async () => {
    const withoutSpeed = synthesize([
      { durationSec: 70, gait: 'walk', sound: 'street' },
      { durationSec: 30, gait: 'swingWalk', sound: 'street' },
    ])
    const { ticks } = await runRecording(withoutSpeed)
    assert.ok(between(ticks, 75, 100).every((t) => t.activity === 'largeShake'))
  })

  it('歩いている途中につかまれて叫ぶと、速さが歩く速さのまま残っていても、今までどおり 2秒以内に Lv.2', async () => {
    const { ticks, states } = await runScenario('grabbedWhileWalking')
    // 見直しで「歩く」に変えた 0.5秒がない（回転が不規則なため）
    assert.deepEqual(ticks.filter((t) => t.rawActivity === 'largeShake' && t.activity !== 'largeShake').map((t) => t.t), [])
    const lv2 = states.find((s) => s.level === 2)
    assert.ok(lv2 && lv2.t <= 72, `${lv2?.t}`)
  })
})

/**
 * [腕を振って歩き出した直後に、大きな音]（#102）
 * 実機（12/23）で、歩き出してスマホを振った直後に大きな音が入り、Lv.2 が 21秒出た。振り始めは、腕振りがまだ
 * 普段の状態に入っておらず、動きが外れる。腕を振って歩いていると見直したら、その動きの外れを Lv.2 に数えないことを担保する。
 * 腕振りでない動き（つかまれる）は、上の grabbedWhileWalking のとおり、今までどおり Lv.2 になる
 */
describe('機能7：警戒レベル — 腕を振って歩き出した直後に、大きな音（#102）', () => {
  it('腕を振って歩いていると見直すので、Lv.1 止まり。Lv.2 にはならない', async () => {
    const { ticks, states } = await runScenario('swingWalkThenLoud')
    assert.ok(between(ticks, 72, 80).some((t) => t.rawActivity === 'largeShake' && t.activity === 'walk'), '見直しが起きている')
    assert.ok(states.every((s) => s.level !== 2))
    assert.ok(states.some((s) => s.level === 1), '大きな音と振り始めで、Lv.1 にはなる')
  })
})

/**
 * [持ち方が変わる]（#91）
 * 実機では、持ち方は道中で変わる（手・ポケット・バッグ。PM 2026-12-21）。「普段の状態」が最初の持ち方のままだと、
 * 持ち替えたあと、ずっと Lv.1 から戻らなかった（#91 より前は 92秒から 216.5秒まで Lv.1、302秒からまた Lv.1）。
 * 外れた値も 30秒遅らせて覚えるので、新しい持ち方に追いつき、Lv.2 にはならないことを担保する。
 * 初めての持ち替えの Lv.1（控えめな通知音とバイブ）は、30秒＋覚え直すまでの十数秒は残る（PM 2026-12-24 に了承）
 */
describe('機能7：警戒レベル — 手 → ポケット → 手 → ポケットと持ち替えて歩く（#91）', () => {
  it('初めてポケットに入れた 90秒から約45秒だけ Lv.1。Lv.2 にはならず、2回目からの持ち替えでは上がらない', async () => {
    assert.deepEqual(changes(await levelsOf('switchHolding')), ['62:0', '92:1', '136:0'])
  })
})

/**
 * 機能7：スマホを操作している間（#103）。操作中は、Lv.2 の「動き」から傾きの変化だけを外す。
 * 歩きスマホはひったくり・声かけで狙われやすいので、操作中でも、つかまれる・もみ合うは今までどおり上がることを確かめる
 * （ローカル LLM が挙げた「腕を引かれる・両手で抵抗する」場面。docs/pm/spike-41-local-llm.md）。
 */
describe('機能7：警戒レベル — スマホを操作している間（#103）', () => {
  /** 最初から最後まで、このアプリが前に出ている（画面を見ながら歩く）ことにして流す */
  const whileHandling = (name: ScenarioName) => ({ ...synthesizeScenario(name), handling: [{ t: 0, action: 'visible' as const }] })

  it('操作中でも、つかまれてもみ合い、叫ぶ（85秒）：2秒後に Lv.2（操作していないときと同じ）', async () => {
    const { states } = await runRecording(whileHandling('grabbedAfterStop'))
    assert.deepEqual(changes(states), ['62:0', '87:2'])
    assert.ok(states.filter((s) => s.level !== null).every((s) => s.handling))
  })

  it('操作中でも、急に走り出して叫ぶ（70秒）：Lv.2 まで上がる', async () => {
    const { states } = await runRecording(whileHandling('suddenRunAndScream'))
    assert.equal(Math.max(...states.map((s) => s.level ?? 0)), 2)
  })

  it('操作中に、声を出さずにもみ合う：Lv.1（音がないので Lv.2 にしないのは、操作していないときと同じ）', async () => {
    assert.deepEqual(changes((await runRecording(whileHandling('silentStruggle'))).states), ['62:0', '87:1'])
  })
})

/**
 * 機能7：机などに置いたスマホ（#147）。実機（12/23 19:53、机に 71分）で、置いたスマホに物が当たって Lv.2 が出た。
 * 置いてある（揺れも回転もほぼ 0 が 30秒）間は上げない。手に取って歩き出したら、元の判定に戻ることも確かめる。
 */
describe('機能7：警戒レベル — 机などに置いたスマホ（#147）', () => {
  it('置いて 1分後に物が当たる（132秒、大きな揺れと大きな音）：Lv.0 のまま。置いてあると見分けなければ Lv.2', async () => {
    assert.deepEqual(changes(await levelsOf('deskBump')), ['62:0'])
    const { ticks } = await runRecording(synthesizeScenario('deskBump'), undefined, { placement: { enterSec: Infinity } })
    assert.equal(Math.max(...ticks.map((t) => t.alert.level ?? 0)), 2)
  })

  it('手に取って歩き出し、立ち止まったところをつかまれて叫ぶ（175秒）：今までどおり 2秒後に Lv.2', async () => {
    const recording = synthesize([
      { durationSec: 70, gait: 'walk', sound: 'street' },
      { durationSec: 60, gait: 'desk', sound: 'street' },
      { durationSec: 30, gait: 'walk', sound: 'street' },
      { durationSec: 15, gait: 'still', sound: 'street' },
      { durationSec: 6, gait: 'struggle', sound: 'scream', label: 'grabbed' },
    ])
    const { ticks, states } = await runRecording(recording)
    assert.ok(between(ticks, 102, 129).every((t) => t.placed), '机の上では置いてある')
    assert.ok(between(ticks, 136, 180).every((t) => !t.placed), '手に取って 5秒で、置いてある状態を抜ける')
    assert.deepEqual(changes(states).filter((c) => c.endsWith(':2')), ['177:2'])
  })
})
