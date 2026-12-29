/**
 * Spike #111：普段のルートからのずれを、合成の通勤データで比べる。
 *
 *   node --disable-warning=ExperimentalWarning scripts/debug/spike-111-route-deviation.ts [乱数の種。既定 111]
 *
 * 架空の町（80m ごとの碁盤の目の道）で、家から駅までの通勤を 8週間分つくる。実在の場所は使わない。
 * 6週間で「普段のルート」を覚え、残りの 2週間と、外れる場面を流して、3つの案（routeDeviation.ts）を比べる。
 * 結果は docs/design/spike-111-route-deviation.md に写す。
 */
import { createGaussian, createRng } from '../../src/core/random.ts'
import {
  buildPointIndex,
  buildTripGrid,
  linesDistance,
  pointIndexDistance,
  type Pt,
  representativeLines,
  rollingMedian,
  simplify,
  tripGridDistance,
} from '../../src/core/routeDeviation.ts'

const rng = createRng(Number(process.argv[2] ?? 111))
const gauss = createGaussian(rng)

/** 道の間隔（m）。福岡の住宅地の街区はおよそ 60〜100m */
const BLOCK = 80
/** 歩く速さ（m/秒）と、点の間隔（秒）。ADR-003：10秒か 20m ごとに 1点 */
const WALK = 1.3
const STEP_SEC = 10

/** 角の点を結んで、道の上の線にする */
type Path = Pt[]

/** 普段の道 1：東へ 8区画 → 北へ 6区画 → 東へ 7区画（駅） */
const USUAL_1: Path = [
  { x: 0, y: 0 },
  { x: 8 * BLOCK, y: 0 },
  { x: 8 * BLOCK, y: 6 * BLOCK },
  { x: 15 * BLOCK, y: 6 * BLOCK },
]
/** 普段の道 2（2割の日）：北へ 6区画 → 東へ 15区画 */
const USUAL_2: Path = [
  { x: 0, y: 0 },
  { x: 0, y: 6 * BLOCK },
  { x: 15 * BLOCK, y: 6 * BLOCK },
]

/** 外れる場面（どれも、出発と到着は普段と同じ） */
const SCENARIOS: Record<string, { path: Path; note: string }> = {
  隣の道: {
    note: '北へ向かう区間だけ、1本東の道（80m 離れる）を 480m',
    path: [
      { x: 0, y: 0 },
      { x: 9 * BLOCK, y: 0 },
      { x: 9 * BLOCK, y: 6 * BLOCK },
      { x: 15 * BLOCK, y: 6 * BLOCK },
    ],
  },
  '2本となりの道': {
    note: '北へ向かう区間を、2本東の道（160m 離れる）',
    path: [
      { x: 0, y: 0 },
      { x: 10 * BLOCK, y: 0 },
      { x: 10 * BLOCK, y: 6 * BLOCK },
      { x: 15 * BLOCK, y: 6 * BLOCK },
    ],
  },
  回り道: {
    note: '途中で南へ 5区画（400m）入って戻る',
    path: [
      { x: 0, y: 0 },
      { x: 4 * BLOCK, y: 0 },
      { x: 4 * BLOCK, y: -5 * BLOCK },
      { x: 8 * BLOCK, y: -5 * BLOCK },
      { x: 8 * BLOCK, y: 6 * BLOCK },
      { x: 15 * BLOCK, y: 6 * BLOCK },
    ],
  },
}

/** 本当の位置と、GPS の位置・精度 */
interface Fix {
  truth: Pt
  gps: Pt
  accuracyM: number
  /** 普段の道からの、本当の距離（m）。外れたかの正解 */
  trueOffM: number
}

/** 駅の近く（北の通り y = 480 の東半分）は、ビルの間で GPS が乱れる */
function inCanyon(p: Pt): boolean {
  return p.y > 5.5 * BLOCK && p.x > 9 * BLOCK
}

