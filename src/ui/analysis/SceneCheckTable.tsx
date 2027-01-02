/**
 * テストの場面ごとの答え合わせの表（#183）。記録モードの記録を解析ビューで流したときに出す。
 *
 * 1行が1つの場面。もみ合いなのに Lv.1 に届かなかった行（見逃し）を、赤くする。
 * 集計は sceneCheck.ts（純粋な関数）。ここは並べるだけ。
 */
import { PLACEMENT_LABELS, TEST_SCENE_LABELS } from './labels.ts'
import type { SceneCheck } from './sceneCheck.ts'

const sec = (v: number | null) => (v === null ? '—' : `${v}秒`)

export function SceneCheckTable({ checks }: { checks: readonly SceneCheck[] }) {
  return (
    <section>
      <h3>テストの場面ごとの答え合わせ</h3>
      <p className="note">
        もみ合いは Lv.1 以上になるのが目安です。届かなかった行は赤くなります。「見直す前」は、回転のくり返しで外す前（#120）の秒数です。
      </p>
      <table className="checks">
        <thead>
          <tr>
            <th>場面</th>
            <th>置き場所</th>
            <th>時刻</th>
            <th>大きな揺れ</th>
            <th>見直す前</th>
            <th>最高</th>
            <th>Lv.1 まで</th>
            <th>Lv.2 まで</th>
            <th>接近の検知まで</th>
          </tr>
        </thead>
        <tbody>
          {checks.map((c) => (
            <tr key={`${c.label.name}-${c.label.startSec}`} className={c.missed ? 'bad' : undefined}>
              <td>{TEST_SCENE_LABELS[c.scene]}</td>
              <td>{PLACEMENT_LABELS[c.placement]}</td>
              <td>
                {Math.round(c.label.startSec)}〜{Math.round(c.label.endSec)}秒
              </td>
              <td>{sec(c.largeShakeSec)}</td>
              <td>{sec(c.rawLargeShakeSec)}</td>
              <td>{c.maxLevel === null ? '—' : `Lv.${c.maxLevel}`}</td>
              <td>{sec(c.lv1DelaySec)}</td>
              <td>{sec(c.lv2DelaySec)}</td>
              <td>{sec(c.proximityDelaySec)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  )
}
