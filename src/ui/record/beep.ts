/**
 * テストの場面（#183）の合図の音。スマホをポケットに入れたままでも、始まりと終わりが分かるようにする。
 *
 * - 振動は使わない。揺れが、もみ合いの記録に混ざるため
 * - 音はマイクにも入る。短く（0.2秒ほど）して、音の特徴量への影響を小さくする
 * - ブラウザは、ボタンを押したときでないと音を始めさせないことがある。そのため「始める」を押したときに
 *   'ready' を鳴らし、その AudioContext を使い回す
 */
type BeepKind = 'ready' | 'start' | 'end'

/** 音の高さ（Hz）と、鳴らす回数。終わりは 2回にして、始まりと聞き分けられるようにする */
const TONES: Record<BeepKind, { hz: number; times: number }> = {
  ready: { hz: 660, times: 1 },
  start: { hz: 880, times: 1 },
  end: { hz: 880, times: 2 },
}
const TONE_SEC = 0.18
const GAP_SEC = 0.12

let context: AudioContext | null = null

export function beep(kind: BeepKind): void {
  try {
    context ??= new AudioContext()
    void context.resume()
    const { hz, times } = TONES[kind]
    for (let i = 0; i < times; i++) {
      const at = context.currentTime + i * (TONE_SEC + GAP_SEC)
      const osc = context.createOscillator()
      const gain = context.createGain()
      osc.frequency.value = hz
      // 鳴り始めと終わりを少しなめらかにする（ぷつっという音を防ぐ）
      gain.gain.setValueAtTime(0, at)
      gain.gain.linearRampToValueAtTime(0.4, at + 0.01)
      gain.gain.linearRampToValueAtTime(0, at + TONE_SEC)
      osc.connect(gain).connect(context.destination)
      osc.start(at)
      osc.stop(at + TONE_SEC)
    }
  } catch {
    // 音が出せなくても、記録とラベルは続ける（ラベルの時刻は、押した時刻から決まる）
  }
}
