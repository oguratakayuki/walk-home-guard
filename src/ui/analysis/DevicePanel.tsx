/**
 * 実機の入力の状態（#14）。解析ビューで「この端末のマイクとセンサー」を選んだときに出す。
 *
 * - ブラウザによる音の自動加工（自動の音量調整・雑音除去・エコー除去）が、実際にオフになっているか（リスク R1、#28）
 * - 音のサンプリング周波数と、動きのセンサーの周波数（リスク R5、#32）
 * - 音・動きのセンサーが止まっていないか。AudioContext を自動で再開した回数
 * - 画面を消しても計測を続けられるか（アプリ版だけ。ADR-004）
 * - 位置の速さが届いているか（#82）。緯度経度は出さない（持っていない）
 *
 * 値は DeviceSource が持っているものを、そのまま読む（0.5秒ごとの判定で、画面が描き直されるたびに新しくなる）。
 */
import type { DeviceSource } from '../../sensors/DeviceSource.ts'
import type { SensorHealth } from '../../sensors/health.ts'
import type { LocationInfo } from '../../sensors/LocationSource.ts'
import type { SettingValue } from '../../sensors/MicSource.ts'
import type { ProximitySource } from '../../sensors/ProximitySource.ts'

/** 位置の速さの状態を、画面の文にする */
function locationText(info: LocationInfo): string {
  if (info.status === 'pending') return 'マイクの許可のあとに、位置の許可を求めます'
  if (info.status === 'denied') return '⚠️ 許可がない（動きだけで乗り物を判定）'
  if (info.status === 'coarse') return '⚠️ おおよその位置だけ許可（速さが取れない。設定で「正確な位置情報」をオンに）'
  if (info.status !== 'on') return `⚠️ ${info.status}`
  if (info.count === 0) return '✅ 許可あり・まだ届いていない（屋内では時間がかかる）'
  const speed = info.lastSpeedMps === null ? '速さなし' : `時速 ${(info.lastSpeedMps * 3.6).toFixed(1)} km`
  const accuracy = info.lastAccuracyM === null ? '' : `・精度 ${Math.round(info.lastAccuracyM)} m`
  return `✅ ${speed}${accuracy}（${info.count} 回、うち速さなし ${info.withoutSpeed} 回）`
}

/** 画面を消しても計測を続けられるかを、画面の文にする */
function keepAliveText(state: string): string {
  if (state === 'on') return '✅ できる（通知欄に「見守り中」）'
  if (state === 'pending') return '確かめ中'
  if (state === 'unsupported') return '❔ ブラウザではできない（アプリ版で使う）'
  return `⚠️ ${state}`
}

/** 自動の加工の設定を、画面の文にする。false だけが「オフ」 */
function settingText(value: SettingValue): string {
  if (value === false) return '✅ オフ'
  if (value === undefined) return '❔ 不明（ブラウザが答えない）'
  return `⚠️ オンのまま（${String(value)}）`
}

/** 接近センサー（#37）の行。届かないことがある前提で、「分からない」も出す */
function proximityText(proximity: ProximitySource | null): string {
  if (proximity === null) return 'この画面では使わない（記録モードで使う）'
  if (proximity.status === 'off') return '使わない（BLE の画面で、自分のセンサーを登録すると使う）'
  if (proximity.status === 'starting') return '始めています'
  if (proximity.status !== 'on') return `⚠️ ${proximity.status}`
  const { reading, ageSec } = proximity.now()
  if (ageSec === null) return '❔ まだ届いていない'
  const age = `（${ageSec.toFixed(0)}秒前）`
  if (reading === 'unknown') return `❔ 届いていない${age}`
  return reading === 'present' ? `🔴 人を検知中${age}` : `✅ 人はいない${age}`
}

export function DevicePanel({ device, health }: { device: DeviceSource; health: SensorHealth | null }) {
  const mic = device.mic.info
  const motion = device.motion.info
  return (
    <section className="detail">
      <h3>この端末の入力</h3>
      <table className="d2">
        <tbody>
          <tr>
            <th>自動の音量調整</th>
            <td>{mic ? settingText(mic.autoGainControl) : '—'}</td>
          </tr>
          <tr>
            <th>雑音除去</th>
            <td>{mic ? settingText(mic.noiseSuppression) : '—'}</td>
          </tr>
          <tr>
            <th>エコー除去</th>
            <td>{mic ? settingText(mic.echoCancellation) : '—'}</td>
          </tr>
          <tr>
            <th>音の周波数</th>
            <td>{mic ? `${mic.sampleRate} Hz` : '—'}</td>
          </tr>
          <tr>
            <th>動きのセンサー</th>
            <td>
              {motion.measuredHz === null ? 'まだ届いていない' : `${motion.measuredHz.toFixed(1)} Hz（${motion.count} 回）`}
              {motion.intervalMs !== null && `・ブラウザの申告 ${motion.intervalMs.toFixed(1)} ms 間隔`}
            </td>
          </tr>
          <tr>
            <th>止まっていないか</th>
            <td>
              {health === null
                ? '確かめ中'
                : `音 ${health.audioStalled ? '⚠️ 止まっている' : '✅ 届いている'}・動き ${health.motionStalled ? '⚠️ 止まっている' : '✅ 届いている'}`}
            </td>
          </tr>
          <tr>
            <th>画面を消しても計測</th>
            <td>{keepAliveText(device.keepAlive)}</td>
          </tr>
          <tr>
            <th>位置の速さ</th>
            <td>{locationText(device.location.info)}</td>
          </tr>
          <tr>
            <th>接近センサー</th>
            <td>{proximityText(device.proximity)}</td>
          </tr>
          <tr>
            <th>音の自動の再開</th>
            <td>{mic ? `${mic.resumeCount} 回` : '—'}</td>
          </tr>
        </tbody>
      </table>
      <p className="note">
        マイクの音は、この端末の中だけで数値にします。録音も送信もしません。
        位置は速さだけを使い、緯度経度は受け取ったその場で捨てます（保存も送信もしません）。
        最初の約60秒は、普段の状態を覚える時間です。歩きながら試すと、スコアが動きます。
      </p>
    </section>
  )
}