/** 線の上を一定の速さで歩き、10秒ごとの本当の位置を返す。歩道の左右（±5m）を、移動ごとに少しずらす */
function walk(path: Path, side: number): Pt[] {
  const out: Pt[] = []
  for (let i = 0; i + 1 < path.length; i++) {
    const a = path[i]
    const b = path[i + 1]
    const len = Math.hypot(b.x - a.x, b.y - a.y)
    // 進む向きに直角な向き（左右のずれ）
    const nx = -(b.y - a.y) / len
    const ny = (b.x - a.x) / len
    for (let d = i === 0 ? 0 : WALK * STEP_SEC; d < len; d += WALK * STEP_SEC) {
      out.push({ x: a.x + ((b.x - a.x) * d) / len + nx * side, y: a.y + ((b.y - a.y) * d) / len + ny * side })
    }
  }
  out.push(path[path.length - 1])
  return out
}

/**
 * GPS の位置をつくる。開けた所は精度 5〜15m、ビルの間は 20〜50m。
 * 位置のずれは、精度の 0.6倍を標準偏差にした正規分布。ビルの間では 5% の点が 40〜100m 跳ぶ（反射の電波[^mp]）
 *
 * [^mp]: マルチパス：ビルに反射した電波で、位置がずれること
 */
function addGps(truth: Pt[], noisy: boolean): Pt[] {
  return truth.map((p) => {
    const canyon = noisy || inCanyon(p)
    const acc = canyon ? 20 + rng() * 30 : 5 + rng() * 10
    let gx = p.x + gauss() * acc * 0.6
    let gy = p.y + gauss() * acc * 0.6
    if (canyon && rng() < 0.05) {
      const angle = rng() * 2 * Math.PI
      const jump = 40 + rng() * 60
      gx += Math.cos(angle) * jump
      gy += Math.sin(angle) * jump
    }
    return { x: gx, y: gy, acc } as Pt & { acc: number }
  })
}

function distToPath(p: Pt, path: Path): number {
  // routeDeviation.ts の linesDistance で、本当の距離（正解）も求める
  return linesDistance([path], p)
}

function trip(path: Path, reverse: boolean, noisy = false): Fix[] {
  const side = (rng() - 0.5) * 10
  const truth = walk(reverse ? [...path].reverse() : path, side)
  const gps = addGps(truth, noisy) as (Pt & { acc: number })[]
  return truth.map((t, i) => ({
    truth: t,
    gps: { x: gps[i].x, y: gps[i].y },
    accuracyM: gps[i].acc,
    trueOffM: Math.min(distToPath(t, USUAL_1), distToPath(t, USUAL_2)),
  }))
}

/** 平日 1日の行き帰り。2割の日は普段の道 2 */
function commuteDay(): Fix[][] {
  const path = () => (rng() < 0.2 ? USUAL_2 : USUAL_1)
  return [trip(path(), false), trip(path(), true)]
}

// ── データをつくる ───────────────────────────────────────────

const WEEKS = 8
const TRAIN_WEEKS = 6
const trainTrips: Fix[][] = []
const testUsual: Fix[][] = []
for (let w = 0; w < WEEKS; w++) {
  for (let d = 0; d < 5; d++) (w < TRAIN_WEEKS ? trainTrips : testUsual).push(...commuteDay())
}
// 精度の基準を外れた点（50m より悪い）は捨てる（ADR-003）
const usable = (fixes: Fix[]) => fixes.filter((f) => f.accuracyM <= 50)
const trainPts = trainTrips.map((t) => usable(t).map((f) => f.gps))

/** 端末で持つ点の数の目安（ADR-003：1日 約700点 × 56日）。案 A の速さと大きさを、この数で測る */
const FULL_POINTS = 700 * 56

// ── 3つの案 ───────────────────────────────────────────────

type Model = { name: string; distance: (p: Pt) => number; size: string; bytes: number }

function buildModels(trips: Pt[][]): Model[] {
  const all = trips.flat()
  const index = buildPointIndex(all, 50)
  const grid2 = buildTripGrid(trips, 20)
  const lines = representativeLines(trips, 200, 10)
  const linePts = lines.reduce((s, l) => s + l.length, 0)
  return [
    { name: 'A 点の集まり', distance: (p) => pointIndexDistance(index, p), size: `${all.length} 点`, bytes: all.length * 16 },
    {
      name: 'B マス目（2回以上）',
      distance: (p) => tripGridDistance(grid2, p, 2),
      size: `${grid2.counts.size} マス`,
      bytes: grid2.counts.size * 12,
    },
    {
      name: 'B マス目（3割以上）',
      distance: (p) => tripGridDistance(grid2, p, Math.max(2, Math.round(trips.length * 0.3))),
      size: `${grid2.counts.size} マス`,
      bytes: grid2.counts.size * 12,
    },
    { name: 'C 代表の線', distance: (p) => linesDistance(lines, p), size: `${lines.length} 本・${linePts} 点`, bytes: linePts * 16 },
  ]
}

