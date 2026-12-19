/**
 * 入力（SensorSource）を、検知のパイプライン（src/core/pipeline.ts）につなぐ。
 *
 * イベントの種類（kind）で振り分けるだけの薄い関数。マイク・録音の再生・合成データのどれでも同じように動くので、
 * リプレイで確かめた結果を、そのまま実機での動きの説明として使える（docs/02-data-flow.md）。
 *
 * 使い方：
 *   const pipeline = new DetectionPipeline(recording.sampleRate)
 *   await detect(new PlaybackSource('replay', recording), pipeline, (tick) => console.log(tick.alert.level))
 */
import type { DetectionPipeline, PipelineTick } from '../core/pipeline.ts'
import type { SensorSource } from './SensorSource.ts'

/**
 * source を流し、0.5秒ごとの判定の結果を onTick に渡す。入力が終わると、戻り値の Promise が完了する。
 * 途中で止めたいときは source.stop() を呼ぶ。
 */
export function detect(
  source: SensorSource,
  pipeline: DetectionPipeline,
  onTick: (tick: PipelineTick) => void,
): Promise<void> {
  return source.start((event) => {
    // kind で分岐すると、その中では event の型が絞り込まれる（AudioChunk なら samples が使える）
    switch (event.kind) {
      case 'audio':
        if (event.sampleRate !== pipeline.sampleRate) {
          // 周波数が違うと、特徴量の時刻と周波数がすべてずれる。黙って続けず、止める
          throw new Error(`音のサンプリング周波数が違う：入力 ${event.sampleRate}Hz、パイプライン ${pipeline.sampleRate}Hz`)
        }
        pipeline.pushAudio(event.samples).forEach(onTick)
        break
      case 'motion':
        pipeline.pushMotion(event).forEach(onTick)
        break
      case 'heartbeat':
        // 今は使わない。外部の BLE センサー（#36）で、入力が途切れたことの検知に使う
        break
    }
  })
}
