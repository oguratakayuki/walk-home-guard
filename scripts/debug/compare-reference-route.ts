/**
 * 【開発用】アプリからは呼ばれず、アプリにも入らない。実地の記録を、線路の形（正解の線）と比べて、位置のずれを数字で出す（#186）。
 *
 * 地下鉄では、点が横に飛ぶ（2026-12-30 は約 1km）。乗った区間の線路の形が分かれば、どれだけずれたか・
 * 地下の判定（src/core/underground.ts）が、地下に入る・出るのラベルから何秒ずれたかを測れる。
 *
 * 使い方：
 *   node scripts/debug/compare-reference-route.ts <設定の JSON> <記録のディレクトリ>
 *
 * - 記録は、記録モードの書き出し（同じ「日付_時刻」で始まる position.csv・labels.csv・pressure.csv・gnss.csv。#185）
 * - 設定の JSON（temp-data/ に置く。駅の名前が入るので、コミットしない）：
 *   ```
 *   { "rail": "temp-data/n02-25/N02-25_GML/UTF-8",
 *     "legs": [ { "operator": "運営会社", "line": "路線名", "from": "乗った駅", "to": "降りた駅",
 *                 "label": "transport:subway", "nth": 0 } ] }
 *   ```
 *   operator・line・from・to は、国土数値情報の鉄道データ（N02）の 運営会社・路線名・駅名 と同じ文字にする。
 *   label・nth は、記録のラベルのうち、その区間の時間（label が nth 番目に出た区間）
 * - 線路の形は、国土数値情報「鉄道データ」（国土交通省、CC BY 4.0）。手元に落として使う（temp-data/、コミットしない）。
 *   出典：「国土数値情報（鉄道データ）」（国土交通省）https://nlftp.mlit.go.jp/ksj/gml/datalist/KsjTmplt-N02-2025.html
 *   この道具は、線路をつないで駅から駅の線を作る（加工している）
 *
 * 出すのは数字だけで、座標は出さない。記録も線路も、どこにも書かない・送らない。
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { distanceM, type LatLon } from '../../src/core/geo.ts'
import { distanceToLine, type Pt, toLocal } from '../../src/core/routeDeviation.ts'
import { drawingDistanceM, findWeakSpans, splitPath, type TimedPoint } from '../../src/core/underground.ts'
import { parseGnssCsv, parseLabelsCsv, parsePositionCsv, parsePressureCsv } from '../../src/sensors/recordingFiles.ts'

interface Leg {
  operator: string
  line: string
  from: string
  to: string
  label: string
  nth?: number
}
interface Config {
  rail: string
  legs: Leg[]
}
interface Feature {
  properties: Record<string, string>
  geometry: { type: string; coordinates: number[][] }
}

const PREFIX = /^(\d{4}-\d{2}-\d{2}_\d{4})_/

/** 記録のディレクトリから、position.csv などを読む（同じ「日付_時刻」の組の、最初のもの） */
function loadFiles(dir: string) {
  const prefix = readdirSync(dir)
    .map((n) => PREFIX.exec(n)?.[1])
    .find((p) => p && existsSync(join(dir, `${p}_position.csv`)))
  if (!prefix) throw new Error(`${dir} に position.csv がない（#185 より前の記録は比べられない）`)
  const read = (kind: string) => {
    const path = join(dir, `${prefix}_${kind}.csv`)
    return existsSync(path) ? readFileSync(path, 'utf8') : ''
  }
  return {
    prefix,
    position: parsePositionCsv(read('position')),
    labels: read('labels') ? parseLabelsCsv(read('labels')) : [],
    pressure: read('pressure') ? parsePressureCsv(read('pressure')) : [],
    gnss: read('gnss') ? parseGnssCsv(read('gnss')) : [],
  }
}

/** 線の頂点の名前（同じ点を 1つにまとめるため、小数 6桁＝約 10cm で丸める） */
const key = (c: number[]) => `${c[0].toFixed(6)},${c[1].toFixed(6)}`
const toLatLon = (c: number[]): LatLon => ({ latitude: c[1], longitude: c[0] })

/**
 * 路線の区間の線をつないで、from 駅から to 駅までの線路の形を返す（いちばん短いつながり。ダイクストラ法）。
 * 駅は、ホームの線のまん中に、いちばん近い線路の頂点とする
 */
