/**
 * 2つの位置の間の距離（#118）。緯度経度そのものは、ここでも持たない（受け取って距離を返すだけ）。
 *
 * 地下では、位置の速さが 0 で届く（実機の記録 2026-12-25）。速さの代わりに、前の位置からどれだけ動いたかで、
 * 地下鉄で動いているかを見分けられるかを確かめる（Spike #118、ADR-003 の追記）。
 */

/** 緯度・経度（度） */
export interface LatLon {
  latitude: number
  longitude: number
}

/** 地球の半径（m）。平均の値。数 km の距離なら、地球を球とみなした誤差は 0.5% 以下 */
const EARTH_RADIUS_M = 6_371_000

/**
 * 2点の間の距離（m）。ハーバーサインの公式（球の上の、2点を結ぶいちばん短い道のりの長さ）。
 * 緯度経度の差をそのまま m に直す（1度 ≒ 111km）と、経度の 1度の長さが緯度で変わる分だけずれるので、この式を使う
 */
export function distanceM(a: LatLon, b: LatLon): number {
  const rad = (deg: number) => (deg * Math.PI) / 180
  const dLat = rad(b.latitude - a.latitude)
  const dLon = rad(b.longitude - a.longitude)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLon / 2) ** 2
  // h は計算の誤差で 1 をわずかに超えることがあるので、1 に切り詰める（asin は 1 を超えると NaN）
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(Math.min(1, h)))
}
