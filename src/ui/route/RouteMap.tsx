/**
 * アプリに入れた福岡の地図に、登録した移動の線と、家・勤め先を描く（#177、ADR-011 の 6）。
 *
 * - 地図は Leaflet（地図の枠と操作）＋ protomaps-leaflet（地図のファイルを、端末の中で絵にする）
 * - 外の地図の絵（タイル）を読む設定は置かない。読むのは mapSource.ts の地図のファイルだけ
 * - 家・勤め先は、絵のファイルを使わない丸の印（circleMarker）で描く。Leaflet の既定の印は、画像のファイルを探すため
 * - 地図を長押しすると、その場所を onLongPress で知らせる（家・勤め先を置く）
 * - 地下・電波の弱い区間（#186）は、点を使わず、前後を点線でつなぐ
 * - 乗り換えの区間（#198）は、点を使わず、駅の所に白抜きの印を 1つ描く
 * - 危ないと思った場所の投稿（#200）は、区画の中心に橙の丸で描く。見本は「見本：」を付ける
 *
 * Leaflet は React の外で地図を作り変える（DOM を直接さわる）ので、useEffect の中で作り、消えるときに片付ける。
 * Rails でいえば、Stimulus の connect と disconnect にあたる。
 */
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { leafletLayer } from 'protomaps-leaflet'
import { useEffect, useRef, useState } from 'react'
import type { LatLon } from '../../core/geo.ts'
import type { Place } from '../../core/commuteRoute.ts'
import { cellCenter, HAZARD_KIND_LABELS, type SharedReport } from '../../core/hazardReport.ts'
import type { PathDrawing } from '../../core/underground.ts'
import { MAP_ATTRIBUTION, MAP_CENTER, MAP_ZOOM, openMap } from './mapSource.ts'

interface Props {
  /** 描く線：実線の切れ端と点線（なければ線を描かない）。描き直しを減らすため、呼ぶ側で useMemo する */
  drawing?: PathDrawing
  places: readonly Place[]
  /** 長押しで置く途中の場所（「ここを家にする」を出すため） */
  pending?: LatLon | null
  onLongPress?: (at: LatLon) => void
  /** 周りの投稿（#200）。なければ描かない */
  reports?: readonly SharedReport[]
}

const toLatLng = (p: LatLon): L.LatLngTuple => [p.latitude, p.longitude]

export function RouteMap({ drawing, places, pending, onLongPress, reports }: Props) {
  // div の場所を覚える箱。Leaflet に「ここに地図を作る」と渡す
  const elementRef = useRef<HTMLDivElement | null>(null)
  const mapRef = useRef<L.Map | null>(null)
  // 線と印をまとめる層。描き直すときは、この層だけを空にする
  const overlayRef = useRef<L.LayerGroup | null>(null)
  const longPressRef = useRef(onLongPress)
  // 最後に位置を合わせた線（なければ場所）。同じなら、描き直しても位置を合わせない
  const fittedRef = useRef<unknown>(null)
  const [missing, setMissing] = useState(false)

  // 最新の onLongPress を覚えておく（地図を作り直さずに、押したときの処理だけ替える）
  useEffect(() => {
    longPressRef.current = onLongPress
  }, [onLongPress])

  // 地図を作る（最初の 1回）。[] は「最初の1回だけ」
  useEffect(() => {
    const element = elementRef.current
    if (!element) return
    const map = L.map(element, { center: MAP_CENTER, zoom: MAP_ZOOM, maxZoom: 18, minZoom: 10 })
    map.attributionControl.setPrefix(false)
    overlayRef.current = L.layerGroup().addTo(map)
    mapRef.current = map
    // Android の Chrome では、長押しで contextmenu が起きる
    map.on('contextmenu', (e: L.LeafletMouseEvent) => longPressRef.current?.({ latitude: e.latlng.lat, longitude: e.latlng.lng }))
    let cancelled = false
    openMap().then((source) => {
      if (cancelled) return
      if (source === null) return setMissing(true)
      // 地図のデータは 15段階目まで。それより拡大するときは、15 を引き伸ばす（maxDataZoom）
      leafletLayer({ url: source, flavor: 'light', lang: 'ja', maxDataZoom: 15, attribution: MAP_ATTRIBUTION }).addTo(map)
    })
    return () => {
      cancelled = true
      map.remove()
      mapRef.current = null
    }
  }, [])

  // 線と印を描き直す（path・places・pending が変わったとき）
  useEffect(() => {
    const map = mapRef.current
    const overlay = overlayRef.current
    if (!map || !overlay) return
    overlay.clearLayers()
    for (const place of places) {
      L.circle(toLatLng(place), { radius: place.radiusM, color: '#1f3a5f', weight: 1, fillOpacity: 0.1 }).addTo(overlay)
      L.circleMarker(toLatLng(place), { radius: 6, color: '#1f3a5f', fillOpacity: 1 }).bindTooltip(place.name, { permanent: true }).addTo(overlay)
    }
    for (const report of reports ?? []) {
      const label = `${report.sample ? '見本：' : ''}${HAZARD_KIND_LABELS[report.kind]}（${report.date}）`
      L.circleMarker(toLatLng(cellCenter(report.cell)), { radius: 7, color: '#d9822b', fillOpacity: 0.7 }).bindTooltip(label).addTo(overlay)
    }
    if (pending) L.circleMarker(toLatLng(pending), { radius: 8, color: '#c0392b', fillOpacity: 0.6 }).addTo(overlay)
    const pieces = drawing?.solid.filter((piece) => piece.length >= 2) ?? []
    const gaps = drawing?.dashed ?? []
    const rails = drawing?.rail ?? []
    if (pieces.length > 0 || gaps.length > 0 || rails.length > 0) {
      // 実線は切れ端ごとに、点線は dashArray（線 8px・すき間 8px）で描く
      const lines = [
        ...pieces.map((piece) => L.polyline(piece.map(toLatLng), { color: '#c0392b', weight: 4 })),
        ...gaps.map(([a, b]) => L.polyline([toLatLng(a), toLatLng(b)], { color: '#c0392b', weight: 3, dashArray: '8 8' })),
        // 地下鉄と推測した所（#187）は、線路に沿った線を青で描く（点から描いた線と見分けるため）
        ...rails.map((rail) => L.polyline(rail.map(toLatLng), { color: '#1f6fb2', weight: 4 })),
      ]
      lines.forEach((line) => line.addTo(overlay))
      // 乗り換えた駅の印（線の上に重ねる）
      for (const mark of drawing?.marks ?? []) {
        L.circleMarker(toLatLng(mark), { radius: 7, color: '#1f6fb2', weight: 3, fillColor: '#ffffff', fillOpacity: 1 }).bindTooltip('🔁 乗り換え').addTo(overlay)
      }
      // 線か場所が変わったときだけ、位置を合わせる（分ける時刻の点を動かすたびに、拡大が戻らないように。#188）
      if (fittedRef.current !== drawing) map.fitBounds(L.featureGroup(lines).getBounds(), { padding: [24, 24] })
    } else if (places[0] && fittedRef.current !== places) {
      map.setView(toLatLng(places[0]), 15)
    }
    fittedRef.current = drawing ?? places
  }, [drawing, places, pending, reports])

  return (
    <div className="route-map-wrap">
      <div ref={elementRef} className="route-map" />
      {missing && <p className="note">地図のファイルがありません（開発者：npm run fetch:map）。線と場所だけを出しています。</p>}
    </div>
  )
}
