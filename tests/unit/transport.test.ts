/**
 * 移動手段（src/core/transport.ts）のテスト。ADR-006 の ②。
 *
 * [このファイルが担保すること]（Issue #56・#82・#93・#90）
 * - 速さが分からないとき：直近 10秒の 6割以上が小さな揺れだと「乗り物」。5秒続けて歩くまで、乗り物のまま
 * - 速さが分かるとき（#82）は速さで入り、止まった（時速 2km 未満が 5秒）あとに歩く速さが 20秒続くか、遅いまま 2分で出る。
 *   停車中のバスの振動が歩行のリズムに見えても、渋滞で歩く速さで進んでも、降りたとみなさない（実機 2026-12-23、#90）
 * - 移動手段の判定に、もみ合いを使わない（ADR-006。スマホの操作がもみ合いに見えても、降りた判定に響かない）
 * - 速さで乗り物に入ったあとに速さが途切れたら（トンネル・地下）、10分は動きでは出ない。動きだけで入ったときは保たない（#90）
 * - 精度の悪い（50m 以上の）速さ 0 は「分からない」として扱う（地下。#129）。精度のよい 0・精度の分からない 0 は今までどおり
 * - 見守りを始めた直後は「分からない」
 * - 速さが分からないとき、「小さな揺れ」が 1秒続いてから「乗り物で動いている」とみなす。
 *   止まっていた人が歩き出した瞬間の 0.5秒だけの「小さな揺れ」で、上げるのを休まないため（#73）
 *
 * 単体テスト：今の動き（motionActivity.ts の結果）を手で並べて渡す。動きの見分け方（リズムの取りこぼしの保持など）
 * には依存しない。合成シナリオ（電車・バス・信号で立ち止まる）での動きは、結合テスト
 * tests/integration/alert-level.test.ts で確かめる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Activity } from '../../src/core/motionActivity.ts'
import { TransportTracker, type TransportState } from '../../src/core/transport.ts'

/** [秒数, 動き] の並びを 0.5秒ごとに流し、移動手段の並びを返す */
function run(tracker: TransportTracker, plan: [number, Activity][]) {
  const states: TransportState[] = []
  let t = 0
  for (const [sec, activity] of plan) {
    for (let i = 0; i < sec * 2; i++, t += 0.5) states.push(tracker.push(t, activity))
  }
  return states
}

const inVehicle = (s: TransportState) => s.mode === 'vehicle'

