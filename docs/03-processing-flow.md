# 処理の流れ

## 1. アプリの起動 ✅

```mermaid
sequenceDiagram
    participant B as ブラウザ
    participant H as index.html
    participant M as src/main.tsx
    participant A as src/ui/App.tsx
    B->>H: URL を開く
    H->>M: <script type="module"> で読み込む
    M->>A: React で <div id="root"> に描画
    A-->>B: アプリ名と「準備中」を表示
```

`main.tsx` の `<StrictMode>` は、開発中だけ描画を2回行い、副作用の書き忘れ（後片付けをしないマイクの購読など）を見つけやすくする React の仕組みです。本番のビルドでは1回になります。

## 2. 見守り中の計測 🔜

3つの周期で動きます。音は細かく、動きは粗く見て、判定は 0.5秒ごとにそろえます。

| 周期 | 何をするか | 理由 |
|---|---|---|
| 約 21ms（音の窓のずらし幅 1024 サンプル） | 音の窓 2048 サンプル（約43ms）に Hann 窓をかけ、FFT して 0.5秒分ためる（✅ `AudioFeatureExtractor`） | 叫び声や物音のような短い音を逃さないため |
| 約 17ms（加速度センサーのイベント） | サンプルを2秒分の入れ物にためる | 歩行のリズム（1歩 約0.5秒）を数歩分見るため |
| **0.5秒（判定の周期）** | 音の特徴量を 0.5秒分まとめ、動きの特徴量と合わせて1本の特徴ベクトルにし、異常スコアと警戒レベルを更新する | 人が反応できる速さで、画面の表示がちらつかない間隔 |

```mermaid
sequenceDiagram
    participant S as SensorSource
    participant F as 特徴量の計算
    participant D as 異常スコア
    participant L as 状態機械
    participant U as 画面・アクション
    loop 約21ms ごと
        S->>F: 音のサンプル
        F->>F: 窓関数 → FFT → 音の特徴量（0.5秒分ためる）
    end
    loop 約17ms ごと
        S->>F: 加速度・ジャイロ（2秒分ためる）
    end
    loop 0.5秒ごと
        F->>D: 特徴ベクトル x
        D->>D: d² = (x−μ)ᵀ Σ⁻¹ (x−μ)
        D->>L: d²
        L->>L: 平滑化 → 持続の確認 → レベル決定
        L->>U: レベルが変わったときだけ通知
    end
```

### 起動直後のキャリブレーション

最初の約60秒は「普段の状態」を覚える時間です。この間は警戒レベルを判定せず、画面に「周りの状態を覚えています（残り 42秒）」のように表示します。

## 3. 警戒レベルの判定（状態機械） 🔜

```mermaid
stateDiagram-v2
    [*] --> キャリブレーション
    キャリブレーション --> Lv0: 約60秒たった
    Lv0 --> Lv1: 平滑化したスコアが閾値1を N 回続けて超えた
    Lv1 --> Lv2: さらに閾値2を超え、音と動きの両方が寄与している
    Lv1 --> Lv0: 閾値1より低い「戻りの閾値」を下回り続けた
    Lv2 --> Lv1: 戻りの閾値を下回り続けた
    Lv1 --> Lv0: 「誤検知なので解除」を押した
    Lv2 --> Lv0: 「誤検知なので解除」を押した
    Lv2 --> カウントダウン: 応答がない
    カウントダウン --> Lv0: 解除を押した
    カウントダウン --> 共有シート: 0になった
```

- 上がるときと下がるときで閾値を変える（ヒステリシス）ので、境目でレベルが行き来しません。
- 解除したあとは、しばらく同じ理由で上がりません（クールダウン）。
- 数式の意味は [05-math.md](05-math.md) に書きます。

## 4. 開発と CI の流れ ✅

```mermaid
flowchart LR
    I[Issue] --> BR[ブランチ] --> C[コミット] --> PR[PR<br/>Closes #n] --> CI
    subgraph CI["CI（GitHub Actions）"]
        L[oxlint] --> T[node --test] --> B[tsc -b ＋ vite build]
    end
    CI --> R[レビュー・OK] --> M[手元で fast-forward マージ]
```

| 手順 | コマンド | 確かめること |
|---|---|---|
| lint | `npm run lint` | React のフックの使い方の誤りなど |
| テスト | `npm test` | 計算が正しいこと、`src/core/` がブラウザに依存していないこと（`tests/architecture.test.ts`） |
| 型チェックとビルド | `npm run build` | 型の誤りがないこと、本番用のファイルが作れること |