/** 1つの移動を流して、「ずれ」と判定した点の印を返す（中央値 k 個が thresholdM を超えたら） */
function flags(model: Model, fixes: Fix[], thresholdM: number, k = 6): boolean[] {
  const pts = usable(fixes)
  const d = rollingMedian(
    pts.map((f) => model.distance(f.gps)),
    k,
  )
  return d.map((v) => v > thresholdM)
}

interface Result {
  /** 普段の移動のうち、一度でも「ずれ」とした移動の割合 */
  falseTrips: number
  /** 普段の移動の点のうち、「ずれ」とした割合 */
  falsePoints: number
}

function evalUsual(model: Model, trips: Fix[][], thresholdM: number): Result {
  let tripsFlagged = 0
  let flagged = 0
  let total = 0
  for (const t of trips) {
    const f = flags(model, t, thresholdM)
    if (f.some(Boolean)) tripsFlagged++
    flagged += f.filter(Boolean).length
    total += f.length
  }
  return { falseTrips: tripsFlagged / trips.length, falsePoints: flagged / total }
}

/** 外れる場面：外れた区間（本当に 40m 以上離れた点）を、何割の移動で見つけ、何秒かかったか */
function evalScenario(model: Model, path: Path, thresholdM: number, n = 20): { found: number; delaySec: number | null } {
  let found = 0
  const delays: number[] = []
  for (let i = 0; i < n; i++) {
    const fixes = usable(trip(path, i % 2 === 1))
    const f = flags(model, fixes, thresholdM)
    const firstOff = fixes.findIndex((x) => x.trueOffM >= 40)
    // 外れた区間（と、そのあと 2分）の中で判定できたか
    const hit = f.findIndex((v, j) => v && j >= firstOff && j <= lastOffIndex(fixes) + 12)
    if (hit >= 0) {
      found++
      delays.push((hit - firstOff) * STEP_SEC)
    }
  }
  delays.sort((a, b) => a - b)
  return { found: found / n, delaySec: delays.length ? delays[Math.floor(delays.length / 2)] : null }
}

function lastOffIndex(fixes: Fix[]): number {
  // findLastIndex は Ruby の rindex { ... }
  return fixes.findLastIndex((x) => x.trueOffM >= 40)
}

const pct = (v: number) => `${Math.round(v * 100)}%`

// ── 表を出す ───────────────────────────────────────────────

const models = buildModels(trainPts)
const noisyUsual = Array.from({ length: 20 }, () => trip(rng() < 0.2 ? USUAL_2 : USUAL_1, rng() < 0.5, true))

console.log(`学習：${trainTrips.length} 回の移動（${TRAIN_WEEKS}週）／試す：普段 ${testUsual.length} 回・全部ビルの間 20 回・外れる場面 各 20 回\n`)
for (const threshold of [40, 60, 80]) {
  console.log(`### しきい値 ${threshold}m（直近 6点 = 1分の中央値）\n`)
  console.log(`| 案 | 大きさ | 普段：誤った移動 | 普段：誤った点 | 全部ビルの間：誤った移動 | ${Object.keys(SCENARIOS).map((s) => `${s}：見つけた（かかった秒）`).join(' | ')} |`)
  console.log(`|---|---|---|---|---|${Object.keys(SCENARIOS).map(() => '---').join('|')}|`)
  for (const m of models) {
    const u = evalUsual(m, testUsual, threshold)
    const nu = evalUsual(m, noisyUsual, threshold)
    const sc = Object.values(SCENARIOS).map(({ path }) => {
      const r = evalScenario(m, path, threshold)
      return `${pct(r.found)}（${r.delaySec ?? '—'}秒）`
    })
    console.log(`| ${m.name} | ${m.size}（約 ${Math.round(m.bytes / 1024)}KB） | ${pct(u.falseTrips)} | ${pct(u.falsePoints)} | ${pct(nu.falseTrips)} | ${sc.join(' | ')} |`)
  }
  console.log()
}

