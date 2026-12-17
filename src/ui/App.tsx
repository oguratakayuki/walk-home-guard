/**
 * アプリの最上位の画面。
 *
 * いまは雛形なので、アプリ名と「準備中」の表示だけを出す。
 * 今後、見守り画面・解析ビュー・設定をここで切り替える。
 */
export default function App() {
  return (
    <main className="app">
      <h1>walk-home-guard</h1>
      <p className="lead">帰り道の見守り（準備中）</p>
      <p className="note">
        マイクと加速度センサーの値は、この端末の中だけで処理します。外部には送信しません。
      </p>
    </main>
  )
}
