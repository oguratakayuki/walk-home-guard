/**
 * 判定ログ（src/core/activityLog.ts、#80）の単体テスト。
 *
 * 何を：0.5秒ごとの判定から、10秒ごとのまとめ・出来事・「乗り物の中とみなした」直前の値を行にすること。
 *       古い行を捨て、大きさが決まった上限に収まること。
 * 何のために：実機で「車に乗っていないのに乗り物と出る」原因を、移動のあとで確かめるため。
 *            ログが大きいと、スマホでのコピーで固まる（PM 2026-12-21）。
 * 何を担保するか：4時間記録しても、残るのは直近 3時間で、100KB に収まる。原因を見るのに要る値（リズム・揺れ・回転）が、
 *                乗り物とみなした直前の 10秒分そろっている。
 *
 * 判定の結果（PipelineTick）は、パイプラインを通さずに、要る項目だけを持つ偽物を作る（RSpec の double に近い）。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import type { Activity } from '../../src/core/motionActivity.ts'
import { ActivityLog } from '../../src/core/activityLog.ts'
import type { PipelineTick } from '../../src/core/pipeline.ts'

// 2026-12-21 09:00:00（日本時間）。時計の時刻の書き方を確かめるため、テストの間は TZ を固定する
process.env.TZ = 'Asia/Tokyo'
const START = Date.parse('2026-12-21T09:00:00+09:00')

interface FakeOptions {
  activity?: Activity
  inVehicle?: boolean
  gated?: boolean
  level?: 0 | 1 | 2 | null
  changed?: boolean
  stepHz?: number
  accelStd?: number
  gyroMean?: number
  /** 速さ（km/h）。既定は「分からない」 */
  speedKmh?: number
  /** 机などに置いてあるか（#147） */
  placed?: boolean
}

function tick(t: number, o: FakeOptions = {}): PipelineTick {
  // 要る項目だけを持つ偽物。`as unknown as` で、型の上では本物として扱う
  return {
    t,
    motion: { t, stepHz: o.stepHz ?? 1.8, accelStd: o.accelStd ?? 0.5, gyroMean: o.gyroMean ?? 10 },
    activity: o.activity ?? 'walk',
    placed: o.placed ?? false,
    transport: {
      t,
      mode: o.inVehicle ? 'vehicle' : 'foot',
      by: o.speedKmh === undefined ? 'motion' : 'speed',
      movingByVehicle: false,
      speedMps: o.speedKmh === undefined ? null : o.speedKmh / 3.6,
    },
    alert: { t, level: o.level ?? 0, changed: o.changed ?? false, gated: o.gated ?? false },
  } as unknown as PipelineTick
}

const kinds = (text: string) =>
  text
    .split('\n')
    .filter((l) => !l.startsWith('#'))
    .map((l) => l.split(' ')[0])

describe('ActivityLog：10秒ごとのまとめ', () => {
  it('10秒ごとに1行。動きの回数と、リズム・揺れ・回転の中央値/最大を、時計の時刻で書く', () => {
    const log = new ActivityLog(START)
    // 0〜9.5秒：歩く 12回・止まっている 8回
    for (let i = 0; i < 20; i++) log.push(tick(i * 0.5, i < 12 ? {} : { activity: 'still', stepHz: 0, accelStd: 0.05, gyroMean: 2 }))
    log.push(tick(10)) // 次の 10秒に入ったので、前の 10秒が1行になる
    const lines = log.toText().split('\n')
    assert.equal(lines[3], 'S 09:00:00.0 12,0,8,0,0 1.80/1.80 0.50/0.50 10/10 -')
    // まだまとめていない途中の 10秒も、最後に1行入る
    assert.equal(lines.at(-1), 'S 09:00:10.0 1,0,0,0,0 1.80/1.80 0.50/0.50 10/10 -')
  })
})

describe('ActivityLog：速さ（#82）', () => {
  it('まとめの行に、分かった速さの中央値/最大（km/h）を書く。分からない 0.5秒は数えない', () => {
    const log = new ActivityLog(START)
    // 速さが分かるのは 4回（0・20・30・40 km/h）。残りの 16回は分からない
    const speeds = [0, 20, 30, 40]
    for (let i = 0; i < 20; i++) log.push(tick(i * 0.5, i < 4 ? { speedKmh: speeds[i] } : {}))
    assert.ok(log.toText().endsWith(' 10/10 25/40'))
  })
})

