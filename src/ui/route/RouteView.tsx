/**
 * 通勤ルートの登録の画面（#175、ADR-011）。
 *
 * 画面の上から：
 * 1. 登録中なら：「行きを登録中」の帯・着いたときの「終えますか」・「登録を終える」「やめる」
 * 2. 登録していなければ：「行きの登録を始める」「帰りの登録を始める」
 * 3. 家・勤め先：「今いる所を家にする」など
 * 4. 登録した移動の一覧（1つずつ消す）・すべて消す
 * 5. 記録を読み込む（開発用、#203）：書き出した JSON を、確かめる前の移動として足す
 *
 * 一覧の「開く」で、タイムラインと地図の画面（TripDetail.tsx、#177）を出す。場所は、地図の長押しでも置ける。
 * アプリが途中で止められた登録は「登録中」のまま一覧に残る。登録中のもの以外は、消せる。
 * 文は routeText.ts で決める。
 */
import { useEffect, useState } from 'react'
import type { LatLon } from '../../core/geo.ts'
import { useNearbyReports } from '../report/useNearbyReports.ts'
import { LazyRouteMap as RouteMap } from './LazyRouteMap.tsx'
import { MAP_CENTER } from './mapSource.ts'
import { TripDetail } from './TripDetail.tsx'
import { DIRECTION_TEXT, recordingText, tripSummary } from './routeText.ts'
import { PLACE_KINDS, useRouteRegistration } from './useRouteRegistration.ts'