function railPath(sections: Feature[], stations: Feature[], leg: Leg): LatLon[] {
  const edges = new Map<string, { to: string; m: number }[]>()
  const coords = new Map<string, number[]>()
  const add = (a: number[], b: number[]) => {
    const m = distanceM(toLatLon(a), toLatLon(b))
    for (const [x, y] of [
      [a, b],
      [b, a],
    ]) {
      coords.set(key(x), x)
      // ?? [] は、まだなければ空の配列から始める（Ruby の Hash.new { |h, k| h[k] = [] }）
      const list = edges.get(key(x)) ?? []
      list.push({ to: key(y), m })
      edges.set(key(x), list)
    }
  }
  const mine = sections.filter((f) => f.properties.N02_004 === leg.operator && f.properties.N02_003 === leg.line)
  if (mine.length === 0) throw new Error(`線路が見つからない：${leg.operator}・${leg.line}`)
  for (const f of mine) for (let i = 1; i < f.geometry.coordinates.length; i++) add(f.geometry.coordinates[i - 1], f.geometry.coordinates[i])

  const stationNode = (name: string) => {
    const s = stations.find((f) => f.properties.N02_004 === leg.operator && f.properties.N02_003 === leg.line && f.properties.N02_005 === name)
    if (!s) throw new Error(`駅が見つからない：${leg.line}・${name}`)
    const c = s.geometry.coordinates
    const mid = toLatLon(c[Math.floor(c.length / 2)])
    let best = ''
    let bestM = Infinity
    for (const [k, v] of coords) {
      const m = distanceM(mid, toLatLon(v))
      if (m < bestM) {
        best = k
        bestM = m
      }
    }
    return best
  }
  const start = stationNode(leg.from)
  const goal = stationNode(leg.to)

  // ダイクストラ法。頂点が数千なので、配列から最小を探す簡単な形で足りる
  const dist = new Map<string, number>([[start, 0]])
  const prev = new Map<string, string>()
  const done = new Set<string>()
  const open = new Set<string>([start])
  while (open.size > 0) {
    let cur = ''
    let curM = Infinity
    for (const k of open) {
      const m = dist.get(k) ?? Infinity
      if (m < curM) {
        cur = k
        curM = m
      }
    }
    open.delete(cur)
    if (cur === goal) break
    done.add(cur)
    for (const e of edges.get(cur) ?? []) {
      if (done.has(e.to)) continue
      const m = curM + e.m
      if (m < (dist.get(e.to) ?? Infinity)) {
        dist.set(e.to, m)
        prev.set(e.to, cur)
        open.add(e.to)
      }
    }
  }
  if (!dist.has(goal)) throw new Error(`線路がつながらない：${leg.from} → ${leg.to}`)
  const path: LatLon[] = []
  for (let k: string | undefined = goal; k !== undefined; k = prev.get(k)) path.unshift(toLatLon(coords.get(k)!))
  return path
}

function quantile(xs: readonly number[], q: number): number {
  if (xs.length === 0) return Number.NaN
  const s = [...xs].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.round(q * (s.length - 1)))]
}

function median(xs: readonly number[]): number {
  return quantile(xs, 0.5)
}

const km = (m: number) => `${(m / 1000).toFixed(2)}km`

