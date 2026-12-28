/**
 * 接近センサー（後ろの人に気づくための、外付けのセンサー）の知らせを、機種によらない形で持つ（#37・ADR-009）。
 *
 * 今は SwitchBot 人感センサーPro（Bluetooth の電波）。将来は M5Stack ＋ サーマルカメラ（MLX90640）などに替わりうる。
 * 機種ごとの読み方は sensors/ の入力の側に閉じ込め、ここから先（記録・再生・判定）は、この形だけを見る。
 *
 * 外付けのセンサーの知らせは、いつも届くとは限らない（体が電波をさえぎる・電池・離れすぎ。実機で 93秒届かないことがあった）。
 * そこで「最後に届いた値が古すぎれば、分からない（unknown）」とする。届かない間を「いない」とみなさない。
 *
 * | 状態 | 意味 |
 * |------|------|
 * | present | 人を検知している（センサーが知らせた） |
 * | absent | 人はいない（センサーが知らせた） |
 * | unknown | 分からない。知らせが staleSec 秒より長く届いていない、または一度も届いていない |
 */

/** センサーが知らせる状態 */
export type ProximityState = 'present' | 'absent'
/** ある時刻の読み。知らせが届いていなければ unknown */
export type ProximityReading = ProximityState | 'unknown'

/** 接近センサーの知らせ1つ */
export interface ProximitySample {
  /** 計測を始めてからの時刻（秒） */
  t: number
  /** どの機器か（'switchbot-presence'。将来 'm5-thermal' など）。機器の番号（MAC アドレス）は持たない */
  device: string
  state: ProximityState
  /** センサーが知らせる、状態が変わってからの秒数。知らせない機種は undefined */
  sinceChangeSec?: number
  /** 電波の強さ（dBm）。届きやすさの目安。無線でない機種は undefined */
  rssi?: number
  // あとで足す（M5Stack・サーマルカメラ）：近さの度合い（0〜1）・方向など。熱画像そのものは持たない（映像を保存しない）
}

/** これより長く知らせが届かなければ「分からない」とする秒数。SwitchBot は 1〜6秒に1回届くため、その倍ほど */
export const STALE_SEC = 10
/** 同じ状態が続く間、記録に残す間隔（秒）。届いていることを残すため、状態が変わらなくても間を空けて残す */
export const KEEP_EVERY_SEC = 5

/**
 * 時刻 t の読み。t より前で最後に届いた知らせが、staleSec 秒以内なら、その状態。古ければ unknown。
 * samples は時刻の順に並んでいること
 */
export function proximityAt(samples: readonly ProximitySample[], t: number, staleSec = STALE_SEC): ProximityReading {
  // findLast は、後ろから探して最初に条件に合うもの。Ruby の samples.reverse.find { ... }
  const last = samples.findLast((s) => s.t <= t)
  if (last === undefined || t - last.t > staleSec) return 'unknown'
  return last.state
}

/**
 * 受け取った知らせを、記録に残すか。状態が変わったときと、前に残してから keepEverySec 秒たったときだけ残す。
 * SwitchBot は1秒に何度も届くことがあるので、全部は残さない（1時間で 720行ほど）
 */
export function shouldKeep(prev: ProximitySample | null, next: ProximitySample, keepEverySec = KEEP_EVERY_SEC): boolean {
  if (prev === null) return true
  return prev.state !== next.state || next.t - prev.t >= keepEverySec
}

/** 知らせが届かなかった区間（staleSec 秒より長い空白）。記録の再生で、「分からない」区間を出すため */
export function proximityGaps(
  samples: readonly ProximitySample[],
  durationSec: number,
  staleSec = STALE_SEC,
): { startSec: number; endSec: number }[] {
  // 最初の知らせの前・知らせと知らせの間・最後の知らせのあと、を順に見る
  const times = [0, ...samples.map((s) => s.t), durationSec]
  const gaps: { startSec: number; endSec: number }[] = []
  for (let i = 1; i < times.length; i += 1) {
    // 最初の区間は「始めてから最初に届くまで」なので、staleSec を待たずに分からない区間とする
    const from = i === 1 ? 0 : times[i - 1] + staleSec
    if (times[i] > from) gaps.push({ startSec: from, endSec: times[i] })
  }
  return gaps
}