export function RouteView({ onRecordingChange }: { onRecordingChange: (recording: boolean) => void }) {
  const r = useRouteRegistration()
  const recording = r.live !== null
  // 「すべて消す」は 2回押して消す（確認のダイアログを出さない）
  const [confirmAll, setConfirmAll] = useState(false)
  // 登録中の経過時間を出すため、1秒ごとに描き直す
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!recording) return
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [recording])

  // 登録中は、上のタブを切り替えられないようにする
  useEffect(() => onRecordingChange(recording), [recording, onRecordingChange])
  // 開いている移動の id（タイムラインを出す）。一覧が読み直されても、同じ id の新しい中身を出す
  const [openId, setOpenId] = useState<string | null>(null)
  const opened = r.trips.find((t) => t.id === openId) ?? null
  // 地図で場所を置くか・長押しで置いた途中の場所
  const [placing, setPlacing] = useState(false)
  const [pending, setPending] = useState<LatLon | null>(null)
  // 周りの投稿（#200）：地図を開いている間だけ、家（なければ地図の中心）の周りを取る
  const around = r.places[0] ?? { latitude: MAP_CENTER[0], longitude: MAP_CENTER[1] }
  const nearby = useNearbyReports(placing ? around : null)

  if (opened && !recording) {
    return (
      <section className="route">
        {r.error && <p className="guard-notice">⚠ {r.error}</p>}
        <TripDetail
          trip={opened}
          places={r.places}
          busy={r.busy}
          onMode={(shown, i, mode) => r.setMode(shown, i, mode)}
          onConfirm={(shown) => r.confirm(shown)}
          onDelete={() => {
            r.removeTrip(opened.id)
            setOpenId(null)
          }}
          onClose={() => setOpenId(null)}
        />
      </section>
    )
  }

  return (
    <section className="route">
      <p className="note">
        登録の間だけ、位置を端末の中に残します。外部には送信しません。確かめたあとは、間引いた線だけを残します。
      </p>
      {r.error && <p className="guard-notice">⚠ {r.error}</p>}
      {r.notice && <p className="note">{r.notice}</p>}

      {r.live ? (
        <>
          <div className="rec-banner" aria-live="polite">
            <strong>{recordingText(r.live.trip, now)}</strong>
            {r.live.lastAccuracyM !== null && <span>・位置の精度 {Math.round(r.live.lastAccuracyM)}m</span>}
          </div>
          {r.live.arrived && <p className="guard-notice">「{r.live.arrived.name}」に着いたようです。登録を終えますか？</p>}
          <div className="controls">
            <button type="button" className="guard-start" disabled={r.busy} onClick={r.finish}>
              登録を終える
            </button>
            <button type="button" disabled={r.busy} onClick={r.cancel}>
              やめる（残さない）
            </button>
          </div>
          <p className="note">画面を消しても、登録は続きます（通知欄に「ルートを登録中」）。3時間たつと止まります。</p>
        </>
      ) : (
        <div className="controls">
          {(['outbound', 'return'] as const).map((direction) => (
            <button key={direction} type="button" className="guard-start" disabled={r.busy} onClick={() => r.start(direction)}>
              {DIRECTION_TEXT[direction]}の登録を始める
            </button>
          ))}
        </div>
      )}

      <h3>場所</h3>
      <ul>
        {PLACE_KINDS.map(({ id, name }) => {
          const place = r.places.find((p) => p.id === id)
          return (
            <li key={id}>
              {name}：{place ? `登録済み（半径 ${place.radiusM}m）` : 'まだ'}{' '}
              <button type="button" disabled={r.busy || recording} onClick={() => r.setPlaceHere(id, name)}>
                今いる所を{name}にする
              </button>
              {place && (
                <button type="button" disabled={r.busy || recording} onClick={() => r.removePlace(id)}>
                  消す
                </button>
              )}
            </li>
          )
        })}
      </ul>

      {!recording && (
        // label で input を包むと、label を押したときにファイルを選ぶ画面が出る（input は隠す）
        <label className="file-button">
          記録を読み込む（開発用）
          <input
            type="file"
            accept="application/json,.json"
            hidden
            disabled={r.busy}
            onChange={(e) => {
              const file = e.target.files?.[0]
              // 同じファイルをもう一度選べるよう、選んだものを空にする
              e.target.value = ''
              if (file) void file.text().then(r.importTrip)
            }}
          />
        </label>
      )}
      {!recording && (
        <button type="button" onClick={() => (setPlacing(!placing), setPending(null))}>
          {placing ? '地図を閉じる' : '地図で場所を置く'}
        </button>
      )}
      {placing && !recording && (
        <>
          <p className="note">地図を長押しすると、その場所に印が付きます。</p>
          <RouteMap places={r.places} pending={pending} onLongPress={setPending} reports={nearby.reports} />
          <p className="note">
            橙の丸は、危ないと思った場所の投稿です。「見本」と出るものは、本当の投稿ではありません（見本の API の固定の応答）。
          </p>
          {nearby.error && <p className="guard-notice">⚠ 周りの投稿を取れませんでした：{nearby.error}</p>}
          {pending && (
            <div className="controls">
              {PLACE_KINDS.map(({ id, name }) => (
                <button
                  key={id}
                  type="button"
                  disabled={r.busy}
                  onClick={() => {
                    r.setPlaceAtPoint(id, name, pending)
                    setPending(null)
                  }}
                >
                  ここを{name}にする
                </button>
              ))}
            </div>
          )}
        </>
      )}

      <h3>登録した移動</h3>
      {r.trips.length === 0 ? (
        <p className="note">まだありません</p>
      ) : (
        <ul>
          {r.trips.map((trip) => (
            <li key={trip.id}>
              {tripSummary(trip)}{' '}
              {trip.state !== 'recording' && (
                <button type="button" disabled={r.busy} onClick={() => setOpenId(trip.id)}>
                  開く
                </button>
              )}
              <button type="button" disabled={r.busy || trip.id === r.live?.trip.id} onClick={() => r.removeTrip(trip.id)}>
                消す
              </button>
            </li>
          ))}
        </ul>
      )}
      {(r.trips.length > 0 || r.places.length > 0) && (
        <button
          type="button"
          disabled={r.busy || recording}
          onClick={() => {
            if (!confirmAll) return setConfirmAll(true)
            setConfirmAll(false)
            r.removeAll()
          }}
        >
          {confirmAll ? 'もう一度押すと、移動と場所をすべて消します' : 'すべて消す'}
        </button>
      )}
    </section>
  )
}
