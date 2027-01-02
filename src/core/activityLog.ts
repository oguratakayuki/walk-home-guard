/**
 * 判定ログ（#80）。実機で、動きの判定（#56）と実際の状態を、あとで見比べるための記録。
 *
 * 0.5秒ごとの値を全部残すと 1時間で 7,200 行になり、スマホでコピーすると固まる。そこで3種類だけを残す。
 *
 * | 行 | 中身 | 1時間あたり |
 * |----|------|-------------|
 * | S  | 10秒ごとのまとめ：各動きの回数と、歩行のリズム・揺れ・回転・速さ（#82）の中央値と最大 | 360行 |
 * | E  | 出来事：乗り物の中とみなした・降りた、置いてあるとみなした・手に取った（#147）、レベルの変化、上げるのを休む・再開、センサーの停止・復帰 | 数十行 |
 * | D  | 「乗り物の中とみなした」の直前 10秒の、0.5秒ごとの値 | 出来事ごとに 20行 |
 * | M  | PM が押した「今していること」 | 押した回数 |
 *
 * 直近 maxSec 秒（既定 3時間）より古い行は捨てる。位置・音は残さない（動きの判定を確かめるためのログ）。
 *
 * 使い方：
 *   const log = new ActivityLog(Date.now())
 *   log.push(tick)            // 0.5秒ごと
 *   log.mark(t, '座っている')   // ボタンを押したとき
 *   copy(log.toText())
 */
import type { Activity } from './motionActivity.ts'
import type { PipelineTick } from './pipeline.ts'

/** センサーが止まっていないか。src/sensors/health.ts の SensorHealth と同じ形（core は sensors に依存しないので、ここで書く） */
export interface HealthLike {
  t: number
  audioStalled: boolean
  motionStalled: boolean
}

export interface ActivityLogOptions {
  /** 残す時間（秒）。既定 3時間 */
  maxSec?: number
  /** まとめの間隔（秒）。既定 10 */
  summarySec?: number
  /** 「乗り物の中とみなした」のときに書き出す、直前の 0.5秒ごとの値の数。既定 20（10秒） */
  detailCount?: number
}

interface Line {
  /** 並べる時刻。直前の値（D）は、ひとかたまりで読めるよう、出来事の時刻にする */
  t: number
  text: string
}

/** まとめの行の、動きの並び順と1文字の名前 */
const ACTIVITY_ORDER: Activity[] = ['walk', 'run', 'still', 'smallShake', 'largeShake']
const ACTIVITY_SHORT: Record<Activity, string> = { walk: '歩', run: '走', still: '止', smallShake: '小', largeShake: '大' }

export class ActivityLog {
  private readonly startedAtMs: number
  private readonly maxSec: number
  private readonly summarySec: number
  private readonly detailCount: number
  private lines: Line[] = []
  /** 古い行を捨てたか（ログの先頭に書く） */
  private pruned = false
  /** 今まとめている 10秒の、0.5秒ごとの判定 */
  private bucket: PipelineTick[] = []
  private bucketIndex: number | null = null
  /** 直前の 0.5秒ごとの値（「乗り物の中とみなした」のときに書き出す） */
  private recent: PipelineTick[] = []
  private previous: PipelineTick | null = null
  private previousHealth: HealthLike | null = null

  /** @param startedAtMs 計測を始めた時刻（Date.now() の値）。ログの時刻を、時計の時刻で書くため */
  constructor(startedAtMs: number, options: ActivityLogOptions = {}) {
    this.startedAtMs = startedAtMs
    this.maxSec = options.maxSec ?? 3 * 60 * 60
    this.summarySec = options.summarySec ?? 10
    this.detailCount = options.detailCount ?? 20
  }

  /** 0.5秒ごとの判定を渡す */
  push(tick: PipelineTick): void {
    // 10秒の区切りをまたいだら、前の 10秒をまとめて1行にする
    const index = Math.floor(tick.t / this.summarySec)
    if (this.bucketIndex !== null && index !== this.bucketIndex) this.flushSummary()
    this.bucketIndex = index
    this.bucket.push(tick)

    this.recent.push(tick)
    if (this.recent.length > this.detailCount) this.recent.shift()

    this.logEvents(tick)
    this.previous = tick
    this.prune(tick.t)
  }

  /** センサーの状態を渡す（変わったときだけ行にする） */
  health(h: HealthLike): void {
    const before = this.previousHealth
    if (before === null || before.audioStalled !== h.audioStalled) {
      if (before !== null || h.audioStalled) this.add(h.t, 'E', h.audioStalled ? '音が止まった' : '音が戻った')
    }
    if (before === null || before.motionStalled !== h.motionStalled) {
      if (before !== null || h.motionStalled) this.add(h.t, 'E', h.motionStalled ? '動きが止まった' : '動きが戻った')
    }
    this.previousHealth = h
  }

  /** PM が押した「今していること」 */
  mark(t: number, label: string): void {
    this.add(t, 'M', label)
  }

  /** 行の数 */
  get lineCount(): number {
    return this.lines.length
  }