function main() {
  const [configPath, dir] = process.argv.slice(2)
  if (!configPath || !dir) throw new Error('使い方：node scripts/debug/compare-reference-route.ts <設定の JSON> <記録のディレクトリ>')
  const config = JSON.parse(readFileSync(configPath, 'utf8')) as Config
  const sections = (JSON.parse(readFileSync(join(config.rail, 'N02-25_RailroadSection.geojson'), 'utf8')) as { features: Feature[] }).features
  const stations = (JSON.parse(readFileSync(join(config.rail, 'N02-25_Station.geojson'), 'utf8')) as { features: Feature[] }).features
  const rec = loadFiles(dir)

  // 記録の秒（t）を、ミリ秒の時刻にする。地下の判定は tMs で受け取るため
  const points: TimedPoint[] = rec.position.map((p) => ({ latitude: p.latitude, longitude: p.longitude, tMs: p.t * 1000 }))
  const gnss = rec.gnss.map((g) => ({ tMs: g.t * 1000, used: g.used }))
  const pressure = rec.pressure.map((p) => ({ tMs: p.t * 1000, hPa: p.hPa }))
  console.log(`■ ${rec.prefix}　位置 ${points.length}点・気圧 ${pressure.length}回・衛星 ${gnss.length}回・ラベル ${rec.labels.length}個`)

  // 地下の判定と、地下に入る・出るのラベルを並べる
  const spans = findWeakSpans(points, gnss, pressure)
  const ins = rec.labels.filter((l) => l.name === 'event:underground_in').map((l) => l.startSec)
  const outs = rec.labels.filter((l) => l.name === 'event:underground_out').map((l) => l.startSec)
  const nearest = (xs: number[], t: number) => (xs.length === 0 ? null : xs.reduce((a, b) => (Math.abs(b - t) < Math.abs(a - t) ? b : a)))
  console.log(`\n地下の判定（ラベル：入る ${ins.length}回・出る ${outs.length}回）`)
  for (const s of spans) {
    const a = s.startMs / 1000
    const b = s.endMs / 1000
    const i = nearest(ins, a)
    const o = nearest(outs, b)
    const rise = s.reasons.pressureRiseHPa
    console.log(
      `  ${a.toFixed(0)}〜${b.toFixed(0)}秒 ${s.underground ? '地下' : '電波が弱い'}` +
        `　入るのラベルとの差 ${i === null ? '-' : `${(a - i).toFixed(0)}秒`}・出るのラベルとの差 ${o === null ? '-' : `${(b - o).toFixed(0)}秒`}` +
        `　気圧 ${rise === null ? '-' : `${rise >= 0 ? '+' : ''}${rise.toFixed(2)}hPa`}　手がかり ${['gap', 'jump', 'gnss'].filter((k) => s.reasons[k as 'gap']).join('・')}`,
    )
  }
  // 「地下に入る」が、地下の区間の始まりの近く（120秒）にも、区間の中にもなければ、見逃しの疑い（押し直したラベルは区間の中に入る）
  const inUnderground = (t: number) =>
    spans.some((s) => s.underground && s.startMs / 1000 - 120 <= t && t <= s.endMs / 1000)
  for (const t of ins) if (!inUnderground(t)) console.log(`  見逃し？：${t.toFixed(0)}秒の「地下に入る」の近くに、地下の区間がない`)

  // 区間ごとに、線路の形と比べる
  for (const leg of config.legs) {
    const nth = leg.nth ?? 0
    const label = rec.labels.filter((l) => l.name === leg.label)[nth]
    console.log(`\n◆ ${leg.line} ${leg.from} → ${leg.to}（ラベル ${leg.label} の ${nth + 1}番目）`)
    if (!label) {
      console.log('  ラベルがない')
      continue
    }
    const ref = railPath(sections, stations, leg)
    const origin = ref[0]
    const refLocal: Pt[] = ref.map((p) => toLocal(origin, p))
    let refM = 0
    for (let i = 1; i < ref.length; i++) refM += distanceM(ref[i - 1], ref[i])
    const inLeg = points.filter((p) => p.tMs / 1000 >= label.startSec && p.tMs / 1000 <= label.endSec)
    const minutes = (label.endSec - label.startSec) / 60
    console.log(`  時間 ${minutes.toFixed(1)}分・点 ${inLeg.length}個・線路 ${km(refM)}`)
    if (inLeg.length < 2) continue
    const off = inLeg.map((p) => distanceToLine(toLocal(origin, p), refLocal))
    const within50 = off.filter((m) => m <= 50).length / off.length
    console.log(`  線路からのずれ：中央 ${median(off).toFixed(0)}m・90% ${quantile(off, 0.9).toFixed(0)}m・最大 ${Math.max(...off).toFixed(0)}m・50m 以内 ${(within50 * 100).toFixed(0)}%`)
    let rawM = 0
    let jumps = 0
    for (let i = 1; i < inLeg.length; i++) {
      const m = distanceM(inLeg[i - 1], inLeg[i])
      rawM += m
      const sec = (inLeg[i].tMs - inLeg[i - 1].tMs) / 1000
      if (sec > 0 && (m / sec) * 3.6 > 150) jumps += 1
    }
    console.log(`  道のり：点を順に ${km(rawM)}（線路の ${(rawM / refM).toFixed(2)}倍）・時速 150km より速い点 ${jumps}個`)
    // 区間にかかる地下の区間を、入口と出口の点でまっすぐ結んだ長さ（地図の点線の長さ）。線路の長さに近いほど、入口と出口の位置が合っている
    const overlapping = spans.filter((s) => s.startMs / 1000 < label.endSec && s.endMs / 1000 > label.startSec)
    if (overlapping.length > 0) {
      const drawing = splitPath(points.filter((p) => p.tMs >= overlapping[0].startMs && p.tMs <= overlapping.at(-1)!.endMs), overlapping)
      const drawnM = drawingDistanceM(drawing)
      console.log(`  地下の判定のあとの線：${km(drawnM)}（線路の ${(drawnM / refM).toFixed(2)}倍。点線 ${drawing.dashed.length}本）`)
    }
    // 気圧の基準は、区間の前の「地下に入る」のラベルの前 60秒（ホームで待つ間は、もう地下のため）。ラベルがなければ区間の前 60秒
    const baseSec = ins.filter((t) => t <= label.startSec).at(-1) ?? label.startSec
    const before = pressure.filter((p) => p.tMs / 1000 >= baseSec - 60 && p.tMs / 1000 < baseSec).map((p) => p.hPa)
    const during = pressure.filter((p) => p.tMs / 1000 >= label.startSec && p.tMs / 1000 <= label.endSec).map((p) => p.hPa)
    const used = gnss.filter((g) => g.tMs / 1000 >= label.startSec && g.tMs / 1000 <= label.endSec).map((g) => g.used)
    if (during.length > 0) {
      const diff = before.length > 0 ? `地下に入る前の 60秒との差 ${(median(during) - median(before)).toFixed(2)}hPa` : '入る前の気圧なし'
      console.log(`  気圧：${diff}・区間の中の幅 ${(Math.max(...during) - Math.min(...during)).toFixed(2)}hPa`)
    }
    if (used.length > 0) console.log(`  衛星：位置に使った数の中央 ${median(used)}・4つ未満の割合 ${((used.filter((u) => u < 4).length / used.length) * 100).toFixed(0)}%`)
  }
}

main()
