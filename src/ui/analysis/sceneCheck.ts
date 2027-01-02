/**
 * 記録モードのテストの場面（#183）ごとに、判定がどう動いたかを集計する。
 *
 * 友人に頼んだもみ合い・後ろからの接近のテスト（#139・#37・#157）の答え合わせ。
 *
 * | 場面 | 見るもの |
 * |---|---|
 * | もみ合い（scuffle_） | 「大きな揺れ」の秒数・最高の警戒レベル・Lv.1 / Lv.2 になるまでの秒数。Lv.1 に届かなければ見逃し |
 * | 後ろからの接近（approach_） | 接近センサーが「検知」になるまでの秒数。警戒レベルも同じく出す |
 *
 * React にもブラウザにも依存しない純粋な関数（tests/unit/sceneCheck.test.ts）。
 */
import type { AlertLevel } from '../../core/alertLevel.ts'
import type { PipelineTick } from '../../core/pipeline.ts'
import type { ProximitySample } from '../../core/proximity.ts'
import { isScuffle, parseLabelName, type Placement, type TestScene } from '../../sensors/recordingLabels.ts'
import type { Label } from '../../sensors/SensorSource.ts'

/** 判定の間隔（秒）。秒数は、当てはまった判定の数 × これ */
const TICK_SEC = 0.5

export interface SceneCheck {
  label: Label
  scene: TestScene
  placement: Placement
  /** 区間の中の判定の数 */
  ticks: number
  /** 「大きな揺れ」と判定された秒数（#120 で見直したあと） */
  largeShakeSec: number
  /** 見直す前に「大きな揺れ」だった秒数。見直しで消えた分が分かる */
  rawLargeShakeSec: number
  /** 区間の中の最高の警戒レベル。判定がない・覚えている途中だけなら null */
  maxLevel: AlertLevel | null
  /** 区間が始まってから Lv.1 以上・Lv.2 になるまでの秒数。ならなければ null */
  lv1DelaySec: number | null
  lv2DelaySec: number | null
  /** 区間が始まってから、接近センサーが「検知」を知らせるまでの秒数。知らせがなければ null */
  proximityDelaySec: number | null
  /** もみ合いの場面で、Lv.1 に届かなかった（見逃し） */
  missed: boolean
}

/** ラベルのうち、テストの場面（scene:…）だけを集計する */
export function sceneChecks(ticks: readonly PipelineTick[], labels: readonly Label[], proximity: readonly ProximitySample[] = []): SceneCheck[] {
  return labels.flatMap((label) => {
    const parsed = parseLabelName(label.name)
    // 'scene' in parsed で、テストの場面だけに絞る（型も絞り込まれる）。flatMap で [] を返すと、その要素は消える
    if (parsed === null || !('scene' in parsed)) return []
    const inside = ticks.filter((tick) => tick.t >= label.startSec && tick.t <= label.endSec)
    const levels = inside.flatMap((tick) => (tick.alert.level === null ? [] : [tick.alert.level]))
    const firstAt = (min: AlertLevel) => inside.find((tick) => (tick.alert.level ?? 0) >= min)?.t ?? null
    const sinceStart = (t: number | null) => (t === null ? null : t - label.startSec)
    const present = proximity.find((p) => p.state === 'present' && p.t >= label.startSec && p.t <= label.endSec)
    const maxLevel = levels.length === 0 ? null : (Math.max(...levels) as AlertLevel)
    const check: SceneCheck = {
      label,
      scene: parsed.scene,
      placement: parsed.placement,
      ticks: inside.length,
      largeShakeSec: inside.filter((tick) => tick.activity === 'largeShake').length * TICK_SEC,
      rawLargeShakeSec: inside.filter((tick) => tick.rawActivity === 'largeShake').length * TICK_SEC,
      maxLevel,
      lv1DelaySec: sinceStart(firstAt(1)),
      lv2DelaySec: sinceStart(firstAt(2)),
      proximityDelaySec: sinceStart(present?.t ?? null),
      missed: isScuffle(parsed.scene) && (maxLevel ?? 0) < 1,
    }
    return [check]
  })
}
