/**
 * 登録した移動 1回を、JSON のファイルにする（#185、開発用）。地下で位置が飛ぶ様子を、手元で確かめるため（#186）。
 *
 * - 中身：移動（生の点・間引かない点・気圧・衛星・区間・線）と、家・勤め先
 * - 本人が「書き出す」を押したときだけ、共有シートで外に出す（ADR-003 の追記）。自動では送らない
 * - 家と勤め先の場所が入る。受け取ったファイルは temp-data/ に置き、コミットしない
 *
 * 読み込み（#203、開発用）：書き出した JSON を、確かめる前の移動として端末に戻す。同じ記録で、画面を何度も確かめるため。
 * - 読み込むのは、PM 自身が書き出したファイルだけ。端末の外には何も出さない
 * - 新しい id で保存する（端末の移動を上書きしない）。家・勤め先は読み込まない
 * - 区間は 1つに戻す（finishTrip）。開いたときに、手段の推測（#176）と駅の印（#198）が動き直す
 *
 * ブラウザの API に触れない純粋な関数（tests/unit/tripExport.test.ts）。
 */
import { finishTrip, type Place, type RegisteredTrip } from '../../core/commuteRoute.ts'
import type { NamedRecordingFile } from '../../sensors/recordingFiles.ts'

/** 書き出す JSON の形の版。形を変えたら上げる（読む側が見分けるため） */
export const TRIP_EXPORT_VERSION = 1

export function tripExportFile(trip: RegisteredTrip, places: readonly Place[], exportedAtMs: number): NamedRecordingFile {
  const at = new Date(trip.startedAtMs)
  const pad = (n: number) => String(n).padStart(2, '0')
  const name = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}_${pad(at.getHours())}${pad(at.getMinutes())}_route-${trip.direction}.json`
  const content = JSON.stringify({ version: TRIP_EXPORT_VERSION, exportedAt: new Date(exportedAtMs).toISOString(), trip, places })
  return { name, content }
}

/**
 * 書き出した JSON の中身を、保存できる移動にする。形が違えば、理由を付けて投げる。
 *
 * @param existingIds 端末にある移動の id（重ならない id を付けるため）
 */
export function importTripFile(text: string, existingIds: readonly string[]): RegisteredTrip {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('JSON として読めません')
  }
  // 型の絞り込み：unknown を、中を読める形かどうか確かめてから使う
  if (typeof parsed !== 'object' || parsed === null) throw new Error('書き出した移動のファイルではありません')
  const { version, trip } = parsed as { version?: unknown; trip?: unknown }
  if (version !== TRIP_EXPORT_VERSION) throw new Error(`形の版が違います（${String(version)}。読めるのは ${TRIP_EXPORT_VERSION}）`)
  if (typeof trip !== 'object' || trip === null) throw new Error('移動が入っていません')
  const t = trip as Partial<RegisteredTrip>
  if (typeof t.id !== 'string' || typeof t.startedAtMs !== 'number' || (t.direction !== 'outbound' && t.direction !== 'return')) {
    throw new Error('移動の形が違います（id・始めた時刻・行き帰り）')
  }
  if (t.state === 'confirmed') throw new Error('「確かめた」あとの移動は、時刻の付いた点がないので読み込めません')
  const fixes = Array.isArray(t.fixes) ? t.fixes.filter((f) => typeof f?.tMs === 'number' && typeof f.latitude === 'number' && typeof f.longitude === 'number') : []
  if (fixes.length < 2) throw new Error('位置の点が 2つ未満です')
  // 区間を 1つに戻し、地下の区間も求め直す（地下鉄の推測・手段の推測は、開いたときに動く）
  const { weakSpans: _old, segmentsBy: _by, ...rest } = t as RegisteredTrip
  const finished = finishTrip({ ...rest, fixes, state: 'recording', segments: [] })
  if (finished === null) throw new Error('ほとんど動いていない移動です')
  return { ...finished, id: freshId(`${t.id}-import`, existingIds) }
}

/** base が使われていれば、-2・-3 … を付ける */
function freshId(base: string, existingIds: readonly string[]): string {
  if (!existingIds.includes(base)) return base
  let n = 2
  while (existingIds.includes(`${base}-${n}`)) n++
  return `${base}-${n}`
}
