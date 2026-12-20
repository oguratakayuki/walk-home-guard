/**
 * グラフの座標の計算。時刻と値を、SVG の上の位置（ピクセル）に直す。
 *
 * React にもブラウザにも依存しない純粋な関数だけを置き、tests/unit/chartGeometry.test.ts で確かめる。
 * 描くのは TimeChart.tsx（SVG の要素を並べるだけ）。
 *
 * SVG の座標は、左上が (0, 0) で、下に行くほど y が大きい。グラフは値が大きいほど上に描きたいので、
 * y の向きを逆にする（linearScale の range に [下端, 上端] を渡す）。
 */

/** グラフの1点。値がない時刻（キャリブレーション中など）は v を null にし、線を途切れさせる */
export interface Point {
  t: number
  v: number | null
}

/**
 * 一次関数で、domain（値の範囲）を range（ピクセルの範囲）に移す関数を作る。
 * 例：linearScale([0, 10], [0, 500]) は、5 を 250 に移す。
 * 範囲の外の値は、範囲の外にそのまま移す（切り詰めは呼ぶ側で行う）。
 */
export function linearScale([d0, d1]: readonly [number, number], [r0, r1]: readonly [number, number]): (value: number) => number {
  // domain の幅が 0（点が1つだけ）のときは、割り算が壊れないよう range の始まりに置く
  if (d1 === d0) return () => r0
  const k = (r1 - r0) / (d1 - d0)
  return (value) => r0 + (value - d0) * k
}

/**
 * 点の並びを、SVG の <path> の d 属性（"M x y L x y ..."）にする。
 * M は「ペンを持ち上げてそこへ移る」、L は「そこまで線を引く」。値が null の点で線を途切れさせ、
 * 次に値がある点から M で描き直す。
 *
 * @param step true なら階段状に描く（警戒レベルのように、次の時刻まで同じ値が続くもの）
 */
export function linePath(points: readonly Point[], x: (t: number) => number, y: (v: number) => number, step = false): string {
  const parts: string[] = []
  let penDown = false
  let lastY = 0
  for (const { t, v } of points) {
    if (v === null) {
      penDown = false
      continue
    }
    const px = round(x(t))
    const py = round(y(v))
    if (!penDown) {
      parts.push(`M${px} ${py}`)
    } else if (step) {
      // 前の高さのまま横に進んでから、縦に移る
      parts.push(`L${px} ${lastY}`, `L${px} ${py}`)
    } else {
      parts.push(`L${px} ${py}`)
    }
    penDown = true
    lastY = py
  }
  return parts.join(' ')
}

/**
 * 値の範囲 [min, max] に、きりのよい目盛りを返す（例：0〜87 → 0, 20, 40, 60, 80）。
 * 間隔は 1・2・5 × 10 の累乗から、目盛りが count 個前後になるものを選ぶ。
 */
export function niceTicks(min: number, max: number, count = 5): number[] {
  if (!(max > min) || count < 1) return [min]
  const rough = (max - min) / count
  const power = 10 ** Math.floor(Math.log10(rough))
  // find は Ruby の find / detect。1・2・5・10 のうち、rough 以上になる最初の倍率
  const unit = [1, 2, 5, 10].map((m) => m * power).find((u) => u >= rough) ?? 10 * power
  const ticks: number[] = []
  for (let v = Math.ceil(min / unit) * unit; v <= max + unit * 1e-9; v += unit) {
    // 0.1 + 0.2 = 0.30000000000000004 のような誤差を、目盛りの桁で丸める
    ticks.push(round(v, unit < 1 ? Math.ceil(-Math.log10(unit)) : 0))
  }
  return ticks
}

/** 点の値の最小・最大（null は除く）。値が1つもなければ fallback を返す */
export function extent(points: readonly Point[], fallback: [number, number] = [0, 1]): [number, number] {
  let min = Infinity
  let max = -Infinity
  for (const { v } of points) {
    if (v === null) continue
    if (v < min) min = v
    if (v > max) max = v
  }
  return min === Infinity ? fallback : [min, max]
}

/** 小数点以下 digits 桁に丸める。SVG の d 属性を短くし、テストで比べやすくする */
function round(value: number, digits = 1): number {
  const k = 10 ** digits
  return Math.round(value * k) / k
}
