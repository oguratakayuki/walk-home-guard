/**
 * 警戒レベルの状態機械（src/core/alertLevel.ts）のテスト。
 *
 * [このファイルが担保すること]（Issue #10 の完了の条件）
 * - 単発のスパイク（0.5秒だけの大きな値）では、レベルが上がらない
 * - 閾値の境目でスコアが上下しても、レベルが行き来しない（ヒステリシス）
 * - 解除したあと、同じ出来事が続いている間は上がらない（クールダウン）。
 *   ただし、収まったあとの新しい出来事では上がる（本当の危険を見逃さない）
 * - Lv.2 は、音と動きの両方が直近 3秒に閾値を超えたときだけ（片方だけなら Lv.1 止まり）
 * - 歩いて移動していない間（riseAllowed が false）は上げない。下がる・解除はできる（#56）
 * - Lv.2 の「動き」は、傾きの変化を除いたまとまりで見る（#113）。傾きだけが外れても Lv.1 止まり
 * - Lv.2 の「音」は、大きさと急な変化だけのまとまりで見る（#120）。高い音の割合だけが外れても Lv.1 止まり
 * - 腕を振って歩いていると見直したら（motionExplained）、それまでの動きの超えを Lv.2 に数えない（#102）。
 *   見直しが終われば、新しい動きの超えはまた数える（そのあとにつかまれても見逃さない）
 *
 * 単体テスト：異常スコア（AnomalyResult）を手で作って渡し、状態の移り方だけを確かめる。
 * 合成シナリオ（走り出す＋叫び声・クラクションなど）でのレベルの動きは、結合テスト
 * tests/integration/alert-level.test.ts で確かめる。RSpec でいえば、状態遷移の model spec。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { type AlertLevel, AlertLevelMachine, type AlertState } from '../../src/core/alertLevel.ts'
import type { AnomalyResult } from '../../src/core/anomaly.ts'

const T = 30 // 全体の閾値
const TA = 20 // 音の閾値
const TM = 20 // 動きの閾値

/**
 * 異常スコアを作る。ratio は全体の d² の閾値に対する倍率。
 * audio・motion は、それぞれのまとまりが閾値を超えたか。audio は、音の全部（audio）と、大きさと急な変化だけ
 * （audioLoud。Lv.2 の既定、#120）の両方に同じ値を入れる（叫び声のように、大きさも外れた場面）。
 * motion は、動きの全部（motion）と、傾きの変化を除いたもの
 * （motionWithoutTilt。Lv.2 の既定、#113）の両方に同じ値を入れる（傾き以外の動きが超えた場面）
 */
function score(t: number, ratio: number, audio = false, motion = false): AnomalyResult {
  return {
    t,
    calibrating: false,
    calibrationLeftSec: 0,
    d2: ratio * T,
    pValue: 1,
    threshold: T,
    z: [],
    baselineUpdated: ratio < 1,
    lateLearned: 0,
    groups: [
      { name: 'audio', d2: audio ? 10 * TA : 1, threshold: TA },
      { name: 'audioLoud', d2: audio ? 10 * TA : 1, threshold: TA },
      { name: 'motion', d2: motion ? 10 * TM : 1, threshold: TM },
      { name: 'motionWithoutTilt', d2: motion ? 10 * TM : 1, threshold: TM },
    ],
  }
}

/**
 * 0.5秒ごとのスコアの並びを流し、レベルの並びを返す。
 * steps の各要素は [倍率, 音が超えたか, 動きが超えたか]
 */
function run(machine: AlertLevelMachine, steps: [number, boolean?, boolean?][], startT = 60): AlertState[] {
  return steps.map(([ratio, audio, motion], i) => machine.push(score(startT + i * 0.5, ratio, audio, motion)))
}

const levels = (states: AlertState[]): (AlertLevel | null)[] => states.map((s) => s.level)

/** 同じ値を n 回くり返す。Ruby の Array.new(n, value) */
function repeat<T>(n: number, value: T): T[] {
  return Array.from({ length: n }, () => value)
}

const NORMAL: [number] = [0.2] // 普段（閾値の 0.2倍）
const BOTH: [number, boolean, boolean] = [50, true, true] // 音と動きの両方が大きく外れた