describe('ActivityLog：並び順', () => {
  it('まだまとめていない 10秒の行も、その間に押したボタンより前に、時刻の順で並ぶ', () => {
    const log = new ActivityLog(START)
    for (let i = 0; i < 25; i++) log.push(tick(i * 0.5)) // 0〜12秒
    log.mark(12, '立っている')
    assert.deepEqual(kinds(log.toText()), ['S', 'S', 'M'])
  })
})

describe('ActivityLog：出来事', () => {
  it('乗り物の中とみなしたら、直前 10秒（20件）の値を先に書き、そのあとに出来事を書く', () => {
    const log = new ActivityLog(START)
    for (let i = 0; i < 40; i++) {
      const t = i * 0.5
      log.push(tick(t, { activity: 'smallShake', stepHz: 0.4, accelStd: 0.12, gyroMean: 4, inVehicle: t >= 15 }))
    }
    const lines = log.toText().split('\n')
    const enter = lines.findIndex((l) => l.includes('乗り物の中とみなした'))
    assert.equal(lines[enter], 'E 09:00:15.0 乗り物の中とみなした')
    const details = lines.slice(enter - 20, enter)
    assert.ok(details.every((l) => l.startsWith('D ')))
    assert.equal(details[0], 'D 09:00:05.5 小 0.40 0.120 4.0 -')
    assert.equal(details.at(-1), 'D 09:00:15.0 小 0.40 0.120 4.0 -')
  })

  it('降りた・休む・再開・レベルの変化・センサーの停止と復帰・押したボタンを、1行ずつ書く', () => {
    const log = new ActivityLog(START)
    log.push(tick(0, { inVehicle: true, gated: true }))
    log.push(tick(0.5, { level: 0, changed: true, gated: true }))
    log.push(tick(1, { gated: false }))
    log.health({ t: 1, audioStalled: false, motionStalled: false }) // 最初が正常なら、行にしない
    log.health({ t: 3, audioStalled: true, motionStalled: false })
    log.health({ t: 5, audioStalled: false, motionStalled: false })
    log.mark(6, '座っている')
    const events = log
      .toText()
      .split('\n')
      .filter((l) => /^[EM] /.test(l))
    assert.deepEqual(events, [
      'E 09:00:00.0 乗り物の中とみなした',
      'E 09:00:00.5 乗り物から降りたとみなした',
      'E 09:00:00.5 Lv.0',
      'E 09:00:01.0 上げるのを再開',
      'E 09:00:03.0 音が止まった',
      'E 09:00:05.0 音が戻った',
      'M 09:00:06.0 座っている',
    ])
  })

  it('置いてあるとみなした・手に取ったとみなしたを、変わったときに1行ずつ書く（#147）', () => {
    const log = new ActivityLog(START)
    log.push(tick(0))
    log.push(tick(0.5, { placed: true }))
    log.push(tick(1, { placed: true }))
    log.push(tick(1.5))
    const events = log
      .toText()
      .split('\n')
      .filter((l) => l.startsWith('E '))
    assert.deepEqual(events, ['E 09:00:00.5 置いてあるとみなした', 'E 09:00:01.5 手に取ったとみなした'])
  })
})

describe('ActivityLog：大きさの上限', () => {
  it('4時間記録しても、残るのは直近 3時間で、100KB に収まる（スマホでのコピーで固まらない）', () => {
    const log = new ActivityLog(START)
    // 4時間。10分ごとに乗り物に乗る・降りる（出来事と直前の値が最も多くなる場合に近づける）
    for (let i = 0; i < 4 * 3600 * 2; i++) {
      const t = i * 0.5
      const riding = Math.floor(t / 600) % 2 === 1
      log.push(tick(t, { activity: riding ? 'smallShake' : 'walk', inVehicle: riding, gated: riding }))
    }
    const text = log.toText()
    const bytes = new TextEncoder().encode(text).length
    assert.ok(bytes < 100 * 1024, `${bytes} バイト`)
    assert.ok(text.includes('3時間より古い行は捨てた'))
    // 最初の行は、最後（4時間後）から 3時間以内
    const first = kinds(text).indexOf('S')
    assert.ok(first >= 0)
    assert.ok(!text.includes('S 09:00:00.0'), '最初の 1時間の行が残っている')
  })
})
