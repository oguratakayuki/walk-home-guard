---
name: planning
description: walk-home-guard のスプリントプランニング。前のスプリントの数字から容量を出し、ゴールと Issue の案を作って PM が決め、プランニングの Issue とボードに残す。スプリントの途中の見直しにも使う。PM が /planning と打ったときだけ使う。
---

# スプリントプランニング（/planning）

やり方の根拠は `docs/pm/scrum.md` の「容量」と「イベント」。Issue の書き方は `docs/pm/writing.md`。
全体で **30分以内**。PM がするのは、案を読んで決めることだけにする。
ユーザーへの文章は、途中経過も含めてすべて日本語で書く。

## 0. どのプランニングか

- スプリントの最初（ふつう）：次のスプリント（今日を含むスプリント）を計画する。
- スプリントの途中の見直し（`/planning 見直し` など）：ゴールは変えず、Issue と容量だけを直す。
  新しい Issue は作らず、そのスプリントのプランニングの Issue にコメント `## 見直し YYYY-MM-DD` で残す（6. へ）。
- 前のスプリントの振り返り（`/retro`）がまだなら、先に `/retro` を勧める。Try を計画に入れるため。
  時間がなければ、2. の案に「前のスプリントの短い振り返り」（Keep・Problem・Try を1つずつ）を入れる。

## 1. 読む（PM に聞く前に）

```
node --disable-warning=ExperimentalWarning scripts/pm/sprint-status.ts "Sprint n"
```

出力（前のスプリントと対象のスプリントの数字・差が大きい Issue・終わらなかった Issue・候補）を読む。あわせて：

- 前のスプリントの「レビューと振り返り」の Issue の Try（`gh issue list --label "type: event" --state all`）
- `type: improvement` の開いている Issue（改善の枠の候補）
- `type: risk` の開いている Issue
- docs/00-overview.md のマイルストーン（ゴールがどこへ向かうか）

## 2. 案を作る（1画面）

```
Sprint n（MM/DD〜MM/DD）のプランニングの案

前のスプリント：終わり n・終わらなかった n・PM の実績 nh ／ 使えた時間 nh（n日）・人なら nh
ゴールの案：…（1文）
  理由：…（前のスプリントで分かったことから、2文まで）

容量：PM の時間 nh（根拠：…）
  AI の作業：人なら nh まで（前のスプリントで終わった量。超えるときは理由を書く）

入れる Issue（PM の時間の見込み・PM がすること・見積もり）
  #n …（nh・…・nh）
  …
  改善の枠：#n …（容量の 10〜15%）
  スクラムのイベント（nh）
  合計 PM nh ／ 容量 nh

外す・動かす：#n …（理由）
ローカル LLM に渡すもの：…（なければ「なし」）
```

容量の決め方：

- **PM の時間**で上限を決める（実装は AI が速く、詰まるのは PM の確認・判断・実機での確認のため）。
  - 前のスプリントの「PM が使えた時間」（デイリーの答え）を、デイリーをしなかった日も含めて 1週間分に直した値を目安にする（#144）。
  - 実績(h) は、容量の上限に使わない。席を離れた時間も 30分ずつ入るため（Sprint 1 は答えの 3倍）。
  - 「重なりなし」の実績から、かっこの中（30分で切った間）を引いた値が、使えた時間より大きければ、見込みが少なすぎた印。PM の時間の見込みを増やす。
- **AI の作業**は、前のスプリントで終わった「人なら(h)」を目安にする。上限ではなく、入れすぎの警告に使う。
- 年末年始・外出の予定など、PM の時間が読めないときは、2割ほど残す。

## 3. 聞く（AskUserQuestion で、1回にまとめて2〜3問）

1. ゴール：案のまま ／ 直す（Other で書く）
2. このスプリントで使える PM の時間：案の nh ／ 少なめ ／ 多め
3. 入れる Issue：案のまま ／ 減らす ／ 足す（Other で番号を書く）

外出の予定（地下鉄・バス・歩く）で、実機での確認ができるかが決まる。分かっていれば問い 2 の説明に書く。

## 4. 残す（PM が決めたあと）

プランニングの Issue を作る（題名「Sprint n プランニング」、ラベル `type: event`・`area: pm`）。
本文の見出しは `docs/pm/writing.md` の「プランニングの Issue」。前のスプリントの数字の表は、1. の出力をそのまま貼る。

```
gh issue create --title "Sprint n プランニング" --label "type: event" --label "area: pm" --body-file - <<'EOF'
## スプリントゴール
**…**

## 決めた理由
…

## 前のスプリントの数字
（sprint-status.ts の表）

## 容量
- PM の時間 nh。…

## スプリントバックログ
| Issue | PM の時間の見込み | PM がすること | 見積もり（人なら） |
|---|---|---|---|

## 外したもの・動かしたもの
- #n …

## このスプリントから変えること
- …
EOF
```

## 5. ボードを合わせる

- 入れる Issue の Iteration を、そのスプリントにする。外す Issue は、次のスプリントか空にする。
  Iteration の id は 1. の出力の先頭にある。

  ```
  ID=$(gh project item-list 2 --owner oguratakayuki --format json --limit 500 --jq '.items[] | select(.content.number==N) | .id')
  gh project item-edit --project-id PVT_kwHOAD6kAM4BwLET --id "$ID" --field-id PVTIF_lAHOAD6kAM4BwLETzhuIaGU --iteration-id <Iteration の id>
  ```
- プランニングの Issue もボードに載せ、Iteration をそのスプリントにする。
- スプリントの Issue（`type: sprint`、題名「Sprint n（MM/DD〜MM/DD）」）がなければ作る。本文はゴールとイベントの Issue へのリンクだけ。
- プランニングの Issue を閉じ、`node --disable-warning=ExperimentalWarning scripts/pm/record-work-time.ts <番号>` で時間を記録する。

## 6. 途中の見直し

プランニングの Issue（閉じていてよい）にコメントで残す。ゴールは変えない。

```
## 見直し YYYY-MM-DD

- 理由：…（例：見込みより早く終わった。数字は sprint-status.ts の表）
- 足す：#n …（PM nh）
- 外す：#n …（理由）
- 容量：PM nh → nh
```

ボードの Iteration を 5. と同じく直す。コミットはしない（イベントの記録は Issue に残す。docs/pm/scrum.md）。
