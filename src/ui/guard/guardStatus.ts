/**
 * 見守り画面（#15）に出す文を、判定の結果から決める。React に依存しない純粋な関数なので、単体テストで確かめる。
 *
 * 画面の上から：
 * - 見出し（いちばん大きい字）：準備中 ／ 周りの状態を覚えています ／ Lv.0 見守り中 ／ Lv.1 注意 ／ Lv.2 警戒
 * - 説明（1行）：キャリブレーションの残り・今のレベルの意味
 * - 注意（あれば）：センサーが止まった・警戒を休んでいる・解除のあと
 */
import type { PipelineTick } from '../../core/pipeline.ts'
import type { SensorHealth } from '../../sensors/health.ts'

/** 見出しの色分け。CSS のクラス名にそのまま使う */
export type GuardTone = 'idle' | 'calibrating' | 'lv0' | 'lv1' | 'lv2'

export interface GuardStatus {
  tone: GuardTone
  title: string
  detail: string
  /** 気づいてほしいこと（上から順に出す）。なければ空 */
  notices: string[]
}

const LEVELS = [
  { tone: 'lv0', title: 'Lv.0 見守り中', detail: 'いつもの帰り道の様子です' },
  { tone: 'lv1', title: 'Lv.1 注意', detail: '周りの音か動きが、いつもと違います' },
  { tone: 'lv2', title: 'Lv.2 警戒', detail: '音と動きの両方が、いつもと大きく違います' },
] as const

/**
 * 最新の判定の結果（まだなければ null）とセンサーの状態から、画面に出す文を決める。
 * 判定の結果は 0.5秒ごとに届くので、この関数も同じ間隔で呼ばれる
 */
export function guardStatus(tick: PipelineTick | null, health: SensorHealth | null): GuardStatus {
  const notices: string[] = []
  // センサーが止まると、判定がまったく出なくなる（health.ts）。何よりも先に知らせる
  if (health?.audioStalled) notices.push('⚠ マイクの音が届いていません。見守りを止めて、もう一度始めてください')
  if (health?.motionStalled) notices.push('⚠ 動きのセンサーが届いていません。見守りを止めて、もう一度始めてください')

  if (tick === null) {
    return { tone: 'idle', title: '準備しています', detail: 'マイクと動きのセンサーを始めています', notices }
  }

  const { anomaly, alert, activity } = tick
  if (alert.level === null) {
    // 覚えるのは歩いている間だけ（pipeline.ts）。立ち止まっている間は残りが減らないので、そう書く
    const left = Math.ceil(anomaly.calibrationLeftSec)
    const walking = activity === 'walk'
    return {
      tone: 'calibrating',
      title: '周りの状態を覚えています',
      detail: walking ? `歩いている間に覚えます。残り約 ${left}秒` : `歩き出すと覚え始めます（残り約 ${left}秒。止まっている間は進みません）`,
      notices,
    }
  }

  const level = LEVELS[alert.level]
  // 休んでいる理由は、片方だけ出す。解除のあとは、乗り物の中でも「解除したから」が先に分かるほうがよい
  if (alert.suppressed) notices.push('解除したので、しばらく警戒を上げません')
  else if (alert.gated) notices.push('乗り物の中か、しばらく止まっているので、警戒を上げていません')
  return { tone: level.tone, title: level.title, detail: level.detail, notices }
}
