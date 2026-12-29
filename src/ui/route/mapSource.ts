/**
 * アプリに入れた福岡の地図のファイル（public/map/fukuoka.pmtiles）を開く（#177、ADR-011 の 6）。
 *
 * - 読むのは、アプリの中のファイルだけ。地図のために外へは通信しない（MAP_URL は、同じアプリの中の場所）
 * - ファイルの一部だけを読む（Range[^range]）のが速い。アプリの中の読み方が Range に正しく応えないときは、
 *   ファイルを 1回まるごと読み（約 25MB）、メモリの中から読む
 *   - Capacitor のアプリの中の読み方（WebViewLocalServer）は、Range に 206 と答えるが、中身はいつも先頭から返す
 *     （Capacitor 9 の Java のコードで確かめた）。206 だけで信じると、途中を読んだときに違う所が返る。
 *     そのため、先頭ではない範囲（2〜7バイト目）を求め、正しい中身（"MTiles"）が返るかで決める
 * - ファイルがない（npm run fetch:map をしていない）ときは null。画面は「地図のファイルがありません」と出す
 *
 * [^range]: Range：ファイルの何バイト目から何バイト目までを、と指定して読む HTTP の仕組み。
 */
import { FileSource, PMTiles } from 'pmtiles'

/** 地図のファイルの場所。必ず同じアプリの中（/ で始まる）にする。外の URL にしない（tests/unit/routeMap.test.ts） */
export const MAP_URL = '/map/fukuoka.pmtiles'

/** 地図の真ん中の初期値（福岡市の中心のあたり）と、初めの拡大 */
export const MAP_CENTER: [number, number] = [33.59, 130.4]
export const MAP_ZOOM = 13

/** 地図に出す出典（ODbL・Protomaps）。リンクにはしない（押して外のページを開かないように） */
export const MAP_ATTRIBUTION = '© OpenStreetMap contributors・Protomaps'

let opening: Promise<PMTiles | string | null> | null = null

/**
 * 地図を開く。Range に応えれば URL のまま（protomaps-leaflet が部分ずつ読む）、応えなければ読み込んだ PMTiles を返す。
 * 何度呼んでも、確かめるのは 1回だけ（Ruby の @map ||= ...）
 */
export function openMap(): Promise<PMTiles | string | null> {
  opening ??= (async () => {
    // ファイルの先頭は "PMTiles"。2〜7バイト目（0 から数えて 1〜6）は "MTiles" になるはず
    const probe = await fetch(MAP_URL, { headers: { Range: 'bytes=1-6' } })
    if (probe.status === 206 && (await probe.text()) === 'MTiles') return MAP_URL
    // Range に正しく応えない。まるごと読んで、その中身から読む
    const whole = await fetch(MAP_URL)
    if (!whole.ok) return null
    const blob = await whole.blob()
    // vite の開発用のサーバは、ないファイルにも index.html を返すことがある。地図のファイルかを、先頭の印（PMTiles）で見る
    const magic = new TextDecoder().decode(await blob.slice(0, 7).arrayBuffer())
    if (magic !== 'PMTiles') return null
    return new PMTiles(new FileSource(new File([blob], 'fukuoka.pmtiles')))
  })().catch(() => null)
  return opening
}
