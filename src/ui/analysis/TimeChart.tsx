/**
 * SVG で描く時系列のグラフ。横軸が時刻（秒）、縦軸が値。
 *
 * 描くもの（奥から順に）：
 * 1. 正解の区間の帯（異常が起きている区間。薄い赤）
 * 2. 目盛りの線と数字
 * 3. 横線（閾値）
 * 4. 系列（折れ線、または階段）
 * 5. カーソル（選んだ時刻の縦線）。グラフをタップすると、その時刻に動く
 *
 * 座標の計算は chartGeometry.ts。このファイルは、SVG の要素を並べるだけ。
 * JSX では SVG の要素（<path>・<line>・<text>）も HTML と同じように書けるので、
 * Canvas のような命令型の描画（useEffect の中で描く）が要らない。
 */
import type { MouseEvent } from 'react'
import { linearScale, linePath, niceTicks, type Point } from './chartGeometry.ts'

export interface ChartSeries {
  name: string
  color: string
  points: readonly Point[]
  /** 階段状に描く（警戒レベル） */
  step?: boolean
  /** 細い線にする（ならす前のスコアなど、背景として見せるもの） */
  thin?: boolean
}

export interface ChartLine {
  value: number
  label: string
}

export interface ChartBand {
  from: number
  to: number
  label: string
}

interface Props {
  title: string
  series: readonly ChartSeries[]
  /** 縦軸の範囲 */
  yDomain: readonly [number, number]
  /** 横軸の右端（秒）。左端は 0 */
  durationSec: number
  lines?: readonly ChartLine[]
  bands?: readonly ChartBand[]
  /** 縦軸の目盛りの値。省略すると、きりのよい値を等間隔に */
  yTicks?: readonly number[]
  /** 縦軸の目盛りの文字 */
  yFormat?: (value: number) => string
  height?: number
  cursorT?: number | null
  onSelectT?: (t: number) => void
}

/** 描く領域の幅。viewBox と組み合わせ、画面の幅によらず「幅 600」として描いてから拡大・縮小する */
const WIDTH = 600
const MARGIN = { top: 8, right: 8, bottom: 20, left: 44 }

export function TimeChart({
  title,
  series,
  yDomain,
  durationSec,
  lines = [],
  bands = [],
  yTicks,
  yFormat = (v) => String(v),
  height = 160,
  cursorT = null,
  onSelectT,
}: Props) {
  // 引数の { title, series, ... } は、props から同じ名前で取り出す書き方（分割代入）。`= []` は渡されなかったときの既定値
  const x = linearScale([0, durationSec], [MARGIN.left, WIDTH - MARGIN.right])
  // 値が大きいほど上に描くので、range は [下端, 上端] の順に渡す
  const y = linearScale(yDomain, [height - MARGIN.bottom, MARGIN.top])
  const clampY = (v: number) => y(Math.min(yDomain[1], Math.max(yDomain[0], v)))
  const ticksY = yTicks ?? niceTicks(yDomain[0], yDomain[1], 4)
  const ticksX = niceTicks(0, durationSec, 6)

  // タップした位置（画面のピクセル）を、グラフの座標（0〜600）に直してから、時刻に戻す。
  // getBoundingClientRect は、SVG が画面に描かれている位置と大きさを返す
  const handleClick = (event: MouseEvent<SVGSVGElement>) => {
    if (!onSelectT) return
    const rect = event.currentTarget.getBoundingClientRect()
    const px = ((event.clientX - rect.left) / rect.width) * WIDTH
    const t = linearScale([MARGIN.left, WIDTH - MARGIN.right], [0, durationSec])(px)
    // 判定は 0.5秒ごとなので、近い 0.5秒の目盛りにそろえる
    onSelectT(Math.min(durationSec, Math.max(0, Math.round(t * 2) / 2)))
  }

  return (
    <figure className="chart">
      <figcaption>
        {title}
        {/* 凡例。key は、React が並びの要素を見分けるための目印（Rails のコレクションのキャッシュキーのようなもの） */}
        {series.map((s) => (
          <span key={s.name} className="legend" style={{ color: s.color }}>
            ━ {s.name}
          </span>
        ))}
      </figcaption>
      <svg viewBox={`0 0 ${WIDTH} ${height}`} role="img" aria-label={title} onClick={handleClick}>
        {bands.map((b) => (
          <g key={`${b.label}-${b.from}`}>
            <rect className="band" x={x(b.from)} y={MARGIN.top} width={x(b.to) - x(b.from)} height={height - MARGIN.top - MARGIN.bottom} />
            <text className="band-label" x={x(b.from) + 3} y={MARGIN.top + 10}>
              {b.label}
            </text>
          </g>
        ))}
        {ticksY.map((v) => (
          <g key={`y${v}`}>
            <line className="grid" x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={y(v)} y2={y(v)} />
            <text className="axis" x={MARGIN.left - 4} y={y(v) + 3} textAnchor="end">
              {yFormat(v)}
            </text>
          </g>
        ))}
        {ticksX.map((t) => (
          <text key={`x${t}`} className="axis" x={x(t)} y={height - 6} textAnchor="middle">
            {t}s
          </text>
        ))}
        {lines.map((l) => (
          <g key={l.label}>
            <line className="threshold" x1={MARGIN.left} x2={WIDTH - MARGIN.right} y1={y(l.value)} y2={y(l.value)} />
            <text className="threshold-label" x={WIDTH - MARGIN.right - 2} y={y(l.value) - 3} textAnchor="end">
              {l.label}
            </text>
          </g>
        ))}
        {series.map((s) => (
          <path
            key={s.name}
            d={linePath(s.points, x, clampY, s.step)}
            fill="none"
            stroke={s.color}
            strokeWidth={s.thin ? 1 : 2}
            strokeLinejoin="round"
          />
        ))}
        {/* `条件 && 要素` は、条件が true のときだけ要素を描く（false なら何も描かない）。ERB の <% if %> に当たる */}
        {cursorT !== null && <line className="cursor" x1={x(cursorT)} x2={x(cursorT)} y1={MARGIN.top} y2={height - MARGIN.bottom} />}
      </svg>
    </figure>
  )
}