  /** コピーする文字列。まだまとめていない途中の 10秒も、最後に1行にして入れる */
  toText(): string {
    const header = [
      `# walk-home-guard 判定ログ（#80）計測開始 ${formatDate(this.startedAtMs)}${this.pruned ? `（${this.maxSec / 3600}時間より古い行は捨てた）` : ''}`,
      '# S=10秒のまとめ：時刻 歩,走,止,小,大の回数（止＝揺れない・小＝小さな揺れ・大＝大きな揺れ） リズム中央/最大(歩/秒) 揺れ中央/最大(m/s²) 回転中央/最大(度/秒) 速さ中央/最大(km/h、-=なし)',
      '# D=乗り物とみなす直前：時刻 動き リズム 揺れ 回転 速さ ／ E=出来事 ／ M=今していること（押したもの）',
    ]
    const pending = this.bucket.length > 0 ? [this.summaryLine(this.bucket)] : []
    // 時刻の順に並べる。まとめの行は 10秒が終わってから作るので、その間の出来事・ボタンより後に入っている。
    // toSorted は安定（同じ時刻なら入れた順のまま）なので、直前の値 → 出来事 の順は崩れない
    const body = [...this.lines, ...pending].toSorted((x, y) => x.t - y.t)
    return [...header, ...body.map((l) => l.text)].join('\n')
  }

  private logEvents(tick: PipelineTick): void {
    const before = this.previous
    if (tick.transport.mode === 'vehicle' && before?.transport.mode !== 'vehicle') {
      // 直前の値を先に書く（原因 → 結果の順に読めるように）
      for (const r of this.recent) this.add(r.t, 'D', detailText(r), tick.t)
      this.add(tick.t, 'E', '乗り物の中とみなした')
    }
    if (tick.transport.mode !== 'vehicle' && before?.transport.mode === 'vehicle') this.add(tick.t, 'E', '乗り物から降りたとみなした')
    if (tick.placed && before && !before.placed) this.add(tick.t, 'E', '置いてあるとみなした')
    if (!tick.placed && before?.placed) this.add(tick.t, 'E', '手に取ったとみなした')
    if (before && tick.alert.gated !== before.alert.gated) this.add(tick.t, 'E', tick.alert.gated ? '上げるのを休む' : '上げるのを再開')
    if (tick.alert.changed && tick.alert.level !== null) this.add(tick.t, 'E', `Lv.${tick.alert.level}`)
  }

  private flushSummary(): void {
    if (this.bucket.length > 0) this.lines.push(this.summaryLine(this.bucket))
    this.bucket = []
  }

  private summaryLine(ticks: PipelineTick[]): Line {
    const counts = ACTIVITY_ORDER.map((a) => ticks.filter((tick) => tick.activity === a).length)
    const stat = (values: number[], digits: number) => `${median(values).toFixed(digits)}/${Math.max(...values).toFixed(digits)}`
    const t = ticks[0].t
    return {
      t,
      text: `S ${this.clock(t)} ${counts.join(',')} ${stat(
        ticks.map((tick) => tick.motion.stepHz),
        2,
      )} ${stat(
        ticks.map((tick) => tick.motion.accelStd),
        2,
      )} ${stat(
        ticks.map((tick) => tick.motion.gyroMean),
        0,
      )} ${speedStat(ticks)}`,
    }
  }

  /** @param sortT 並べる時刻（既定は t） */
  private add(t: number, kind: string, body: string, sortT = t): void {
    this.lines.push({ t: sortT, text: `${kind} ${this.clock(t)} ${body}` })
  }

  /** maxSec より古い行を捨てる */
  private prune(now: number): void {
    const from = now - this.maxSec
    let drop = 0
    while (drop < this.lines.length && this.lines[drop].t < from) drop++
    if (drop > 0) {
      this.lines = this.lines.slice(drop) // slice(drop) は drop 番目から最後まで。Ruby の drop(n)
      this.pruned = true
    }
  }

  /** 計測開始からの秒を、時計の時刻（時:分:秒.1桁）にする */
  private clock(t: number): string {
    const d = new Date(this.startedAtMs + t * 1000)
    const tenth = Math.floor(d.getMilliseconds() / 100)
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${tenth}`
  }
}

function detailText(tick: PipelineTick): string {
  const m = tick.motion
  return `${ACTIVITY_SHORT[tick.activity]} ${m.stepHz.toFixed(2)} ${m.accelStd.toFixed(3)} ${m.gyroMean.toFixed(1)} ${kmh(tick.transport.speedMps)}`
}

/** 速さ（m/s）を km/h の整数で。分からなければ - */
function kmh(mps: number | null): string {
  return mps === null ? '-' : String(Math.round(mps * 3.6))
}

/** 10秒の速さの中央値/最大（km/h）。分かった速さが1つもなければ - */
function speedStat(ticks: PipelineTick[]): string {
  // flatMap で null を除きながら取り出す。Ruby の filter_map
  const known = ticks.flatMap((tick) => (tick.transport.speedMps === null ? [] : [tick.transport.speedMps]))
  return known.length === 0 ? '-' : `${kmh(median(known))}/${kmh(Math.max(...known))}`
}

function median(values: number[]): number {
  // toSorted は並べ替えた新しい配列を返す（元は変えない）。Ruby の sort
  const sorted = values.toSorted((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function pad(n: number): string {
  return String(n).padStart(2, '0')
}

function formatDate(ms: number): string {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}
