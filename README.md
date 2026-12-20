# walk-home-guard

深夜の帰り道で、路上犯罪の予兆（急な接近・叫び声・急な走り出しなど）を、スマホのマイクと加速度センサーで早めに検知する Android 向けの PWA（MVP）。

- 生の音声・位置・センサーデータは端末の外に出さない（サーバなし・オフラインで動く）。
- 信号処理（FFT・音響特徴量）と統計（共分散・マハラノビス距離）で「普段からどれだけ外れているか」を数値にし、誤検知を抑えながら段階的に警戒する。

> 開発中です。いまは雛形の段階で、画面にはアプリ名と「準備中」だけが表示されます。

## 動かし方

Node.js 24 が必要です。

```sh
npm install
npm run dev      # http://localhost:5173 で開く
npm test         # テスト（node:test）
npm run lint     # oxlint
npm run build    # 型チェックとビルド
```

### Android の実機で試す

マイクと加速度センサーは、HTTPS か `localhost` でしか使えません。USB でつなぐと、証明書なしで試せます。

1. Android の「開発者向けオプション」で「USB デバッグ」をオンにし、PC と USB でつなぐ。
2. PC の Chrome で `chrome://inspect/#devices` を開き、「Port forwarding」で `5173` → `localhost:5173` を追加する。
3. PC で `npm run dev` を実行し、Android の Chrome で `http://localhost:5173` を開く。

## ディレクトリ

| パス | 内容 |
|---|---|
| `src/core/` | 信号処理・統計・警戒レベルの判定。ブラウザにも React にも依存しない純粋な計算（[決まり](src/core/README.md)） |
| `src/sensors/` | 入力（SensorSource）。合成データ・再生、将来はマイク・加速度センサー・BLE |
| `src/ui/` | 画面（React） |
| `tests/` | テスト（`node --test`）。`unit/` は部品の仕様、`integration/` は機能の仕様、`architecture.test.ts` は設計の決まり |
| `docs/design/` | 設計の判断（ADR） |

## ドキュメント

機能・データの流れ・処理の流れ・ライブラリと選定理由・数理の方針は [docs/](docs/README.md) にまとめています。

## 進め方

タスク・優先度・リスクは [GitHub Project](https://github.com/users/oguratakayuki/projects/2) で管理しています。運用のルールは [docs/pm/](docs/pm/README.md) にあります。

## 設計の判断

- [ADR-001：MVP は Android 向けの PWA で作り、画面オフでの見守りは Capacitor で対応する](docs/design/adr-001-pwa-then-capacitor.md)
- [ADR-002：入力の形（SensorSource）と、録った・合成したデータの再生](docs/design/adr-002-sensor-source.md)
- [ADR-004：画面を消しても計測を続けるため、Capacitor の WebView に「見えている」と思わせ続ける](docs/design/adr-004-background-webview.md)