describe('TransportTracker：乗り物の中（速さが分からないとき）', () => {
  it('見守りを始めて 10秒（動きの窓が埋まるまで）は「分からない」。そのあとは歩き', () => {
    const states = run(new TransportTracker(), [[15, 'still']])
    assert.equal(states.find((s) => s.t === 9)!.mode, 'unknown')
    assert.equal(states.find((s) => s.t === 9.5)!.mode, 'foot') // 20件目
    assert.ok(states.every((s) => s.by === 'motion'))
  })

  it('小さな揺れが 10秒続くと、乗り物の中になる。その前でも、小さな揺れが 1秒続けば「乗り物で動いている」', () => {
    // 乗った直後、「乗り物の中」と決まるまでの 10秒に、走行音で上がらないようにする
    const states = run(new TransportTracker(), [
      [30, 'walk'],
      [20, 'smallShake'],
    ])
    assert.equal(states.find((s) => s.t === 30)!.movingByVehicle, false) // 0.5秒だけでは、まだ
    const riding = states.filter((s) => s.t >= 30.5)
    assert.ok(riding.every((s) => s.movingByVehicle))
    assert.equal(inVehicle(states.find((s) => s.t === 35)!), false)
    assert.equal(inVehicle(states.find((s) => s.t === 35.5)!), true) // 直近 10秒（20件）のうち 12件（6割）
  })

  it('止まっていた人が歩き出す瞬間の、0.5秒だけの「小さな揺れ」では、乗り物で動いているとみなさない（#73）', () => {
    // 合成シナリオ「信号で 40秒立ち止まる」の 110.5秒で起きた並び。動きの窓（2秒）に、止まっている間と歩き始めが混ざる
    const states = run(new TransportTracker(), [
      [30, 'walk'],
      [40, 'still'],
      [0.5, 'smallShake'],
      [30, 'walk'],
    ])
    assert.ok(states.every((s) => !s.movingByVehicle))
    assert.ok(states.filter((s) => s.t >= 10).every((s) => s.mode === 'foot')) // 最初の 10秒は「分からない」
  })

  it('乗り物の中で停車して止まっても、段差で一瞬「歩く」に見えても、乗り物の中のまま', () => {
    const states = run(new TransportTracker(), [
      [30, 'walk'],
      [20, 'smallShake'],
      [20, 'still'],
      [2, 'walk'],
      [20, 'smallShake'],
    ])
    assert.ok(states.filter((s) => s.t >= 40).every(inVehicle))
  })

  it('降りて 5秒続けて歩くと、乗り物の中から出て、歩きになる', () => {
    const states = run(new TransportTracker(), [
      [30, 'walk'],
      [30, 'smallShake'],
      [10, 'walk'],
    ])
    assert.equal(inVehicle(states.find((s) => s.t === 64)!), true) // 歩いて 4.5秒
    assert.equal(states.find((s) => s.t === 64.5)!.mode, 'foot') // 歩いて 5秒
  })

  it('大きな揺れが続いても、乗り物の中のまま（移動手段の判定に、もみ合いを使わない。ADR-006）', () => {
    // 車内でつかまれたときに上げてよいかは、risePolicy.ts が決める（もみ合いなら、乗り物の中でも上げてよい）
    const states = run(new TransportTracker(), [
      [30, 'walk'],
      [30, 'smallShake'],
      [10, 'largeShake'],
    ])
    // もみ合いは 60秒から
    assert.ok(states.filter((s) => s.t >= 60).every(inVehicle))
  })
})

/**
 * [速さが分かるとき]（Issue #82、ADR-003 の ①）
 * 実機で、バス待ち（スマホを手に持って立つ）の揺れが、バスの中と同じ範囲になり、「乗り物の中」と誤った。
 * 速さ（GPS が直接はかった値）が分かる間は、速さで乗り物の中かどうかを決める。
 *
 * 計画は [秒数, 動き, 速さ(km/h)]。速さは 1秒ごとに渡す。null は「位置は届いたが速さがない」、
 * undefined は「位置が届かない」（地下・許可がない）。
 */
type SpeedPlan = [number, Activity, number | null | undefined][]

function runWithSpeed(tracker: TransportTracker, plan: SpeedPlan) {
  const states = []
  let t = 0
  for (const [sec, activity, kmh] of plan) {
    for (let i = 0; i < sec * 2; i++, t += 0.5) {
      // 1秒ごと（t が整数のとき）に速さを渡す
      if (Number.isInteger(t) && kmh !== undefined) tracker.pushSpeed({ t, speedMps: kmh === null ? null : kmh / 3.6 })
      states.push(tracker.push(t, activity))
    }
  }
  return states
}

