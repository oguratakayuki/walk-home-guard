/**
 * 選んだ時刻の中身：今の動き・警戒レベル・マハラノビス距離と、特徴量ごとの z スコア。
 *
 * z スコアとマハラノビス距離を並べるのは、違いを目で見るため（docs/05-math.md の 3）。
 * - z スコア：特徴量を1つずつ、普段の平均から標準偏差いくつ分ずれたかを見る
 * - マハラノビス距離の2乗 d²：普段の「組み合わせ」（一緒に動く特徴量の関係）から、どれだけ外れたかを見る。
 *   z が1つも大きくなくても、普段は一緒に動く値がばらばらに動けば d² は大きくなる
 */
import type { PipelineTick } from '../../core/pipeline.ts'
import { FEATURE_NAMES } from '../../core/featureVector.ts'
import { ACTIVITY_LABELS, FEATURE_LABELS } from './labels.ts'

/** まとまりの画面の名前（featureVector.ts の FEATURE_GROUPS） */
const GROUP_TITLES: Record<string, string> = {
  audio: '音だけ',
  audioLoud: '音の大きさと急な変化（Lv.2 に使う）',
  motion: '動きだけ',
  motionWithoutTilt: '動きだけ（傾きなし。Lv.2 に使う）',
}

/** z スコアの棒の長さの上限（この値で棒が端まで届く） */
const Z_BAR_MAX = 6

export function TickDetail({ tick }: { tick: PipelineTick }) {
  const { anomaly, alert, activity, transport } = tick
  if (anomaly.calibrating) {
    return (
      <section className="detail">
        <h3>{tick.t}秒</h3>
        <p className="note">キャリブレーション中（普段の状態を覚えている）。まだスコアは出ません。</p>
      </section>
    )
  }
  return (
    <section className="detail">
      <h3>
        {tick.t}秒：Lv.{alert.level}・{ACTIVITY_LABELS[activity]}
        {transport.mode === 'vehicle' && '（乗り物の中）'}
        {tick.placed && '・置いてある'}
        {alert.gated && '・上げるのを休み中'}
        {alert.suppressed && '・解除のあとで抑止中'}
        {alert.handling && '・操作中'}
      </h3>
      <table className="d2">
        <tbody>
          <tr>
            <th>全体</th>
            <td>d² = {anomaly.d2.toFixed(1)}</td>
            <td>閾値 {anomaly.threshold.toFixed(1)}</td>
            <td>{ratioText(anomaly.d2, anomaly.threshold)}</td>
          </tr>
          {anomaly.groups.map((g) => (
            <tr key={g.name}>
              <th>{GROUP_TITLES[g.name] ?? g.name}</th>
              <td>d² = {g.d2.toFixed(1)}</td>
              <td>閾値 {g.threshold.toFixed(1)}</td>
              <td>{ratioText(g.d2, g.threshold)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <table className="features">
        <thead>
          <tr>
            <th>特徴量</th>
            <th>値</th>
            <th>z スコア（普段とのずれ）</th>
          </tr>
        </thead>
        <tbody>
          {FEATURE_NAMES.map((name, i) => {
            const z = anomaly.z[i]
            const label = FEATURE_LABELS[name]
            // 棒の長さ（%）。Math.min で上限を決めておき、極端な値で表がはみ出さないようにする
            const width = (Math.min(Math.abs(z), Z_BAR_MAX) / Z_BAR_MAX) * 100
            return (
              <tr key={name}>
                <th>{label?.title ?? name}</th>
                <td>
                  {formatValue(tick.x[i])} {label?.unit}
                </td>
                <td>
                  <span className={`zbar ${z >= 0 ? 'up' : 'down'}`} style={{ width: `${width}%` }} />
                  <span className="zvalue">{z >= 0 ? '+' : ''}{z.toFixed(1)}</span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      <p className="note">
        z スコアは特徴量を1つずつ見たずれ、d² は普段の「組み合わせ」からのずれです。
        普段より小さい向き（静かになる・止まる）は危険のしるしではないので、d² では普段と同じとみなします（z には出ます）。
      </p>
    </section>
  )
}

function ratioText(d2: number, threshold: number): string {
  const ratio = d2 / threshold
  return ratio >= 1 ? `閾値の ${ratio.toFixed(1)}倍` : '閾値未満'
}

/** 桁の大きさに合わせて、見やすい桁数で出す（3000Hz は整数、0.12 は小数2桁） */
function formatValue(v: number): string {
  if (Math.abs(v) >= 100) return v.toFixed(0)
  if (Math.abs(v) >= 1) return v.toFixed(1)
  return v.toFixed(2)
}
