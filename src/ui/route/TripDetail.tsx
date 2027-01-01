/**
 * 登録した移動 1回を、タイムラインの形で見せ、本人が直して確かめる画面（#177、ADR-011 の 2・3）。
 *
 * 上に地図（線と家・勤め先）、下に縦の帯：
 * ```
 * ● 家 8:10
 * │ 🚶 徒歩 ▼   8:10〜8:35・25分・1.7km（推測 ／ 直した）
 * ● 勤め先 8:35
 * ```
 * - 移動手段を押すと、選び直せる（直した区間は「直した」と出し、推測し直しても変えない）
 * - 「確かめた」を押すと、生の点を消して、間引いた線と区間だけを残す（confirmTrip）
 * - 区間に分け、手段を推測する（#176、inferSegments）。区間ごとに移動手段を選べる（#196）。
 *   本人が直した移動と、路線のデータを読めないときは、地下の区間の前後で分けるだけ（splitAtSpans）。好きな時刻で分けるのは #188
 * - 「書き出す（開発用）」で、生の点・気圧・衛星を JSON にして共有シートで出す（#185）
 * - 地下・電波の弱い区間（#186）は、地図で点線にし、タイムラインに「地下（推測）」などと出す
 * - 地下鉄に乗ったと推測した区間（#187）は、線路に沿った青い線にし、路線と乗った駅・降りた駅を出す。
 *   推測は、路線のデータを読んだあとに求める。「確かめた」で、推測も一緒に残す
 */
import { useEffect, useMemo, useState } from 'react'
import type { Place, RegisteredTrip, TransportMode } from '../../core/commuteRoute.ts'
import { inferSegments, placeNear, splitAtSpans, tripDrawing, tripPath, tripWeakSpans, withSubwayGuesses } from '../../core/commuteRoute.ts'
import type { WeakSpan } from '../../core/underground.ts'
import { DIRECTION_TEXT, clockText, distanceText, durationText, MODE_TEXT, timeText } from './routeText.ts'
import { LazyRouteMap as RouteMap } from './LazyRouteMap.tsx'
import { exportRecordingFiles } from '../../sensors/recordingExport.ts'
import { tripExportFile } from './tripExport.ts'
import { loadRail, type Rail, RAIL_ATTRIBUTION } from './railData.ts'

interface Props {
  trip: RegisteredTrip
  places: readonly Place[]
  busy: boolean
  /** 移動手段を直す。区間に分けた移動を渡す（分けた形も一緒に残すため、#196） */
  onMode: (shown: RegisteredTrip, index: number, mode: TransportMode) => void
  /** 確かめる。地下鉄の推測を足した移動を渡す（推測も一緒に残すため） */
  onConfirm: (shown: RegisteredTrip) => void
  onDelete: () => void
  onClose: () => void
}

// Object.keys の結果は string[] になるので、as で移動手段の型に戻す
const MODES = Object.keys(MODE_TEXT) as TransportMode[]

