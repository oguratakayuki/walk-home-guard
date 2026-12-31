/**
 * 記録モード（#21）のラベルの区間ごとに、移動手段の判定（TransportTracker）が合っていたかを集計する（#90）。
 *
 * 実機の記録で、しきい値（乗り物に入る・降りる）を見直すための答え合わせ。#90 の完了の条件にそのまま対応する。
 * - 「バス待ちを乗り物と判定しない」→ 区間「待つ」で、乗り物と判定された秒数が 0
 * - 「降りて歩けば 30秒以内に出る」→ 区間「徒歩」で、合うまでの秒数が 30 以下
 *
 * | 区間 | 期待する判定 |
 * |---|---|
 * | バス・電車・車 | 乗り物（vehicle） |
 * | 徒歩・待つ | 乗り物でない（foot か unknown。警戒の側は unknown を徒歩と同じに扱う。ADR-006） |
 * | 自転車 | 決めない（乗り物と判定された割合だけを出す） |
 *
 * React にもブラウザにも依存しない純粋な関数（tests/unit/transportCheck.test.ts）。
 */
import type { PipelineTick } from '../../core/pipeline.ts'
import type { TransportMode } from '../../core/transport.ts'
import { parseLabelName, type TransportSegment } from '../../sensors/recordingLabels.ts'
import type { Label } from '../../sensors/SensorSource.ts'

/** 判定の間隔（秒）。秒数は、合わなかった判定の数 × これ */
const TICK_SEC = 0.5

/** 区間ごとに期待する判定。null は期待なし */
const EXPECTED: Record<TransportSegment, 'vehicle' | 'notVehicle' | null> = {
  bus: 'vehicle',
  train: 'vehicle',
  subway: 'vehicle',
  car: 'vehicle',
  foot: 'notVehicle',
  wait: 'notVehicle',
  bicycle: null,
}

export interface TransportCheck {
  label: Label
  segment: TransportSegment
  expected: 'vehicle' | 'notVehicle' | null
  /** 区間の中の判定の数 */
  ticks: number
  /** 期待どおりだった割合（0〜1）。期待なし・判定がないときは null */
  matchRate: number | null
  /** 区間の始まりから、初めて期待どおりになるまでの秒数。最後までならなければ null */
  firstMatchSec: number | null
  /** 乗り物と判定された秒数 */
  vehicleSec: number
  /** 区間の中の、位置の速さの最大（km/h）。速さが届いていなければ null */
  maxSpeedKmh: number | null
}

function matches(expected: 'vehicle' | 'notVehicle', mode: TransportMode): boolean {
  return expected === 'vehicle' ? mode === 'vehicle' : mode !== 'vehicle'
}

/** ラベルのうち、移動の区間（transport:…）だけを集計する。印やほかのラベルは飛ばす */
export function transportChecks(ticks: readonly PipelineTick[], labels: readonly Label[]): TransportCheck[] {
  return labels.flatMap((label) => {
    const parsed = parseLabelName(label.name)
    // 'segment' in parsed で、区間か印かを見分ける（型も絞り込まれる）。flatMap で [] を返すと、その要素は消える
    if (parsed === null || !('segment' in parsed)) return []
    const expected = EXPECTED[parsed.segment]
    // 区間の終わりの時刻は、次の区間の始まり。両方に数えないよう、終わりは含めない
    const inside = ticks.filter((tick) => tick.t >= label.startSec && tick.t < label.endSec)
    const matched = expected === null ? [] : inside.filter((tick) => matches(expected, tick.transport.mode))
    const speeds = inside.flatMap((tick) => (tick.transport.speedMps === null ? [] : [tick.transport.speedMps * 3.6]))
    const check: TransportCheck = {
      label,
      segment: parsed.segment,
      expected,
      ticks: inside.length,
      matchRate: expected === null || inside.length === 0 ? null : matched.length / inside.length,
      firstMatchSec: matched.length === 0 ? null : matched[0].t - label.startSec,
      vehicleSec: inside.filter((tick) => tick.transport.mode === 'vehicle').length * TICK_SEC,
      maxSpeedKmh: speeds.length === 0 ? null : Math.max(...speeds),
    }
    return [check]
  })
}