describe('AlertLevelMachine：キャリブレーション', () => {
  it('キャリブレーション中はレベルなし（null）。終わると Lv.0 になり、changed が true', () => {
    const machine = new AlertLevelMachine()
    const calibrating = machine.push({ ...score(1, 0), calibrating: true })
    assert.equal(calibrating.level, null)
    assert.equal(calibrating.changed, false)
    const first = machine.push(score(60, 0.2))
    assert.equal(first.level, 0)
    assert.equal(first.changed, true)
  })
})

describe('AlertLevelMachine：単発のスパイクでは上がらない', () => {
  it('普段の中に、閾値の 1000倍が 0.5秒だけ来ても Lv.0 のまま', () => {
    // 対数にして上限（100倍）で抑え、ならすので、1回の巨大な値で閾値を超えない
    const machine = new AlertLevelMachine()
    const states = run(machine, [...repeat(10, NORMAL), [1000, true, true], ...repeat(10, NORMAL)])
    assert.ok(states.every((s) => s.level === 0), JSON.stringify(levels(states)))
  })

  it('同じ値が 1.5秒以上続くと Lv.1 に上がる', () => {
    const machine = new AlertLevelMachine()
    const states = run(machine, [...repeat(10, NORMAL), ...repeat(6, [5] as [number])])
    assert.equal(states.at(-1)!.level, 1)
  })
})

describe('AlertLevelMachine：境目で行き来しない（ヒステリシス）', () => {
  it('Lv.1 に上がったあと、スコアが閾値の 0.8倍と 1.2倍を行き来しても、Lv.1 のまま', () => {
    // 上げる閾値は 1倍、下げる閾値は 0.5倍。その間を行き来する限り、レベルは変わらない
    const machine = new AlertLevelMachine()
    run(machine, [...repeat(5, NORMAL), ...repeat(8, [3] as [number])])
    const wobble = run(
      machine,
      Array.from({ length: 30 }, (_, i): [number] => [i % 2 === 0 ? 0.8 : 1.2]),
      70,
    )
    assert.ok(wobble.every((s) => s.level === 1), JSON.stringify(levels(wobble)))
    assert.ok(wobble.every((s) => !s.changed))
  })

  it('下げる閾値（0.5倍）を 3秒続けて下回ると、1段ずつ下がる（Lv.2 → Lv.1 → Lv.0）', () => {
    const machine = new AlertLevelMachine()
    run(machine, [...repeat(5, NORMAL), ...repeat(8, BOTH)])
    const states = run(machine, repeat(40, NORMAL), 70)
    const changes = states.filter((s) => s.changed).map((s) => s.level)
    assert.deepEqual(changes, [1, 0])
  })
})

describe('AlertLevelMachine：Lv.2 は音と動きの両方', () => {
  it('動きだけが大きく外れても、Lv.1 止まり（静かに走り出す）', () => {
    const machine = new AlertLevelMachine()
    const states = run(machine, [...repeat(5, NORMAL), ...repeat(20, [50, false, true] as [number, boolean, boolean])])
    assert.equal(Math.max(...states.map((s) => s.level ?? 0)), 1)
  })

  it('音だけが大きく外れても、Lv.1 止まり（クラクション）', () => {
    const machine = new AlertLevelMachine()
    const states = run(machine, [...repeat(5, NORMAL), ...repeat(20, [50, true, false] as [number, boolean, boolean])])
    assert.equal(Math.max(...states.map((s) => s.level ?? 0)), 1)
  })

  it('音が 2秒前に超え、今は動きだけでも、直近 3秒に両方あれば Lv.2（つかまれてから叫ぶ、のようなずれ）', () => {
    const machine = new AlertLevelMachine()
    const steps: [number, boolean?, boolean?][] = [
      ...repeat(5, NORMAL),
      [50, true, false],
      ...repeat(4, [50, false, true] as [number, boolean, boolean]), // 0.5〜2秒後は動きだけ
    ]
    assert.equal(run(machine, steps).at(-1)!.level, 2)
  })

  it('音が 4秒前で、今は動きだけなら、Lv.2 にしない（別々の出来事とみなす）', () => {
    const machine = new AlertLevelMachine()
    const steps: [number, boolean?, boolean?][] = [
      ...repeat(5, NORMAL),
      [50, true, false],
      ...repeat(7, [0.2] as [number]), // 3.5秒は普段どおり
      ...repeat(6, [50, false, true] as [number, boolean, boolean]),
    ]
    assert.equal(Math.max(...run(machine, steps).map((s) => s.level ?? 0)), 1)
  })
})

