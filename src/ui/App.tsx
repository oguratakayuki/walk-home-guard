/**
 * アプリの最上位の画面。上のタブで「見守り」「解析ビュー」「記録モード」を切り替える。
 *
 * 見守り画面は #15 で作るので、いまは「準備中」の表示だけ。記録モード（#21）は開発者向け。
 * 画面が3つだけなので、ルーティングのライブラリは使わず、どれを出すかを状態で持つ。
 */
import { useState } from 'react'
import type { Recording } from '../sensors/SensorSource.ts'
import { AnalysisView } from './analysis/AnalysisView.tsx'
import { RecordView } from './record/RecordView.tsx'

type Screen = 'guard' | 'analysis' | 'record'

const TABS: { screen: Screen; title: string }[] = [
  { screen: 'guard', title: '見守り' },
  { screen: 'analysis', title: '解析ビュー' },
  { screen: 'record', title: '記録モード' },
]

export default function App() {
  // useState は、画面が覚えておく値と、それを変える関数の組を返す。値を変えると画面が描き直される
  const [screen, setScreen] = useState<Screen>('guard')
  // 記録中は、タブを切り替えられないようにする（画面を離れると記録が止まるため）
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
      {screen === 'guard' && (
        <>
          {/* <>…</> は、余計な要素を増やさずに複数の要素をまとめる書き方（Fragment） */}
          <p className="lead">帰り道の見守り（準備中）</p>
          <p className="note">
            マイクと加速度センサーの値は、この端末の中だけで処理します。外部には送信しません。
          </p>
          {/* Spike #25 の試験の画面へ。アプリ版（Capacitor）では URL を打てないので、ここから開く。試験が終わったら消す */}
          <p className="note">
            <a href="/spike-25.html">試験：画面オフでの計測（#25）</a>
          </p>
        </>
      )}
      {/* key が変わると、React は部品を作り直す（中の状態も最初から） */}
      {screen === 'analysis' && <AnalysisView key={opened?.n ?? 0} opened={opened ?? undefined} />}
      {screen === 'record' && <RecordView onRecordingChange={setRecording} onOpen={openInAnalysis} />}
    </main>
  )
}
