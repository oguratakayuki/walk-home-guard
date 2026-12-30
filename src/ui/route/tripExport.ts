/**
 * 登録した移動 1回を、JSON のファイルにする（#185、開発用）。地下で位置が飛ぶ様子を、手元で確かめるため（#186）。
 *
 * - 中身：移動（生の点・間引かない点・気圧・衛星・区間・線）と、家・勤め先
 * - 本人が「書き出す」を押したときだけ、共有シートで外に出す（ADR-003 の追記）。自動では送らない
 * - 家と勤め先の場所が入る。受け取ったファイルは temp-data/ に置き、コミットしない
 *
 * ブラウザの API に触れない純粋な関数（tests/unit/tripExport.test.ts）。
 */
import type { Place, RegisteredTrip } from '../../core/commuteRoute.ts'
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