export function TripDetail({ trip: saved, places, busy, onMode, onConfirm, onDelete, onClose }: Props) {
  // 路線のデータ（#187）。読めるまでは null で、その間は地下の区間を点線で描く
  const [rail, setRail] = useState<Rail | null>(null)
  const [railError, setRailError] = useState('')
  useEffect(() => {
    // 画面を閉じたあとに読み終えても、setState しない（React の決まった書き方）
    let alive = true
    loadRail()
      .then((loaded) => alive && setRail(loaded))
      .catch((e: unknown) => alive && setRailError(e instanceof Error ? e.message : String(e)))
    return () => {
      alive = false
    }
  }, [])
  // 見せる移動：保存した移動に、地下鉄の推測を足し、区間に分けて手段を推測したもの（#187・#176）。
  // 保存はしない。手段を直したときと「確かめた」で、この形を残す
  const trip = useMemo(() => (rail ? inferSegments(withSubwayGuesses(saved, rail.net), rail.index) : splitAtSpans(saved)), [saved, rail])
  // 路線のデータを読み終えるまで（読めなかったときを除く）は、手段を直させない。
  // 先に直すと、地下鉄の推測の前の分け方が残ってしまうため
  const railSettled = rail !== null || railError !== ''
  const path = tripPath(trip)
  // trip が変わったときだけ求め直す（毎回作ると、地図が描き直しと位置合わせをくり返す）
  const drawing = useMemo(() => tripDrawing(trip), [trip])
  // #186 より前に登録した移動は、区間を持っていないので、点から求める
  const spans = useMemo(() => trip.weakSpans ?? (trip.state === 'confirmed' ? [] : tripWeakSpans(trip)), [trip])
  const from = placeNear(places, path[0])
  const to = placeNear(places, path.at(-1))
  const first = trip.segments[0]
  const last = trip.segments.at(-1)
  const [exportMessage, setExportMessage] = useState('')

  const exportTrip = () => {
    setExportMessage('…')
    exportRecordingFiles([tripExportFile(trip, places, Date.now())], 'ルートの登録')
      .then(() => setExportMessage('書き出しました（共有シートで送り先を選んだ場合）'))
      .catch((e: unknown) => setExportMessage(`書き出せませんでした：${e instanceof Error ? e.message : String(e)}`))
  }
  const rawCount = trip.rawFixes?.length ?? trip.fixes.length

  return (
    <div className="trip-detail">
      <h3>
        {clockText(trip.startedAtMs)} の{DIRECTION_TEXT[trip.direction]}
      </h3>
      <RouteMap drawing={drawing} places={places} />
      <ol className="timeline">
        <li className="timeline-place">
          ● {from?.name ?? '出発'} {first && timeText(first.startMs)}
        </li>
        {trip.segments.map((segment, i) => {
          // この区間が、地下・電波の弱い区間そのものなら、その中身も出す
          // 地下鉄の区間は、地下の区間と同じ時刻に始まる（終わりは、気圧が戻った時刻で切る、#176）
          const span = spans.find((s) => s.startMs === segment.startMs && (s.endMs === segment.endMs || segment.mode === 'subway'))
          return (
            <li key={segment.startMs} className="timeline-segment">
              {span ? '┆ ' : '│ '}
              <select
                value={segment.mode}
                disabled={busy || !railSettled}
                onChange={(e) => onMode(trip, i, e.target.value as TransportMode)}
                aria-label={`移動手段（${timeText(segment.startMs)}〜${timeText(segment.endMs)}）`}
              >
                {MODES.map((mode) => (
                  <option key={mode} value={mode}>
                    {MODE_TEXT[mode]}
                  </option>
                ))}
              </select>
              <span className="note">
                {' '}
                {timeText(segment.startMs)}〜{timeText(segment.endMs)}・{durationText(segment.endMs - segment.startMs)}・
                {distanceText(segment.distanceM)}（{segment.modeBy === 'user' ? '直した' : '推測'}）
              </span>
              {span && <div className="note">{spanText(span)}</div>}
            </li>
          )
        })}
        {/* 区間に分けていない移動（確かめたあとの、#196 より前の移動）は、地下の区間を別の行で出す */}
        {spans
          .filter((span) => !trip.segments.some((s) => s.startMs === span.startMs && (s.endMs === span.endMs || s.mode === 'subway')))
          .map((span) => (
            <li key={`span-${span.startMs}`} className="timeline-segment note">
              ┆ {spanText(span)} {timeText(span.startMs)}〜{timeText(span.endMs)}・{durationText(span.endMs - span.startMs)}
            </li>
          ))}
        <li className="timeline-place">
          ● {to?.name ?? '到着'} {last && timeText(last.endMs)}
        </li>
      </ol>

      {trip.state === 'unconfirmed' ? (
        <>
          <p className="note">
            道と移動手段が合っていれば「確かめた」を押してください。時刻の付いた点を消し、間引いた線だけを残します。調べたいときは、先に「書き出す」を押してください（確かめたあとは、生の点を書き出せません）。
          </p>
          <button type="button" className="guard-start" disabled={busy} onClick={() => onConfirm(trip)}>
            確かめた
          </button>
        </>
      ) : (
        <p className="note">普段の道が 2本あるときは、もう 1本も登録してください。登録していない道は「いつもと違う」とされます。</p>
      )}
      <div className="controls">
        <button type="button" disabled={busy} onClick={exportTrip}>
          書き出す（開発用）
        </button>
        <button type="button" disabled={busy} onClick={onDelete}>
          この移動を消す
        </button>
        <button type="button" onClick={onClose}>
          一覧に戻る
        </button>
      </div>
      <p className="note">
        {RAIL_ATTRIBUTION}
        {railError && `（${railError}。地下の区間は点線で描きます）`}
      </p>
      <p className="note">
        生の点 {rawCount}個・気圧 {trip.pressure?.length ?? 0}回・衛星 {trip.gnss?.length ?? 0}回{exportMessage && `／${exportMessage}`}
      </p>
    </div>
  )
}

/** 地下・電波の弱い区間の中身（地図での描き方も添える） */
function spanText(span: WeakSpan): string {
  if (span.subway) return `🚇 地下鉄かも（${span.subway.line}）${span.subway.from} → ${span.subway.to}・線路 ${distanceText(span.subway.lengthM)}（地図では線路に沿った青い線）`
  return `${span.underground ? '地下（推測）' : '電波が弱い'}（地図では点線）`
}
