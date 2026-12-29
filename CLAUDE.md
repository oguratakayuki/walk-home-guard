# walk-home-guard

深夜の帰り道の路上犯罪の予兆を、スマホのマイクと加速度センサーで検知する Android 向け PWA。共通の方針は親ディレクトリの CLAUDE.md を参照。

## 前提

- 対象は Android（Chrome）だけ。iOS 向けの回避策は考えない。
- MVP は PWA。画面オフでの見守りは、後で Capacitor で対応する（docs/design/adr-001-pwa-then-capacitor.md）。
- サーバは置かない。生の音声・位置・センサーの値を端末の外に送らない。生の音声は保存もしない（保存するのは特徴量とイベントだけ）。
  - これはリリースするアプリ（見守り）の決まり。開発者向けの記録モード（#21）は、PM が「書き出す」を押したときだけ外に出してよい（デバッグ用。自動では送らない。2026-12-23 PM、ADR-003 の追記）
  - 外付けの接近センサー（M5Stack）は、機器の中で判断し、見守りでは結果だけを送る。生の熱画像と IMU は、記録モードで PM が始めたときだけ残す。記録はコミットせず、人の写った熱画像を記事に使わない（ADR-010）
- 110番への発信やメッセージの自動送信はしない。エスカレーションは「共有シートを開く」までにする（誤報で人に迷惑をかけないため）。

## コード

- `src/core/` は純粋な TypeScript。ブラウザの API・React・core の外のファイルに依存しない。`tests/architecture.test.ts` が確かめる。
- テストは `node --test`（Node 24 の型の除去で .ts をそのまま動かす）。import には拡張子 `.ts` を付ける。
- テストは2つに分ける（2026-12-18 に PM が決定、#44）。
  - `tests/unit/`：部品の仕様。1つのモジュールを直接呼び、答えが分かっている入力（正弦波・無音など）で振る舞いを確かめる。ファイル名はモジュール名（`fft.test.ts`）。
  - `tests/integration/`：機能の仕様。合成シナリオを実機と同じ経路（PlaybackSource → …）で流し、docs/01-features.md の機能が実現できているかを確かめる。describe は「機能4：音の特徴量 — …」のように機能番号から始める。
  - `tests/architecture.test.ts`：設計の決まり（単体と一緒に流す）。
- コミット・push の前に、git の hook が個人情報と秘密の値を確かめる（#70、`scripts/checks/check-secrets.ts`）。止められたら `--no-verify` で飛ばさず、直すか PM に相談する。rebase などコミットを作り直す操作でも、コミッターのメールを noreply にする（`git -c user.email=... rebase ...`）
- PR・Issue・イベントの Issue の文章は docs/pm/writing.md に従う（#137・#142）。1文は60字以内で、1文に1つのこと。PR の見出しは 背景・問題・課題・対応内容の概要・対応内容の詳細・確かめたこと
- 見積もりと実績（#75、docs/pm/estimation.md）：着手の前に、WBS・三点見積もり・類推・COSMIC 法の4つで見積もり、食い違いを見る。着手のときに Issue へ「着手」で始まるコメントを書き、ボードを In Progress にする。マージのあと `node scripts/pm/record-work-time.ts <Issue 番号>` で 実績(h)・AI の作業時間(h)・リードタイム(h)・人なら(h)（AI の作業時間 × 24。見積もりと比べる値、#85）をボードに入れる
- 確認は `npm run lint && npm test && npm run build`（`npm run test:unit`・`npm run test:integration` で片方だけ流せる）。CI も同じ内容。
