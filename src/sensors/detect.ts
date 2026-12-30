/**
 * 入力（SensorSource）を、検知のパイプライン（src/core/pipeline.ts）につなぐ。
 *
 * イベントの種類（kind）で振り分ける。マイク・録音の再生・合成データのどれでも同じように動くので、
 * リプレイで確かめた結果を、そのまま実機での動きの説明として使える（docs/02-data-flow.md）。
 *
 * 実機の入力（#14）のために、次の2つを挟む。再生では、どちらも何もしない。
 * - 音のかたまりを、共通の時計にそろえる（開始の遅れ・途切れ・ずれを無音で埋める。audioAlign.ts）
 * - 音・動きのどちらかが止まったら知らせる（ハートビートのたびに確かめる。health.ts）
 *
 * 使い方：
 *   const pipeline = new DetectionPipeline(recording.sampleRate)
 *   await detect(new PlaybackSource('replay', recording), pipeline, (tick) => console.log(tick.alert.level))
 */
import type { DetectionPipeline, PipelineTick } from '../core/pipeline.ts'
import { AudioAligner } from './audioAlign.ts'
import { HealthMonitor, hasSound, type SensorHealth } from './health.ts'
import type { SensorSource } from './SensorSource.ts'

/**
 * source を流し、0.5秒ごとの判定の結果を onTick に渡す。入力が終わると、戻り値の Promise が完了する。
 * 途中で止めたいときは source.stop() を呼ぶ。
 * onHealth を渡すと、音・動きが止まった・戻ったときに呼ばれる（最初の確かめでも1回呼ばれる）。
 */
export function detect(
  source: SensorSource,
  pipeline: DetectionPipeline,
  onTick: (tick: PipelineTick) => void,
  onHealth?: (health: SensorHealth) => void,
): Promise<void> {
  const aligner = new AudioAligner(pipeline.sampleRate)
  const health = new HealthMonitor()
  return source.start((event) => {
    // kind で分岐すると、その中では event の型が絞り込まれる（AudioChunk なら samples が使える）
    switch (event.kind) {
      case 'audio':
        if (event.sampleRate !== pipeline.sampleRate) {
          // 周波数が違うと、特徴量の時刻と周波数がすべてずれる。黙って続けず、止める
          throw new Error(`音のサンプリング周波数が違う：入力 ${event.sampleRate}Hz、パイプライン ${pipeline.sampleRate}Hz`)
        }
        for (const samples of aligner.align(event.t, event.samples)) pipeline.pushAudio(samples).forEach(onTick)
        // 0 だけのかたまりは、届いていないとみなす（Android が裏に回ったアプリに渡す無音。health.ts）
        if (hasSound(event.samples)) health.onAudio(event.t + event.samples.length / event.sampleRate)
        break
      case 'audioFeatures':
        // 記録モードの記録の再生（#21）。特徴量は、記録したときに音が届いていた時刻のものだけ
        pipeline.pushAudioFeatures(event.features).forEach(onTick)
        health.onAudio(event.t)
        break
      case 'motion':
        pipeline.pushMotion(event).forEach(onTick)
        health.onMotion(event.t)
        break
      case 'speed':
        pipeline.pushSpeed(event)
        break
      case 'handling':
        pipeline.pushHandling(event)
        break
      case 'proximity':
        // 接近センサー（#37）は、まだ判定に使わない。記録して、止まっている間の検知が当てになるかを確かめてから決める（案A）
        break
      case 'position':
      case 'pressure':
      case 'gnss':
        // 位置・気圧・衛星（#185）は、まだ警戒の判定に使わない。地下の判定（#186）は、登録した移動の側で使う
        break
      case 'heartbeat': {
        const { changed, ...state } = health.check(event.t)
        if (changed) onHealth?.(state)
        break
      }
    }
  })
}
