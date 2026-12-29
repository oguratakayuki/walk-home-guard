/**
 * 地図の部品（RouteMap.tsx）を、地図を出すときに初めて読み込む（#177）。
 *
 * Leaflet と protomaps-leaflet で、画面の JavaScript が約 280KB 増える。見守りの画面を開くたびに読ませないよう、
 * lazy（React の遅れて読み込む仕組み。Rails でいえば、ページごとに JavaScript を分けて読む形）で分ける。
 * 読み込む間は「地図を読み込んでいます」を出す（Suspense）。
 */
import { type ComponentProps, lazy, Suspense } from 'react'
import type { RouteMap as RouteMapType } from './RouteMap.tsx'

// import() は、ファイルを別に分けて、呼ばれたときに読む。lazy は default を受け取る形なので、名前を付け替える
const RouteMap = lazy(() => import('./RouteMap.tsx').then((m) => ({ default: m.RouteMap })))

export function LazyRouteMap(props: ComponentProps<typeof RouteMapType>) {
  return (
    <Suspense fallback={<p className="note">地図を読み込んでいます</p>}>
      <RouteMap {...props} />
    </Suspense>
  )
}
