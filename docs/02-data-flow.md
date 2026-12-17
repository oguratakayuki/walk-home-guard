# データの流れ

機能番号は [機能一覧](01-features.md) に対応します。入力の形（SensorSource）と合成データ・再生は ✅ 実装済みです。それ以外は 🔜 予定で、実装したら実際の型名・ファイル名に合わせて書き直します。

## 全体

```mermaid
flowchart TD
    subgraph sources["SensorSource（入力の共通の形）"]
        MIC["MicSource<br/>マイク 48kHz"]
        MOT["MotionSource<br/>加速度・ジャイロ 約60Hz"]
        REP["ReplaySource 🔜<br/>録音 WAV ＋ IMU の CSV"]
        SYN["PlaybackSource ✅<br/>合成シナリオ（synthesize）"]
        BLE["（将来）BLE"]
    end

    RAW[["生のサンプル<br/>メモリ上だけ。保存しない"]]
    FEAT["特徴ベクトル x<br/>0.5秒ごとに1本（8次元くらい）"]
    BASE[("ベースライン<br/>平均 μ・共分散 Σ")]
    SCORE["異常スコア d²"]
    LEVEL["警戒レベル<br/>Lv.0 / 1 / 2"]
    ACT["アクション<br/>演出・共有・カウントダウン"]
    DB[("IndexedDB<br/>特徴量・スコア・イベント")]
    VIEW["解析ビュー"]

    MIC --> RAW
    MOT --> RAW
    REP --> RAW
    SYN --> RAW
    BLE -.-> RAW
    RAW --> FEAT
    FEAT --> SCORE
    BASE --> SCORE
    FEAT -- "スコアが低いときだけ更新" --> BASE
    SCORE --> LEVEL
    LEVEL --> ACT
    FEAT --> DB
    SCORE --> DB
    LEVEL --> DB
    DB --> VIEW
    SCORE --> VIEW
```

入力が実機のセンサーでも、録音ファイルでも、合成データでも、`SensorSource` から先の流れは同じです。そのため、リプレイで確かめた結果を、そのまま実機での動きの説明として使えます。

## 入力（SensorSource） ✅

形を決めた理由は [ADR-002](design/adr-002-sensor-source.md) にあります。

| 型・関数 | ファイル | 内容 |
|---|---|---|
| `SensorSource` | `src/sensors/SensorSource.ts` | `start(listener)` で時刻の順にイベントを流し、終わったら Promise が完了する。`stop()` で止める |
| `SensorEvent` | 同上 | `kind` で見分ける3種類：`audio`（音のかたまり）・`motion`（加速度とジャイロ1回分）・`heartbeat`（入力が生きている知らせ、既定は1秒ごと） |
| `MotionSample` | `src/core/signals.ts` | 時刻（秒）・重力込みの加速度（m/s²）・回転の速さ（度/秒）。特徴量の計算も使うので core に置く |
| `Recording` | `src/sensors/SensorSource.ts` | 録った・合成したデータ一式（音・動き・正解ラベル） |
| `PlaybackSource` | `src/sensors/PlaybackSource.ts` | `Recording` を流す。`speed` は 1 で等倍、`Infinity` で待たずに流す。音は 1024 サンプルずつ |
| `synthesize()`・`SCENARIOS` | `src/sensors/synthetic.ts` | 区間（動き × 音 × ラベル）を並べて `Recording` を作る。種を固定すると毎回同じデータになる |

時刻は、すべて「計測（再生）を始めてからの秒」です。

### 用意している合成シナリオ

| シナリオ | 中身 | 期待する結果 |
|---|---|---|
| `normalWalk` | 90秒、普通に歩く（街の雑音） | Lv が上がらない（誤検知の確認） |
| `suddenRunAndScream` | 70秒歩く → 4秒、走り出して叫び声 → 16秒走る。70〜90秒に正解ラベル | Lv.2 まで上がる（検知の確認） |
| `hornWhileWalking` | 歩いている途中で、2秒クラクション | 音だけの変化なので Lv.2 にならない |
| `quietRun` | 70秒歩く → 20秒、静かに走る | 動きだけの変化なので Lv.2 にならない |

どれも最初の 60秒以上は普通に歩く区間で、キャリブレーションに使います。

## データの形

| データ | 形 | 量の目安 | どこにあるか |
|---|---|---|---|
| 音のサンプル（`AudioChunk`） | `Float32Array`（-1〜1 の値が 48,000個/秒） | 1秒で約190KB | メモリ上だけ。窓の計算が終われば捨てる |
| 動きのサンプル（`MotionSample`） | 時刻・重力込みの加速度 (x, y, z)・回転の速さ (x, y, z) | 60件/秒 | メモリ上だけ。2秒分だけ保持する |
| 特徴ベクトル | 数値の配列（8次元くらい）と時刻 | 2本/秒 | メモリ ＋ IndexedDB |
| ベースライン | 平均ベクトル μ と共分散行列 Σ | 数百バイト | メモリ（将来は保存して、次回の起動を早くする） |
| 異常スコア・警戒レベル | 数値・0〜2 と時刻 | 2件/秒 | メモリ ＋ IndexedDB |
| イベント | レベルが変わった時刻・理由・解除したかどうか | まれ | IndexedDB |

## 保存するもの・しないもの

| 保存しない | 保存する（端末の中だけ） |
|---|---|
| 生の音声 | 特徴量（音の大きさ・周波数の偏りなどの数値） |
| 生の加速度・ジャイロ（記録モード以外） | 異常スコア・警戒レベルの推移 |
| カメラの映像（使わない） | 検知のイベントと、解除したかどうか |
| 位置情報の履歴 | — |

- 位置情報は、ユーザーが「現在地をコピー」「共有シートを開く」を押したときにだけ取得し、保存しません。
- 外部への通信は、地図アプリへのリンクと、ユーザーが自分で開く共有シートだけです。
- **記録モード**（🔜）：自分のテストデータを作るときだけ、明示的にオンにして生の音声と IMU を端末に保存します。リプレイの素材にするためです。屋外では他人の声が入るので、自分の声や、人のいない場所での録音に限ります。