describe('AlertLevelMachine：解除とクールダウン', () => {
  it('解除すると Lv.0。同じ出来事が続いている間は、30秒たつまで上がらない', () => {
    const machine = new AlertLevelMachine()
    run(machine, [...repeat(5, NORMAL), ...repeat(8, BOTH)])
    const dismissed = machine.dismiss(66.5)
    assert.equal(dismissed.level, 0)
    assert.equal(dismissed.changed, true)
    // 解除した出来事が、そのまま 25秒続く
    const during = run(machine, repeat(50, BOTH), 67)
    assert.ok(during.every((s) => s.level === 0 && s.suppressed), JSON.stringify(levels(during)))
    // 30秒たっても続いていれば、もう一度上がる（解除が間違いだったときのため）
    const after = run(machine, repeat(12, BOTH), 92)
    assert.equal(after.at(-1)!.level, 2)
  })

  it('解除した出来事が収まったあと、30秒以内でも、新しい出来事では上がる', () => {
    const machine = new AlertLevelMachine()
    run(machine, [...repeat(5, NORMAL), ...repeat(8, BOTH)])
    machine.dismiss(66.5)
    // 6秒、普段どおりに戻る。ならしたスコアが下げる閾値を下回るまでに約3秒、
    // そこから 3秒続けて下回ると「収まった」とみなす。そのあと新しい出来事
    const states = run(machine, [...repeat(12, NORMAL), ...repeat(8, BOTH)], 67)
    assert.equal(states.at(-1)!.level, 2)
    assert.ok(states.at(-1)!.t < 66.5 + 30)
  })
})

describe('AlertLevelMachine：歩いて移動していない間は上げない（#56）', () => {
  it('riseAllowed が false の間は、音と動きが大きく外れても Lv.0 のまま（gated が true）。true になると上がる', () => {
    // 乗り物の中・長く座っている間に、車内放送やブレーキで上がらないようにする仕組み。
    // 止めるのは「上げる」だけ。許されたら、続いていた外れ具合でそのまま上がる
    const machine = new AlertLevelMachine()
    run(machine, repeat(4, NORMAL))
    const blocked = repeat(10, BOTH).map((s, i) => machine.push(score(62 + i * 0.5, ...s), false))
    assert.ok(blocked.every((s) => s.level === 0 && s.gated))
    const allowed = machine.push(score(67, ...BOTH), true)
    assert.equal(allowed.level, 2)
    assert.equal(allowed.gated, false)
  })

  it('riseAllowed が false でも、下がる・解除はできる（乗り物に乗ったら、警戒は自然に収まる）', () => {
    const machine = new AlertLevelMachine()
    run(machine, [...repeat(4, NORMAL), ...repeat(4, BOTH)])
    const fallen = repeat(20, NORMAL).map((s, i) => machine.push(score(64 + i * 0.5, ...s), false))
    assert.equal(fallen.at(-1)!.level, 0)
    assert.equal(machine.dismiss(80).level, 0)
  })
})

/** 音は超える。動きは、全部（motion）が超えるか・傾きを除いたもの（motionWithoutTilt）が超えるかを別に決める */
function scoreWithTilt(t: number, motion: boolean, withoutTilt: boolean): AnomalyResult {
  const base = score(t, 50, true, motion)
  const groups = base.groups.map((g) => (g.name === 'motionWithoutTilt' ? { ...g, d2: withoutTilt ? 10 * TM : 1 } : g))
  return { ...base, groups }
}
const maxLevel = (states: AlertState[]) => Math.max(...states.map((s) => s.level ?? 0))

/**
 * [傾きの変化は、Lv.2 の条件に入れない]（Issue #113）
 * 実機（2026-12-23）で、スマホを手に取る・ポケットから出し入れすると、傾きが 40〜80度変わり、同時にマイクがこすれる高い音が出て、
 * このアプリを見ていなくても Lv.2 になった（#103 の「操作中」では拾えない）。そこで、Lv.2 の「動き」はいつも傾きを除いて見る。
 * 全体のスコア（Lv.1）には傾きが残るので、傾きだけの変化でも Lv.1 にはなることも確かめる
 */
