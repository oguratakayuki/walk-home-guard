/**
 * アプリの最上位の画面。上のタブで「見守り」「ルート」「解析ビュー」「記録モード」「BLE」を切り替える。
 *
 * 見守り画面は #15。ルートは通勤ルートの登録（#175）。記録モード（#21）と BLE（#37、SwitchBot の電波の確かめ）は開発者向け。
 * 画面が5つだけなので、ルーティングのライブラリは使わず、どれを出すかを状態で持つ。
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
  // 記録中・見守り中・ルートの登録中は、タブを切り替えられないようにする（画面を離れると止まるため）
  const [recording, setRecording] = useState(false)
  // 記録モードから「解析ビューで開く」を押した記録。opened.n が変わると解析ビューを作り直し、その記録を選んだ状態で始める
  const [opened, setOpened] = useState<{ n: number; name: string; recording: Recording } | null>(null)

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
            disabled={recording && screen !== tab.screen}
            onClick={() => setScreen(tab.screen)}
          >
            {tab.title}
          </button>
        ))}
      </nav>
      {screen === 'guard' && <GuardView onRunningChange={setRecording} />}
      {screen === 'route' && <RouteView onRecordingChange={setRecording} />}
      {/* key が変わると、React は部品を作り直す（中の状態も最初から） */}
      {screen === 'analysis' && <AnalysisView key={opened?.n ?? 0} opened={opened ?? undefined} />}
      {screen === 'record' && <RecordView onRecordingChange={setRecording} onOpen={openInAnalysis} />}
      {screen === 'ble' && <BleView />}
    </main>
  )
}