describe('TransportTracker：速さが分かるとき（#82）', () => {
  it('バス待ち：揺れが乗り物らしくても、遅ければ乗り物の中にならず、歩きのまま', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [100, 'smallShake', 0], // 手に持って立つ（実機の揺れ 0.10〜0.32 は、合成の「小さな揺れ」と同じ範囲）
    ])
    const waiting = states.filter((s) => s.t >= 30)
    assert.ok(waiting.every((s) => s.mode === 'foot' && s.by === 'speed' && !s.movingByVehicle))
    assert.equal(states.at(-1)!.speedMps, 0)
  })

  it('時速 20km 以上が 10秒続くと乗り物の中。その前でも、速い間は「乗り物で動いている」', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [30, 'smallShake', 30],
    ])
    const riding = states.filter((s) => s.t >= 30)
    assert.ok(riding.every((s) => s.movingByVehicle))
    assert.equal(inVehicle(states.find((s) => s.t === 39.5)!), false)
    assert.equal(inVehicle(states.find((s) => s.t === 40)!), true) // 30秒から 40秒まで、速さが 11回
  })

  it('バスの中：停留所・信号で止まり、振動で歩行のリズムがずっと出ても、乗り物の中のまま（実機 2026-12-23）', () => {
    // 実機では、止まったバスの振動から歩行のリズムが 7割以上取れ、「遅い 15秒の 7割が歩く・走る」の規則で
    // 停車のたびに「降りた」と誤った（#90）。降りたかは、速さ（止まってから歩く速さ）だけで見る
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [30, 'smallShake', 30],
      [60, 'walk', 0], // 1分の停車。ずっと歩行のリズム
      [30, 'smallShake', 30],
      [30, 'largeShake', 1], // 停車中につかまれた・揺れた（もみ合い）も、降りた判定に使わない
      [10, 'smallShake', 30],
    ])
    assert.ok(states.filter((s) => s.t >= 40).every(inVehicle))
  })

  it('渋滞：止まらずに歩く速さでのろのろ進んでも、乗り物の中のまま', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [30, 'smallShake', 30],
      [60, 'smallShake', 6],
      [10, 'smallShake', 30],
    ])
    assert.ok(states.filter((s) => s.t >= 40).every(inVehicle))
  })

  it('降りる：止まって（時速 2km 未満が 5秒以上）から、歩く速さが 20秒続くと出る', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [60, 'smallShake', 30],
      [8, 'still', 0], // 停留所で止まり、ドアまで（90〜97秒）
      [30, 'walk', 4], // 98秒から歩く速さ
    ])
    assert.equal(inVehicle(states.find((s) => s.t === 116.5)!), true) // 歩く速さの 19件目まで
    assert.equal(states.find((s) => s.t === 117)!.mode, 'foot') // 20件目（98〜117秒）
  })

  it('止まった時間が 5秒に届かなければ（信号で一瞬止まって、のろのろ進む）、乗り物の中のまま', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [60, 'smallShake', 30],
      [4, 'still', 0],
      [40, 'smallShake', 5],
    ])
    assert.ok(states.filter((s) => s.t >= 40).every(inVehicle))
  })

  it('止まったあとに一度走り出せば（時速 9km 以上）、前に止まったことは数えない', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [60, 'smallShake', 30],
      [10, 'still', 0], // 停留所
      [10, 'smallShake', 25], // また走り出す
      [40, 'smallShake', 6], // 渋滞
    ])
    assert.ok(states.filter((s) => s.t >= 40).every(inVehicle))
  })

  it('歩き出してすぐ、GPS のぶれで一瞬 2km 未満になっても、止まったことは覚えていて、そこから 20秒で出る', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [60, 'smallShake', 30],
      [8, 'still', 0], // 90〜97秒
      [5, 'walk', 4], // 98〜102秒
      [1, 'walk', 1], // 103秒：ぶれ
      [30, 'walk', 4], // 104秒から、また歩く速さ
    ])
    assert.equal(inVehicle(states.find((s) => s.t === 122.5)!), true)
    assert.equal(states.find((s) => s.t === 123)!.mode, 'foot') // 104〜123秒の 20件
  })

  it('降りて、歩きながらスマホを操作しても（体の動きは「もみ合い」。実機 2026-12-22）、止まったあと歩く速さが 20秒続けば出る', () => {
    // 実機では、降りた直後の約40秒、時速 5〜7km なのに、回転が大きく、ずっと「もみ合い」だった（#91）。
    // 移動手段は、基本は位置の速さで決める（ADR-006）。体の動きによらず、歩く速さで出ることを担保する
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [60, 'smallShake', 30],
      [8, 'still', 0],
      [30, 'largeShake', 5],
    ])
    assert.equal(states.find((s) => s.t === 117)!.mode, 'foot')
  })

  it('降りたあと歩行のリズムが取れなくても（バッグの中）、止まったあと歩く速さが 20秒続けば出る', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [60, 'smallShake', 30],
      [8, 'smallShake', 0],
      [30, 'smallShake', 3],
    ])
    assert.equal(states.find((s) => s.t === 117)!.mode, 'foot')
  })

  it('歩く速さにも届かず（時速 2km 未満）、歩行のリズムも取れなければ、遅いまま 2分で出る', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [60, 'smallShake', 30],
      [130, 'smallShake', 1],
    ])
    assert.equal(inVehicle(states.find((s) => s.t === 209.5)!), true)
    assert.equal(inVehicle(states.find((s) => s.t === 210)!), false) // 遅くなった 90秒から 2分
  })

  it('速く走っても（時速 20km 以上）、走っている間は乗り物の中にならない', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [20, 'run', 22],
    ])
    assert.ok(!states.some(inVehicle))
  })

  it('地下で位置が届かなくなったら、10秒後から動きで判定する。乗り物の中は、そのまま続く', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [30, 'smallShake', 40],
      [60, 'smallShake', undefined], // 地下に入った
    ])
    const underground = states.filter((s) => s.t >= 60)
    assert.ok(underground.every(inVehicle))
    assert.equal(states.find((s) => s.t === 69)!.speedMps, 40 / 3.6) // 最後の速さ（59秒）から 10秒以内
    assert.equal(states.find((s) => s.t === 69.5)!.speedMps, null)
  })

  it('速さの付いていない位置（null）は、「分からない」として扱い、前の速さを消さない', () => {
    const tracker = new TransportTracker()
    tracker.pushSpeed({ t: 0, speedMps: 1 })
    tracker.pushSpeed({ t: 1, speedMps: null })
    assert.equal(tracker.push(1, 'still').speedMps, 1)
  })
})


