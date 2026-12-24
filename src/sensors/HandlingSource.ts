/**
 * スマホの操作の知らせを SensorSource として流す（#103）。
 *
 * - このアプリの画面へのタッチ（pointerdown）。どこを押したかは持たない（時刻だけ）
 * - このアプリが前に出た・裏に回った（visibilitychange。画面を消したときも hidden になる）。
 *   始めたときの状態も1回流す（記録の再生で、最初から画面を見ていたかが分かるように）
 *
 * ほかのアプリを見ている間は、このアプリは裏なので分からない（画面の点灯は、ネイティブのプラグインが要る。#103）。
 * 受け取った側（core/handling.ts）が、操作中かを決める。
 */
import type { HandlingAction } from '../core/handling.ts'
import type { SensorListener, SensorSource } from './SensorSource.ts'

export class HandlingSource implements SensorSource {
  readonly name = 'handling'
  private onPointer: (() => void) | null = null
  private onVisibility: (() => void) | null = null
  private finish: (() => void) | null = null

  /** @param startedAtMs 計測を始めた時刻（performance.now() の値）。ほかの入力と同じ時計にそろえる */
  async start(listener: SensorListener, startedAtMs = performance.now()): Promise<void> {
    const emit = (action: HandlingAction) => listener({ kind: 'handling', t: (performance.now() - startedAtMs) / 1000, action })
    const visibility = (): HandlingAction => (document.visibilityState === 'visible' ? 'visible' : 'hidden')
    this.onPointer = () => emit('touch')
    this.onVisibility = () => emit(visibility())
    // capture: true で、ボタンが押されたことを、ボタン側の処理より先に受け取る（止めるボタンのタッチも取りこぼさない）
    document.addEventListener('pointerdown', this.onPointer, { capture: true, passive: true })
    document.addEventListener('visibilitychange', this.onVisibility)
    emit(visibility())
    await new Promise<void>((resolve) => {
      this.finish = resolve
    })
  }

  stop(): void {
    if (this.onPointer) document.removeEventListener('pointerdown', this.onPointer, { capture: true })
    if (this.onVisibility) document.removeEventListener('visibilitychange', this.onVisibility)
    this.onPointer = null
    this.onVisibility = null
    this.finish?.()
    this.finish = null
  }
}
