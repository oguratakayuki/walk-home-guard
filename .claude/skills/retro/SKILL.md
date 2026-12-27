---
name: retro
description: walk-home-guard のスプリントレビューと振り返り。終わるスプリントの数字・終わった Issue・リスクを読み、PM がゴールに届いたかと KPT を決め、1つの Issue に残す。Try は改善の Issue にする。PM が /retro と打ったときだけ使う。
---

# スプリントレビューと振り返り（/retro）

やり方の根拠は `docs/pm/scrum.md` の「イベント」。Issue の書き方は `docs/pm/writing.md`。
レビュー 30分・振り返り 20分を、1回のセッションで続けて行う。
ユーザーへの文章は、途中経過も含めてすべて日本語で書く。

## 1. 読む（PM に聞く前に）

```
node --disable-warning=ExperimentalWarning scripts/pm/sprint-status.ts "Sprint n"
```

対象は、終わる（終わった）スプリント。あわせて：

- そのスプリントのプランニングの Issue（ゴール・見込み・見直しのコメント）
- スプリントの Issue のデイリーの記録（妨げ・スクラムの一言）
- 前のスプリントの Try の Issue（`type: improvement`）が、どうなったか
- `type: risk` の Issue と、スプリントの間についたコメント
- ローカル LLM の採否（docs/pm/spike-41-local-llm.md の「運用の記録」）

## 2. レビュー（1画面）

```
Sprint n レビュー（MM/DD〜MM/DD）
ゴール：…

終わった n件
  #n …：画面・実機で何が変わったか（1行）
終わらなかった n件
  #n …（理由・次にどうするか）

数字（sprint-status.ts の表から）
  PM の実績 nh ／ 見込み nh ／ 使えた時間 nh
  人なら nh ／ 見積もり nh（差が大きい：#n n倍、#n n倍）

PM に見てほしいもの：…（実機の判定ログ・画面。なければ「なし」）
```

- 「終わった」の1行は、コードの変更ではなく、画面や実機の振る舞いで書く。
- 差が大きい Issue は、理由を1行ずつ添える（Issue の見積もりのコメントと PR の「人なら(h)」から）。

## 3. 聞く（AskUserQuestion で、1回にまとめて2〜3問）

1. ゴールに届いたか：届いた ／ 一部 ／ 届かなかった
2. 終わらなかった Issue：次のスプリントへ ／ バックログに戻す ／ 閉じる（1件ずつ。多ければ Other で）
3. KPT の案（Claude が 2. と 1. の材料から、Keep・Problem・Try を 2つずつ出す）：このまま ／ 直す（Other で）

Try は、次のスプリントで1つ試せる大きさにする。「気をつける」のような、確かめられないものにしない。

## 4. 残す

レビューと振り返りの Issue を作る（題名「Sprint n レビューと振り返り」、ラベル `type: event`・`area: pm`）。
本文の見出しは `docs/pm/writing.md` の「レビューと振り返りの Issue」。

```
gh issue create --title "Sprint n レビューと振り返り" --label "type: event" --label "area: pm" --body-file - <<'EOF'
## 結果
- ゴール：届いた／一部／届かなかった（PM）
- 終わった：#n …
- 終わらなかった：#n …（次のスプリントへ／バックログ／閉じた）

## 予実
（sprint-status.ts の表）

- #n：見積もり nh → 人なら nh。理由：…

## KPT
- Keep：…
- Problem：…
- Try：… → #n

## リスクの状況
- #n …：変化
EOF
```

## 5. 片付ける

- Try を1つずつ Issue にする（ラベル `type: improvement`。本文は writing.md の「Issue」の見出し）。ボードに載せ、次のスプリントの候補にする。
- 終わらなかった Issue の Iteration を、3. の答えのとおりに直す（`/planning` の 5. と同じコマンド）。
- レビューと振り返りの Issue をボードに載せ、Iteration を終わるスプリントにする。閉じて `record-work-time.ts` で時間を記録する。
- スプリントの Issue に、レビューと振り返りの Issue へのリンクをコメントし、閉じる。
- スクラムガイドとの違いが増えた・変わったときだけ、docs/pm/scrum.md の表を直す（PR にする）。

続けて次のスプリントを計画するなら、`/planning` を勧める。
