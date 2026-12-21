/**
 * 解析ビュー（機能11）。合成シナリオを再生し、内部の計算を目で見て確かめる画面。
 *
 * 画面の上から：
 * 1. シナリオと速さを選んで「再生」
 * 2. 正解の区間ごとの反応（何秒で Lv.1・Lv.2 になったか）
 * 3. グラフ：異常スコアと閾値の線／音と動きのまとまりごとのスコア／警戒レベル／選んだ特徴量の値と z スコア
 * 4. 選んだ時刻の中身（TickDetail）。グラフか履歴をタップすると、その時刻を選べる
 * 5. イベント履歴
 *
 * 閾値などをスライダーで変えて比べるのは #22 で足す。
 */
import { useMemo, useState } from 'react'
import { FEATURE_NAMES } from '../../core/featureVector.ts'
import { SCENARIOS, type ScenarioName } from '../../sensors/synthetic.ts'
import { extent, type Point } from './chartGeometry.ts'
import type { ChartBand } from './TimeChart.tsx'
import { TimeChart } from './TimeChart.tsx'
import { TickDetail } from './TickDetail.tsx'
import { FEATURE_LABELS, SCENARIO_LABELS } from './labels.ts'
import { buildEvents, describeEvent, featureSeries, labelReactions, levelSeries, SCORE_LINES, SCORE_RANGE, scoreSeries } from './timeline.ts'
import { DevicePanel } from './DevicePanel.tsx'
import { LogPanel } from './LogPanel.tsx'
import { type ReplayInput, useReplay } from './useReplay.ts'

/** 速さの選択肢。Infinity は待たずに一気に計算する */
const SPEEDS = [
  { label: '一気に', value: Infinity },
  { label: '10倍', value: 10 },
  { label: '等倍', value: 1 },
]

/** 系列の色。夜道で使う暗い背景の上で、見分けやすい色にする */
const COLORS = {
  raw: '#6b7d93',
  smoothed: '#ffb454',
  audio: '#5ec8f2',
  motion: '#c39bff',
  level: '#ff6b6b',
  value: '#7bd88f',
  z: '#5ec8f2',
}

// Object.keys の戻り値は string[] になるので、`as` で ScenarioName[] だと伝える（中身は SCENARIOS のキーそのもの）
const SCENARIO_NAMES = Object.keys(SCENARIOS) as ScenarioName[]

/** スコアの縦軸の目盛りの文字。log10(比) を「×比」に戻して出す（0 → ×1、1 → ×10） */
const ratioFormat = (v: number) => `×${Number((10 ** v).toPrecision(1))}`