describe('AlertLevelMachine：傾きの変化は Lv.2 の条件に入れない（#113）', () => {
  /** 普段を 5回のあと、同じスコアを 20回流す */
  function runTilt(machine: AlertLevelMachine, motion: boolean, withoutTilt: boolean): AlertState[] {
    for (let i = 0; i < 5; i++) machine.push(score(60 + i * 0.5, 0.2))
    return Array.from({ length: 20 }, (_, i) => machine.push(scoreWithTilt(62.5 + i * 0.5, motion, withoutTilt)))
  }

  it('操作していなくても、傾きだけで動きが超え、音と重なっても Lv.2 にしない。Lv.1 にはなる', () => {
    assert.equal(maxLevel(runTilt(new AlertLevelMachine(), true, false)), 1)
  })

  it('傾きのほかの動き（揺れ・急な揺れ・回転）が超えれば Lv.2（つかまれる・もみ合う）', () => {
    assert.equal(maxLevel(runTilt(new AlertLevelMachine(), true, true)), 2)
  })

  it("motionGroup に 'motion' を渡せば、傾きだけでも Lv.2（#113 より前の決まり）", () => {
    assert.equal(maxLevel(runTilt(new AlertLevelMachine({ motionGroup: 'motion' }), true, false)), 2)
  })
})

/**
 * [スマホを操作している間]（Issue #103）
 * 実機で、記録のボタンを押す・記録を止めるために手に取ると、傾きの変化だけが大きく外れ、近くの音と重なって Lv.2 になった。
 * 操作中（handling が true）は、Lv.2 の「動き」を、傾きの変化を除いたまとまり（motionWithoutTilt）で見る。
 * #113 で、操作していなくても傾きを除くのが既定になったので、ここでは motionGroup に 'motion' を渡して、操作中の切り替えそのものを確かめる。
 * RSpec なら context '操作中' で、動きのまとまりを2つ（全部・傾きなし）持つスコアを渡す。
 */
describe('AlertLevelMachine：スマホを操作している間（#103）', () => {
  /** #113 より前の決まり（操作していなければ、傾きも Lv.2 の条件に入れる） */
  const withTiltOptions = { motionGroup: 'motion' }
  /** 普段を 5回のあと、同じスコアを 20回流す */
  function runHandling(handling: boolean, motion: boolean, withoutTilt: boolean): AlertState[] {
    const machine = new AlertLevelMachine(withTiltOptions)
    const states: AlertState[] = []
    for (let i = 0; i < 5; i++) states.push(machine.push(score(60 + i * 0.5, 0.2), true, handling))
    for (let i = 5; i < 25; i++) states.push(machine.push(scoreWithTilt(60 + i * 0.5, motion, withoutTilt), true, handling))
    return states
  }

  it('操作中に、傾きの変化だけで動きが超えても（ほかの動きは普段どおり）、音と重なって Lv.2 にしない。Lv.1 にはなる', () => {
    const states = runHandling(true, true, false)
    assert.equal(maxLevel(states), 1)
    assert.ok(states.every((s) => s.handling))
  })

  it('操作していなければ、同じスコアで Lv.2（今までどおり）', () => {
    assert.equal(maxLevel(runHandling(false, true, false)), 2)
  })

  it('操作中でも、傾きのほかの動き（揺れ・急な揺れ・回転）が超えれば Lv.2（つかまれる・もみ合う）', () => {
    assert.equal(maxLevel(runHandling(true, true, true)), 2)
  })

  it('操作を始める直前に、傾きだけで超えた分は、操作中の「直近 3秒」に数えない', () => {
    // 手に取る動き（傾き）が先に来て、そのあと画面がつく、の順。時刻はまとまりごとに覚えているので、前の分は持ち越さない
    const machine = new AlertLevelMachine(withTiltOptions)
    for (let i = 0; i < 5; i++) machine.push(score(60 + i * 0.5, 0.2))
    machine.push(scoreWithTilt(62.5, true, false), true, false)
    const states = [63, 63.5, 64, 64.5, 65].map((t) => machine.push({ ...scoreWithTilt(t, false, false) }, true, true))
    assert.ok(states.every((s) => !s.motionRecent))
  })
})