/**
 * [速さが途切れたとき]（Issue #90、PM 2026-12-24）
 * 12/23 のバスの記録から速さを消して再生すると、車内の振動から歩行のリズムが最長 55秒続き、動きだけの「5秒歩く」で
 * 乗り物と徒歩が何十回も入れ替わった。速さで乗り物に入ったあとに速さが途切れたら（トンネル・地下）、10分は乗り物のまま保ち、
 * 速さが戻ったら、速さの規則で降りたかを決める。RSpec なら context '速さが途切れたとき' にあたる。
 */
describe('TransportTracker：速さが途切れたとき（トンネル・地下。#90）', () => {
  it('速さで乗り物に入ったあと途切れたら、振動で歩行のリズムが 55秒続いても乗り物のまま。速さが戻れば、止まって歩く速さ 20秒で出る', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [30, 'smallShake', 40], // 40秒に乗り物の中
      [55, 'walk', undefined], // トンネル。振動から歩行のリズム（実機のバスで最長 55秒）
      [20, 'smallShake', 40], // トンネルを出て、速さが戻る
      [10, 'still', 0], // 駅に止まる
      [30, 'walk', 4], // 降りて歩く
    ])
    assert.ok(states.filter((s) => s.t >= 40 && s.t < 164).every(inVehicle))
    // 止まって 5秒（140秒）のあと、歩く速さが 145秒から 20回（164秒）
    assert.equal(states.find((s) => s.t === 164)!.mode, 'foot')
  })

  it('保つのは、速さが分からなくなってから 10分まで。そのあとは、動きで判定する（5秒歩けば出る）', () => {
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', 4],
      [30, 'smallShake', 40],
      [60, 'smallShake', undefined], // 最後の速さは 59秒。69.5秒から「分からない」
      [600, 'walk', undefined], // 地下の駅を歩き続ける
    ])
    assert.ok(inVehicle(states.find((s) => s.t === 669)!)) // 歩いて 549秒たっても、保つ間は出ない
    assert.equal(states.find((s) => s.t === 669.5)!.mode, 'foot') // 69.5 ＋ 600 秒
  })

  it('速さが一度も分からないまま、動きだけで乗り物に入ったときは保たない（今までどおり 5秒歩けば出る）', () => {
    // 動きだけの判定は、歩いているのを乗り物と誤ることがある（12/23 の記録で速さを全部消すと、徒歩・待つの 74〜433秒）。
    // 保つと、その誤りが 10分続き、警戒レベルが上がらなくなる
    const states = runWithSpeed(new TransportTracker(), [
      [30, 'walk', undefined],
      [20, 'smallShake', undefined], // 35.5秒に乗り物の中
      [10, 'walk', undefined],
    ])
    assert.ok(inVehicle(states.find((s) => s.t === 54)!))
    assert.equal(states.find((s) => s.t === 54.5)!.mode, 'foot') // 50秒から歩いて 5秒
  })
})

