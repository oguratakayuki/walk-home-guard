/**
 * 区間ごとの移動手段の答え合わせの表（#90）。記録モードの記録を解析ビューで流したときに出す。
 *
 * 1行が1つの区間。合わなかった区間（割合が低い・合うまでが長い・待つのに乗り物）を、色で目立たせる。
 * 集計は transportCheck.ts（純粋な関数）。ここは並べるだけ。
 */
import type { TransportCheck } from './transportCheck.ts'
import { TRANSPORT_SEGMENT_LABELS } from './labels.ts'

/** 降りて歩いたとき、「徒歩」になるまでの目安（秒）。#90 の完了の条件 */
const FOOT_WITHIN_SEC = 30

const EXPECTED_TEXT = { vehicle: '乗り物', notVehicle: '乗り物でない' } as const

/** 区間が期待どおりでなかったか（行を目立たせる） */
function isBad(c: TransportCheck): boolean {
  // 待つ：一度でも乗り物なら外れ。徒歩：降りた直後は乗り物のままの時間があるので、合わせて目安の秒数を超えたら外れ
  if (c.expected === 'notVehicle') return c.segment === 'wait' ? c.vehicleSec > 0 : c.vehicleSec > FOOT_WITHIN_SEC
  if (c.expected === 'vehicle') return (c.matchRate ?? 0) < 0.8
  return false
}

const sec = (v: number | null) => (v === null ? '—' : `${v}秒`)

export function TransportCheckTable({ checks }: { checks: readonly TransportCheck[] }) {
  return (
    <section>
      <h3>区間ごとの移動手段の答え合わせ</h3>
      <p className="note">
        「待つ」は乗り物の秒数が 0、降りたあとの「徒歩」は {FOOT_WITHIN_SEC}秒以内に合うのが目安です（#90）。目安から外れた行は赤くなります。
      </p>
      <table className="checks">
        <thead>
          <tr>
            <th>区間</th>
            <th>時刻</th>
            <th>期待</th>
            <th>合っていた割合</th>
            <th>合うまで</th>
            <th>乗り物の秒数</th>
            <th>速さの最大</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((c) => (
            <tr key={`${c.label.name}-${c.label.startSec}`} className={isBad(c) ? 'bad' : undefined}>
              <td>{TRANSPORT_SEGMENT_LABELS[c.segment]}</td>
              <td>
                {Math.round(c.label.startSec)}〜{Math.round(c.label.endSec)}秒
              </td>
              <td>{c.expected === null ? '—' : EXPECTED_TEXT[c.expected]}</td>
              <td>{c.matchRate === null ? '—' : `${Math.round(c.matchRate * 100)}%`}</td>
              <td>{sec(c.firstMatchSec)}</td>
              <td>{sec(c.vehicleSec)}</td>
              <td>{c.maxSpeedKmh === null ? '—' : `${c.maxSpeedKmh.toFixed(1)} km/h`}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
