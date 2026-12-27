# プロジェクトの進め方

このリポジトリは、1人の開発でも **PM / PL として計画・優先度・リスク・振り返りを回す** ことを試しています。判断の記録は GitHub の Issue・Project・この docs/pm/ に残します。

- Project（ボード）：https://github.com/users/oguratakayuki/projects/2

## 役割

| 役割 | 担当 | やること |
|---|---|---|
| PM / PL | 作っている本人 | 優先度とスコープを決める。マイルストーンの期限を決める。見積もりを承認する。PR を受け入れるか判断する。リスクへの対応を決める |
| 開発メンバー | Claude Code（AI） | Issue の分解案と見積もりを出す。実装する。PR で予実と課題を報告する。新しい課題・リスクを Issue にする |

AI の提案を PM が承認する、という流れも記録に残します。誰が何を決めたかを、後から追えるようにするためです。

## Issue の種類

テンプレート（`.github/ISSUE_TEMPLATE/`）から選んで作ります。種類はラベル `type: *` で区別します。

| 種類 | 使いどころ |
|---|---|
| Epic | マイルストーンに対応する大きなまとまり。子の Task を sub-issue として持つ（WBS） |
| Task | 1つの PR で終わる作業 |
| Spike | 調査・検証。タイムボックスを決め、超えそうなら PM が続けるか判断する |
| Risk | 課題・リスク。期限までに対策が効いたかを「状況の記録」に書く |
| Bug | 不具合 |

領域はラベル `area: *`（dsp・stats・detection・sensors・ui・actions・docs・pm・infra）で表します。

## Project の項目

| 項目 | 値 | 決める人 |
|---|---|---|
| Status | Backlog → Ready → In Progress → In Review → Done | 下の「流れ」を参照 |
| Priority | P0：そのマイルストーンに必須／P1：あると良い／P2：後で | PM |
| Size | XS（〜1h）／S（2〜3h）／M（4〜6h）／L（8h〜） | 開発が案を出し、PM が承認 |
| 見積もり(h) | 着手前の予定時間 | 開発が案を出し、PM が承認 |
| 実績(h) | PM（本人）が、その Issue の確認・判断・実機での検証に使った時間。会話の記録から AI が自動で入れ、会話の外の時間は PM が足す（[estimation.md](estimation.md)） | AI（自動）＋ PM |
| AI の作業時間(h) | AI が作業していた時間（会話の記録から自動） | AI（自動） |
| リードタイム(h) | 着手からマージまで（同上） | AI（自動） |
| Iteration | 1週間のスプリント（月曜始まり） | PM（スプリント計画） |
| Milestone | M1 リプレイ・M2 実機・M3 行動パターン・M4 評価と調整・M5 記事、Phase 2（M6 ネイティブ化・M7 熱画像・M8 声の分析）。2026-12-19 に組み替え、12-20 に見直した（[replan-2026-12-19.md](replan-2026-12-19.md)） | PM |

L を超えそうな Task は、着手前に分けます。

### 見積もりと実績の考え方

実装は AI が行うため、AI の作業時間をそのまま実績にしても、見積もりの練習になりません。そこで次のように記録します（2026-12-17 に PM が決定）。

- **見積もり(h)**：人が実装したら何時間かかるか。開発（AI）が案を出し、PM が承認する。案の根拠として、Issue の本文の「見積もり」の節に、作業ごとの内訳と前提を書く（2026-12-17 に PM が決定）。承認されたら「PM 承認（日付）」と書き換える。
- **人なら(h)**：PR を出すときに、AI が「実際の中身を見て、人が書いたら何時間だったか」を PR の説明に書く。見積もりとの差が、見積もりの精度になる。
- **実績(h)**：PM 自身が使った時間（確認・判断・実機での検証）。AI と組んだときに、人の時間がどこに使われるかを記録する。

2026-12-20 に、見積もりを複数の技法（WBS・三点見積もり・類推・COSMIC 法）で出し、実績を会話の記録から自動で求めるようにした（PM 決定、#75）。手順と、技法を選んだ理由は [estimation.md](estimation.md)。