// 学習期間：何回の移動で、誤りが落ち着くか（しきい値 40m）
console.log('### 学習の量（しきい値 40m）\n')
console.log('| 学習した移動 | 案 | 普段：誤った移動 | 隣の道：見つけた |')
console.log('|---|---|---|---|')
for (const n of [4, 10, 20, 60]) {
  for (const m of buildModels(trainPts.slice(0, n))) {
    if (m.name === 'B マス目（3割以上）') continue
    const u = evalUsual(m, testUsual, 40)
    const s = evalScenario(m, SCENARIOS['隣の道'].path, 40)
    console.log(`| ${n} 回（${n / 10}週） | ${m.name} | ${pct(u.falseTrips)} | ${pct(s.found)} |`)
  }
}
console.log()

// 1回の登録（#174）：行きを 1回だけ登録して、すぐ使う。普段の道 1 だけを登録した人が、道 1 で通うとき
console.log('### 1回の登録（#174。道 1 の行きを 1回だけ登録。20人分）\n')
console.log('| 作り方 | 普段：誤った移動 | 普段：誤った点 | 隣の道：見つけた | 回り道：見つけた |')
console.log('|---|---|---|---|---|')
const onlyRoute1 = (n: number) => Array.from({ length: n }, (_, i) => trip(USUAL_1, i % 2 === 1))
const oneShot: Record<string, (reg: Pt[]) => Model> = {
  'B マス目（1回で可）': (reg) => {
    const g = buildTripGrid([reg], 20)
    return { name: '', distance: (p) => tripGridDistance(g, p, 1), size: '', bytes: 0 }
  },
  'C 登録した線': (reg) => ({ name: '', distance: (p) => linesDistance([simplify(reg, 10)], p), size: '', bytes: 0 }),
}
for (const [label, make] of Object.entries(oneShot)) {
  let ft = 0
  let fp = 0
  let near = 0
  let detour = 0
  const people = 20
  for (let person = 0; person < people; person++) {
    const reg = usable(trip(USUAL_1, false)).map((f) => f.gps)
    const m = make(reg)
    const u = evalUsual(m, onlyRoute1(10), 40)
    ft += u.falseTrips
    fp += u.falsePoints
    near += evalScenario(m, SCENARIOS['隣の道'].path, 40, 10).found
    detour += evalScenario(m, SCENARIOS['回り道'].path, 40, 10).found
  }
  console.log(`| ${label} | ${pct(ft / people)} | ${pct(fp / people)} | ${pct(near / people)} | ${pct(detour / people)} |`)
}
console.log()

// 速さ：1日 700点 × 56日 の点を持ったとき、1点の判定にかかる時間
console.log('### 速さ（1点の距離を求める時間）\n')
const filler: Pt[] = []
while (filler.length < FULL_POINTS) {
  // 通勤のほかの移動（休日の外出など）として、町の別の所（東 3km 先）を歩いた点を足す
  for (const p of walk([{ x: 3000, y: 0 }, { x: 3000 + rng() * 2000, y: rng() * 2000 }], 0)) filler.push(p)
}
const bigTrips = [...trainPts, filler.slice(0, FULL_POINTS - trainPts.flat().length)]
const queries = testUsual.flatMap((t) => t.map((f) => f.gps))
for (const m of buildModels(bigTrips)) {
  const start = performance.now()
  for (const q of queries) m.distance(q)
  const us = ((performance.now() - start) / queries.length) * 1000
  console.log(`- ${m.name}：${m.size}（約 ${Math.round(m.bytes / 1024)}KB）・1点 ${us.toFixed(1)} マイクロ秒（${queries.length} 点の平均）`)
}
const t0 = performance.now()
buildModels(bigTrips)
console.log(`- 3つを作り直す時間（${FULL_POINTS} 点）：${Math.round(performance.now() - t0)} ミリ秒`)
