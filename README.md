# walk-home-guard

深夜の帰り道で、路上犯罪の予兆（急な接近・叫び声・急な走り出しなど）を、スマホのマイクと加速度センサーで早めに検知する Android 向けの PWA（MVP）。

- 生の音声・位置・センサーデータは端末の外に出さない（サーバなし・オフラインで動く）。
- 信号処理（FFT・音響特徴量）と統計（共分散・マハラノビス距離）で「普段からどれだけ外れているか」を数値にし、誤検知を抑えながら段階的に警戒する。

> 開発中です。1ページの紹介（目的・取り組んだこと・学んだこと・今後）は [docs/pitch.md](docs/pitch.md) にあります。

## 今できること

画面の上のタブで切り替えます。

| タブ | 内容 |
|---|---|
| 解析ビュー | 合成のシナリオや実機の記録を再生し、異常スコア・警戒レベル（Lv.0〜2）・特徴量の推移をグラフで見る。時刻をタップすると、どの値が効いたかが分かる |
| 記録モード | 実機で、移動の区間（徒歩・バスなど）と出来事のラベルを付けて記録する（開発者向け） |
| 見守り | 「見守りを始める」で計測を始め、最初の約 1分で普段の様子を覚えたあと、Lv.0〜2 を大きく出す。大きな「誤検知なので解除」ボタンがある（#15） |

Android の APK は、GitHub Actions（Android APK）でビルドしています。

## 動かし方

Node.js 24 が必要です。

```sh
npm install
npm run dev      # http://localhost:5173 で開く
npm test         # テスト（node:test）
npm run lint     # oxlint
npm run build    # 型チェックとビルド
```

### コミット・push の前の確かめ（#70）

`npm install` で、git の hook（`.githooks/`）が有効になります。コミットと push の前に、個人情報と秘密の値[^secret]が入っていないかを確かめ、見つかったら止めます。

| いつ | 確かめるもの |
|---|---|
| コミットの前（pre-commit） | 追加した行・追加したファイルの名前・作者とコミッターのメール |
| コミットのメッセージ（commit-msg） | メッセージの中身 |
| push の前（pre-push） | 送るコミットすべて（中身・メッセージ・メール） |
| CI（`npm run check:secrets`） | 追跡しているすべてのファイル |

- 止めるもの：noreply 以外のメールアドレス、家の LAN の IP アドレス、API のキー・トークン・秘密鍵の形、`.env`・鍵のファイル、`recordings/`（実際の記録）
- コミットのメールは noreply にします：`git -c user.email=4105216+oguratakayuki@users.noreply.github.com commit ...`
- 住所・最寄り駅など、手元だけで止めたい語は `.git/info/secret-words` に1行1語で書きます（`.git` の中なので、リポジトリには入りません）
- 誤検知のときは `--no-verify` で飛ばさず、ルール（`scripts/checks/secretRules.ts`）を直します

[^secret]: パスワードや API のキーのように、知られると他人に使われてしまう値。公開リポジトリに一度 push すると、消しても履歴やコピーに残る。

### Android の実機で試す

マイクと加速度センサーは、HTTPS か `localhost` でしか使えません。USB でつなぐと、証明書なしで試せます。

1. Android の「開発者向けオプション」で「USB デバッグ」をオンにし、PC と USB でつなぐ。
2. PC の Chrome で `chrome://inspect/#devices` を開き、「Port forwarding」で `5173` → `localhost:5173` を追加する。
3. PC で `npm run dev` を実行し、Android の Chrome で `http://localhost:5173` を開く。

## ディレクトリ

| パス | 内容 |
|---|---|
| `src/core/` | 信号処理・統計・警戒レベルの判定。ブラウザにも React にも依存しない純粋な計算（[決まり](src/core/README.md)） |
| `src/sensors/` | 入力（SensorSource）。合成データ・再生・実機のマイクと加速度センサー・位置の速さ（DeviceSource）。将来は BLE |
| `src/ui/` | 画面（React）。`analysis/` は解析ビュー |
| `tests/` | テスト（`node --test`）。`unit/` は部品の仕様、`integration/` は機能の仕様、`architecture.test.ts` は設計の決まり |
| `scripts/` | 開発用の道具（Node で手で動かす・git の hook から呼ぶ）。**アプリには入らない**。`debug/` 実機の記録を流して判定を確かめる・`pm/` スクラムの進め方（デイリー・実績の記録）・`checks/` コミットと push の前の確かめ・`llm/` ローカル LLM に作業を渡す・`lib/` その共通の処理 |
| `docs/design/` | 設計の判断（ADR） |

## ドキュメント

機能・データの流れ・処理の流れ・ライブラリと選定理由・数理の方針は [docs/](docs/README.md) にまとめています。

## 進め方

タスク・優先度・リスクは [GitHub Project](https://github.com/users/oguratakayuki/projects/2) で管理しています。運用のルールは [docs/pm/](docs/pm/README.md) にあります。

## 設計の判断

- [ADR-001：MVP は Android 向けの PWA で作り、画面オフでの見守りは Capacitor で対応する](docs/design/adr-001-pwa-then-capacitor.md)
- [ADR-002：入力の形（SensorSource）と、録った・合成したデータの再生](docs/design/adr-002-sensor-source.md)
- [ADR-003：位置は「見守り中の速さ」と「移動の履歴」の2つに分けて使い、履歴は端末の中に 8週間だけ置く](docs/design/adr-003-location-history.md)
- [ADR-004：画面を消しても計測を続けるため、Capacitor の WebView に「見えている」と思わせ続ける](docs/design/adr-004-background-webview.md)
- [ADR-005：実機の音と動きを、1つの時計にそろえ、途切れは「データなし」として埋める](docs/design/adr-005-live-input-timing.md)
- [ADR-006：移動手段の判定を、目的の違う3つの段に分け、警戒レベルの判定から切り離す](docs/design/adr-006-transport-roles.md)