/** 動きと、音の全部（audio）は超える。大きさと急な変化だけ（audioLoud）が超えるかを別に決める */
function scoreWithPitchOnly(t: number, loud: boolean): AnomalyResult {
  const base = score(t, 50, true, true)
  const groups = base.groups.map((g) => (g.name === 'audioLoud' ? { ...g, d2: loud ? 10 * TA : 1 } : g))
  return { ...base, groups }
}

/**
 * [Lv.2 の音は、大きさと急な変化だけで見る]（Issue #120）
 * 実機（2026-12-25 の電車の中・12-27 の歩いている途中）で、スマホをポケットから出すと、布にこもっていた音が開けて、
 * 高い音の割合（centroidHz・highRatio）だけが大きく外れた。同時に揺れも外れるので、それだけで Lv.2 になった。
 * そこで、Lv.2 の「音」は、音の大きさ（snrDb）と急な変化（fluxDb）のまとまりで見る。全体のスコア（Lv.1）には残る
 */
describe('AlertLevelMachine：Lv.2 の音は、大きさと急な変化だけで見る（#120）', () => {
  function runAudio(machine: AlertLevelMachine, loud: boolean): AlertState[] {
    for (let i = 0; i < 5; i++) machine.push(score(60 + i * 0.5, 0.2))
    return Array.from({ length: 20 }, (_, i) => machine.push(scoreWithPitchOnly(62.5 + i * 0.5, loud)))
  }

  it('高い音の割合だけが外れ（スマホを出す）、動きと重なっても Lv.2 にしない。Lv.1 にはなる', () => {
    assert.equal(maxLevel(runAudio(new AlertLevelMachine(), false)), 1)
  })

  it('大きさか急な変化も外れれば（叫び声・物の壊れる音）、Lv.2', () => {
    assert.equal(maxLevel(runAudio(new AlertLevelMachine(), true)), 2)
  })

  it("audioGroup に 'audio' を渡せば、高い音の割合だけでも Lv.2（#120 より前の決まり）", () => {
    assert.equal(maxLevel(runAudio(new AlertLevelMachine({ audioGroup: 'audio' }), false)), 2)
  })
})

describe('AlertLevelMachine：腕を振って歩いていると見直したら、動きの超えを Lv.2 に数えない（#102）', () => {
  // 実機 2026-12-23 の場面：歩き出してスマホを振り始め（動きが超える）、直後に大きな音（音も超える）。
  // 1秒後に「腕を振って歩いている」と見直された（motionExplained）。
  type Step = [number, boolean, boolean, boolean] // [倍率, 音, 動き, 腕振りと見直したか]
  function runSteps(steps: Step[]): AlertState[] {
    const machine = new AlertLevelMachine()
    for (let i = 0; i < 5; i++) machine.push(score(60 + i * 0.5, 0.2))
    return steps.map(([ratio, audio, motion, explained], i) => machine.push(score(62.5 + i * 0.5, ratio, audio, motion), true, false, explained))
  }
  const swingStart: Step[] = [
    [50, false, true, false], // 振り始め：まだ見直していない
    [50, true, true, false], // 大きな音が重なる
  ]

  it('見直したあとは、直前の動きの超えも数えず、Lv.2 にしない。Lv.1 にはなる', () => {
    const states = runSteps([...swingStart, ...repeat(10, [50, true, true, true] as Step)])
    assert.equal(maxLevel(states), 1)
  })

  it('見直さなければ、同じ並びで Lv.2（#102 より前の振る舞い。つかまれた場面と同じ）', () => {
    const states = runSteps([...swingStart, ...repeat(10, [50, true, true, false] as Step)])
    assert.equal(maxLevel(states), 2)
  })

  it('見直しが終わってから、音と動きが両方超えれば Lv.2（腕振りのあとにつかまれても見逃さない）', () => {
    const states = runSteps([...swingStart, ...repeat(6, [50, true, true, true] as Step), ...repeat(6, [50, true, true, false] as Step)])
    assert.equal(states.at(-1)!.level, 2)
  })
})