describe('TransportTracker：精度の悪い速さ 0（地下。#129）', () => {
  /** [秒数, 動き, 速さ(km/h), 精度(m)] を流す。速さは 1秒ごと */
  function runWithAccuracy(tracker: TransportTracker, plan: [number, Activity, number, number | undefined][]) {
    const states: TransportState[] = []
    let t = 0
    for (const [sec, activity, kmh, accuracyM] of plan) {
      for (let i = 0; i < sec * 2; i++, t += 0.5) {
        if (Number.isInteger(t)) tracker.pushSpeed({ t, speedMps: kmh / 3.6, accuracyM })
        states.push(tracker.push(t, activity))
      }
    }
    return states
  }

  it('精度 100m の 0 は「分からない」。速さが古くなったあとは、動きで決める（小さな揺れで乗り物になる）', () => {
    // 地下鉄の中：速さは 0・精度 100m で届き続ける（12/25・12/26 の記録）。0 を信じると、ずっと「止まっている（徒歩）」
    const states = runWithAccuracy(new TransportTracker(), [
      [30, 'walk', 4, 5],
      [60, 'smallShake', 0, 100],
    ])
    const underground = states.filter((s) => s.t >= 41)
    assert.ok(underground.every((s) => s.by === 'motion' && s.speedMps === null)) // 最後の確かな速さ（29秒）から 10秒で古くなる
    assert.ok(inVehicle(states.at(-1)!))
  })

  it('精度 10m の 0 は、今までどおり「止まっている」。小さな揺れでも、乗り物にならない（バス待ち）', () => {
    const states = runWithAccuracy(new TransportTracker(), [
      [30, 'walk', 4, 5],
      [60, 'smallShake', 0, 10],
    ])
    assert.ok(states.filter((s) => s.t >= 30).every((s) => s.by === 'speed' && s.mode === 'foot'))
  })

  it('精度の分からない 0 は、今までどおり 0 として使う（精度を残す前の記録・合成データ）', () => {
    const states = runWithAccuracy(new TransportTracker(), [
      [30, 'walk', 4, undefined],
      [60, 'smallShake', 0, undefined],
    ])
    assert.ok(states.filter((s) => s.t >= 30).every((s) => s.by === 'speed' && s.mode === 'foot'))
  })

  it('境目の 50m はオプションで変えられる。既定では 50m ちょうどから「分からない」', () => {
    const at = (accuracyM: number, options = {}) =>
      runWithAccuracy(new TransportTracker(options), [[30, 'walk', 0, accuracyM]]).at(-1)!.by
    assert.equal(at(49), 'speed')
    assert.equal(at(50), 'motion')
    assert.equal(at(50, { unreliableZeroAccuracyM: 80 }), 'speed')
  })

  it('精度が悪くても、0 でない速さはそのまま使う（地上の悪い精度で動いている）', () => {
    const states = runWithAccuracy(new TransportTracker(), [[30, 'walk', 4, 100]])
    assert.equal(states.at(-1)!.by, 'speed')
  })
})
