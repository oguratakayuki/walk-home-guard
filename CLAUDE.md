# walk-home-guard

深夜の帰り道の路上犯罪の予兆を、スマホのマイクと加速度センサーで検知する Android 向け PWA。共通の方針は親ディレクトリの CLAUDE.md を参照。

## 前提

- 対象は Android（Chrome）だけ。iOS 向けの回避策は考えない。
- MVP は PWA。画面オフでの見守りは、後で Capacitor で対応する（docs/design/adr-001-pwa-then-capacitor.md）。
- サーバは置かない。生の音声・位置・センサーの値を端末の外に送らない。生の音声は保存もしない（保存するのは特徴量とイベントだけ）。
- 110番への発信やメッセージの自動送信はしない。エスカレーションは「共有シートを開く」までにする（誤報で人に迷惑をかけないため）。

## コード

- `src/core/` は純粋な TypeScript。ブラウザの API・React・core の外のファイルに依存しない。`tests/architecture.test.ts` が確かめる。
- テストは `node --test`（Node 24 の型の除去で .ts をそのまま動かす）。import には拡張子 `.ts` を付ける。
- 確認は `npm run lint && npm test && npm run build`。CI も同じ内容。