export function AnalysisView() {
  const [scenario, setScenario] = useState<ReplayInput>('suddenRunAndScream')
  const [speed, setSpeed] = useState(10)
  const [featureIndex, setFeatureIndex] = useState(0)
  const [cursorT, setCursorT] = useState<number | null>(null)
  const { status, recording, device, health, log, error, ticks, play, stop } = useReplay()

  // useMemo は、[] の中の値が変わったときだけ計算し直す（描き直しのたびに全部を作り直さない）。
  // Ruby の @series ||= ... に近いが、ticks が変われば作り直す
  const scores = useMemo(() => scoreSeries(ticks), [ticks])
  const levels = useMemo(() => levelSeries(ticks), [ticks])
  const feature = useMemo(() => featureSeries(ticks, featureIndex), [ticks, featureIndex])
  const labels = useMemo(() => recording?.labels ?? [], [recording])
  const events = useMemo(() => buildEvents(ticks, labels), [ticks, labels])
  const reactions = useMemo(() => labelReactions(ticks, labels), [ticks, labels])

  // 実機は終わりがないので、今の時刻より少し先までを横軸にする（最初は 60秒）
  const lastT = ticks.at(-1)?.t ?? 0
  const durationSec = recording?.durationSec ?? (scenario === 'device' ? Math.max(60, Math.ceil((lastT + 10) / 30) * 30) : 90)
  const isDevice = scenario === 'device'
  const bands: ChartBand[] = labels.map((l) => ({ from: l.startSec, to: l.endSec, label: l.name }))
  const cursorTick = cursorT === null ? undefined : ticks.find((tick) => tick.t === cursorT)
  const playing = status === 'preparing' || status === 'playing'
  const featureName = FEATURE_NAMES[featureIndex]
  const featureLabel = FEATURE_LABELS[featureName]
  // 共通の props をまとめて、`{...common}` で各グラフに渡す（Ruby の **common）
  const common = { durationSec, bands, cursorT, onSelectT: setCursorT }

  const start = () => {
    setCursorT(null)
    play(scenario, speed)
  }

  return (
    <div className="analysis">
      <section className="controls">
        <label>
          シナリオ
          {/* select の値が変わったら、選んだ値で状態を更新する（Rails のフォームと違い、送信なしで画面に反映される） */}
          <select value={scenario} onChange={(e) => setScenario(e.target.value as ReplayInput)} disabled={playing}>
            <option value="device">この端末のマイクとセンサー（実機）</option>
            {SCENARIO_NAMES.map((name) => (
              <option key={name} value={name}>
                {SCENARIO_LABELS[name].title}
              </option>
            ))}
          </select>
        </label>
        <label>
          速さ
          <select value={String(speed)} onChange={(e) => setSpeed(Number(e.target.value))} disabled={playing || isDevice}>
            {SPEEDS.map((s) => (
              <option key={s.label} value={String(s.value)}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {playing ? (
          <button type="button" onClick={stop}>
            停止
          </button>
        ) : (
          <button type="button" onClick={start}>
            再生
          </button>
        )}
      </section>

      <p className="note">
        {isDevice
          ? '「再生」を押すと、マイクの許可を求められます。許可すると、この端末のマイクと加速度・ジャイロで計測を始めます。'
          : `期待：${SCENARIO_LABELS[scenario].expect}。最初の約60秒は、普段の状態を覚える時間（キャリブレーション）です。`}
        {status === 'preparing' && ' 準備中…'}
        {status === 'playing' && ` ${isDevice ? '計測中' : '再生中'}… ${lastT}秒`}
        {status === 'stopped' && ' 停止しました。'}
        {status === 'failed' && ` 始められませんでした：${error}`}
      </p>

      {device && <DevicePanel device={device} health={health} />}
      {log && <LogPanel log={log} nowT={lastT} />}

      {reactions.length > 0 && (
        <ul className="reactions">
          {reactions.map((r) => (
            <li key={r.label.name}>
              正解の区間「{r.label.name}」（{r.label.startSec}〜{r.label.endSec}秒）：
              Lv.1 まで {delayText(r.lv1DelaySec)}・Lv.2 まで {delayText(r.lv2DelaySec)}
            </li>
          ))}
        </ul>
      )}

      <TimeChart
        {...common}
        title="異常スコア（閾値に対する倍率）"
        yDomain={SCORE_RANGE}
        yTicks={[-1, 0, 1, 2]}
        yFormat={ratioFormat}
        lines={SCORE_LINES}
        series={[
          { name: 'ならす前', color: COLORS.raw, points: scores.raw, thin: true },
          { name: 'ならした値', color: COLORS.smoothed, points: scores.smoothed },
        ]}
      />
      <TimeChart
        {...common}
        title="音だけ・動きだけのスコア（Lv.2 は両方が超えたときだけ）"
        yDomain={SCORE_RANGE}
        yTicks={[-1, 0, 1, 2]}
        yFormat={ratioFormat}
        lines={[{ value: 0, label: '閾値' }]}
        height={130}
        series={[
          { name: '音', color: COLORS.audio, points: scores.audio, thin: true },
          { name: '動き', color: COLORS.motion, points: scores.motion, thin: true },
        ]}
      />
      <TimeChart
        {...common}
        title="警戒レベル"
        yDomain={[0, 2]}
        yTicks={[0, 1, 2]}
        yFormat={(v) => `Lv.${v}`}
        height={100}
        series={[{ name: 'Lv', color: COLORS.level, points: levels, step: true }]}
      />

      <label className="feature-select">
        特徴量
        <select value={featureIndex} onChange={(e) => setFeatureIndex(Number(e.target.value))}>
          {FEATURE_NAMES.map((name, i) => (
            <option key={name} value={i}>
              {FEATURE_LABELS[name]?.title ?? name}
            </option>
          ))}
        </select>
      </label>
      <TimeChart
        {...common}
        title={`${featureLabel?.title ?? featureName}（${featureLabel?.unit || '割合'}）`}
        yDomain={paddedExtent(feature.value)}
        height={120}
        series={[{ name: '値', color: COLORS.value, points: feature.value }]}
      />
      <TimeChart
        {...common}
        title="同じ特徴量の z スコア（普段の平均から、標準偏差いくつ分ずれたか）"
        yDomain={paddedExtent(feature.z, [-3, 3])}
        height={120}
        lines={[{ value: 0, label: '普段の平均' }]}
        series={[{ name: 'z', color: COLORS.z, points: feature.z }]}
      />

      {cursorTick ? <TickDetail tick={cursorTick} /> : ticks.length > 0 && <p className="note">グラフか、下の履歴をタップすると、その時刻の中身を表示します。</p>}

      {events.length > 0 && (
        <section>
          <h3>イベント履歴</h3>
          <ol className="events">
            {events.map((e) => (
              <li key={`${e.t}-${e.kind}`} className={`event ${e.kind}`}>
                <button type="button" onClick={() => setCursorT(e.t)}>
                  <span className="event-t">{e.t}秒</span>
                  {describeEvent(e)}
                </button>
              </li>
            ))}
          </ol>
        </section>
      )}
    </div>
  )
}

function delayText(sec: number | null): string {
  return sec === null ? '届かず' : `${sec}秒`
}

/**
 * 値の範囲に、上下 1割の余白を足す。include の範囲は必ず含める
 * （z スコアは ±3 を常に見せ、普段のばらつきと比べられるように。値は 0 を含め、大きさを比べやすくする）
 */
function paddedExtent(points: readonly Point[], include: [number, number] = [0, 1]): [number, number] {
  const [lo, hi] = extent(points, include)
  const min = Math.min(lo, include[0])
  const max = Math.max(hi, include[1])
  // `||` は左が 0 のとき右を使う（幅が 0 のときに余白を 1 にする）。Ruby と違い、0 も偽になる
  const pad = (max - min) * 0.1 || 1
  return [min - pad, max + pad]
}
