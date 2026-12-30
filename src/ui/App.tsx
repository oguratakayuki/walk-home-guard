/**
 * アプリの最上位の画面。上のタブで「見守り」「ルート」「解析ビュー」「記録モード」「BLE」を切り替える。
 *
 * 見守り画面は #15。ルートは通勤ルートの登録（#175）。記録モード（#21）と BLE（#37、SwitchBot の電波の確かめ）は開発者向け。
 * 画面が5つだけなので、ルーティングのライブラリは使わず、どれを出すかを状態で持つ。
 *
 * 記録モードとルートの登録は、同時に動かせる（#185。実地のテストを 1回で済ませるため）。
 * この 2つの画面は、タブを移っても消さずに隠すだけにする（消すと、画面の後片付けで記録が止まるため）。
 * 2つのどちらかが動いている間は、この 2つのタブの間だけ移れる。見守り中は、見守りのタブから移れない。
 */
import { useState } from 'react'
import type { Recording } from '../sensors/SensorSource.ts'
import { AnalysisView } from './analysis/AnalysisView.tsx'
import { BleView } from './ble/BleView.tsx'
import { GuardView } from './guard/GuardView.tsx'
import { RecordView } from './record/RecordView.tsx'
import { RouteView } from './route/RouteView.tsx'

type Screen = 'guard' | 'route' | 'analysis' | 'record' | 'ble'

const TABS: { screen: Screen; title: string }[] = [
  { screen: 'guard', title: '見守り' },
  { screen: 'route', title: 'ルート' },
  { screen: 'analysis', title: '解析ビュー' },
  { screen: 'record', title: '記録モード' },
  { screen: 'ble', title: 'BLE' },
]

export default function App() {
  // useState は、画面が覚えておく値と、それを変える関数の組を返す。値を変えると画面が描き直される
  const [screen, setScreen] = useState<Screen>('guard')
  // 見守り中・記録中・ルートの登録中か。動いている間は、移れるタブを限る（canOpen）
  const [guarding, setGuarding] = useState(false)
  const [recording, setRecording] = useState(false)
  const [registering, setRegistering] = useState(false)
  // 記録モードから「解析ビューで開く」を押した記録。opened.n が変わると解析ビューを作り直し、その記録を選んだ状態で始める
  const [opened, setOpened] = useState<{ n: number; name: string; recording: Recording } | null>(null)

  /** そのタブに移れるか。記録モードとルートの登録は、互いの間だけ移れる */
  const canOpen = (tab: Screen): boolean => {
    if (guarding) return tab === 'guard'
    if (recording || registering) return tab === 'record' || tab === 'route'
    return true
  }

  const openInAnalysis = (name: string, rec: Recording) => {
    setOpened((prev) => ({ n: (prev?.n ?? 0) + 1, name, recording: rec }))
    setScreen('analysis')
  }

  return (
    <main className={screen === 'guard' ? 'app' : 'app wide'}>
      <h1>walk-home-guard</h1>
      <nav className="tabs">
        {TABS.map((tab) => (
          <button
            key={tab.screen}
            type="button"
            aria-pressed={screen === tab.screen}
            disabled={!canOpen(tab.screen)}
            onClick={() => setScreen(tab.screen)}
          >
            {tab.title}
          </button>
        ))}
      </nav>
      {screen === 'guard' && <GuardView onRunningChange={setGuarding} />}
      {/* hidden は、画面から隠すだけで、部品は消さない（中の記録は動き続ける） */}
      <div hidden={screen !== 'route'}>
        <RouteView onRecordingChange={setRegistering} />
      </div>
      {/* key が変わると、React は部品を作り直す（中の状態も最初から） */}
      {screen === 'analysis' && <AnalysisView key={opened?.n ?? 0} opened={opened ?? undefined} />}
      <div hidden={screen !== 'record'}>
        <RecordView onRecordingChange={setRecording} onOpen={openInAnalysis} />
      </div>
      {screen === 'ble' && <BleView />}
    </main>
  )
}