## 流れ

```mermaid
flowchart LR
    B[Backlog] -- "PM が優先度と見積もりを承認" --> R[Ready]
    R -- "スプリント計画で選ぶ" --> P[In Progress]
    P -- "PR を出す" --> V[In Review]
    V -- "PM の OK → 手元で fast-forward マージ" --> D[Done]
```

1. **Backlog → Ready**：開発が Size と見積もり(h) の案を出し、PM が承認したら Ready にする。
2. **スプリント計画**（月曜）：Ready から今週やるものを選んで Iteration に入れる。選んだ理由と、今週の目標を振り返りのファイルの冒頭に書く。
3. **In Progress → In Review**：ブランチで作業し、PR（`Closes #n`）を出す。本文の見出しと書き方は [pr-writing.md](pr-writing.md)（#137）。PR には「人なら(h)」と見積もりとの差の理由、見つかった課題を書く。
4. **In Review → Done**：PM が確認して OK を出したら、手元で fast-forward でマージする。PM が使った時間を 実績(h) に入れる。

## 完了の定義（Definition of Done）

- Issue の「完了の条件」がすべて満たされている
- CI（lint・テスト・型チェックとビルド）が通っている
- 関係する docs/ の 🔜 を ✅ にし、実装に合わせている。設計の判断があれば ADR に残している
- PR に「人なら(h)」を書いている。マージのあと、`node scripts/pm/record-work-time.ts <Issue 番号>` で 実績(h)・AI の作業時間(h)・リードタイム(h) を記録している

## 振り返り（金曜〜日曜）

Sprint 2 からは、「Sprint n レビューと振り返り」の Issue（ラベル `type: event`）に書きます（[scrum.md](scrum.md) の「イベントの Issue」）。Sprint 1 までは `docs/pm/retro/YYYY-Www.md`（例：`2026-W52.md`）に書きました。形は次のとおりです。

```markdown
# Sprint n（YYYY-MM-DD〜）

## 目標
## 結果（終わった Issue・終わらなかった Issue）
## 予実（見積もりの合計 / 人なら の合計 / PM の実績の合計、差が大きかった Issue と理由）
## KPT
- Keep：
- Problem：
- Try：
## リスクの状況
```

## 判断の記録の置き場所

| 判断 | 置き場所 |
|---|---|
| 技術の判断（構成・手法・ライブラリ） | docs/design/ の ADR |
| 優先度・スコープ・期限 | 該当 Issue のコメント |
| スプリントの目標と振り返り | プランニング・振り返りの Issue（`type: event`。Sprint 1 までは docs/pm/retro/） |
| 進め方の Spike の結果（例：ローカル LLM に任せられるか） | docs/pm/spike-<Issue番号>-<名前>.md |

## Project のビュー

ビューは、Project の上に並ぶタブです。レイアウトは Table・Board・Roadmap の3種類だけですが、同じレイアウトでもフィルタや並び順を変えたビューを何枚でも作れます。ここでは5枚のビューを使います。

ビューは API で作れないため、GitHub の画面で作ります。「+ New view」でレイアウトを選んでから、タブ名の横の ▼ のメニューで設定し、「Save」で保存します。最初からある「View 1」（Table）は、名前を変えて「バックログ」に使います。

| ビュー（タブの名前） | レイアウト | ▼ のメニューとフィルタ欄での設定 |
|---|---|---|
| バックログ | Table | Group by：Milestone。Sort by：Priority。Fields：Priority・Size・見積もり(h)・実績(h)・Status・Iteration |
| かんばん | Board | Column by：Status（既定）。フィルタ：`-label:"type: risk" -label:"type: epic"` |
| スプリント | Board | フィルタ：`iteration:@current`。Field sum：見積もり(h)・実績(h)（列ごとに予実の合計が出る） |
| 課題・リスク | Table | フィルタ：`label:"type: risk"`。Fields：Priority・Milestone・Status |
| ロードマップ | Roadmap | Date fields：Iteration。Markers：Milestones |

スプリントとロードマップは、Issue に Iteration を入れるまで空のままです。
