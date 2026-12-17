# src/core

信号処理（窓関数・FFT・特徴量）・統計（平均・共分散・マハラノビス距離）・警戒レベルの判定を置く。

## 決まり

- **純粋な計算だけを書く。** ブラウザの API（`window`・`document`・`navigator`・Web Audio など）にも、React にも依存しない。
- import してよいのは `src/core/` の中のファイルだけ。

この決まりは `tests/architecture.test.ts` が確かめる。

理由：同じ計算を、ブラウザ（PWA）でも、Node のテストでも、将来の Capacitor（Android ネイティブの殻）でも、そのまま動かすため。詳しくは [ADR-001](../../docs/design/adr-001-pwa-then-capacitor.md)。
