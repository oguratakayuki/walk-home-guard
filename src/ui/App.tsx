/**
 * アプリの最上位の画面。上のタブで「見守り」と「解析ビュー」を切り替える。
 *
 * 見守り画面は #15 で作るので、いまは「準備中」の表示だけ。
 * 画面が2つだけなので、ルーティングのライブラリは使わず、どちらを出すかを状態で持つ。
 */
import { useState } from 'react'
import { AnalysisView } from './analysis/AnalysisView.tsx'

type Screen = 'guard' | 'analysis'

export default function App() {
  // useState は、画面が覚えておく値と、それを変える関数の組を返す。値を変えると画面が描き直される
  const [screen, setScreen] = useState<Screen>('guard')

  return (
    <main className={screen === 'analysis' ? 'app wide' : 'app'}>
      <h1>walk-home-guard</h1>
      <nav className="tabs">
        <button type="button" aria-pressed={screen === 'guard'} onClick={() => setScreen('guard')}>
          見守り
        </button>
        <button type="button" aria-pressed={screen === 'analysis'} onClick={() => setScreen('analysis')}>
          解析ビュー
        </button>
      </nav>
      {screen === 'guard' ? (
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
      ) : (
        <AnalysisView />
      )}
    </main>
  )
}
