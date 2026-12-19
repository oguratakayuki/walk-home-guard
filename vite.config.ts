import { resolve } from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    // Android 実機から USB 経由（chrome://inspect のポート転送）で開くときも、同じポートで待つ。
    // ポートが変わると転送の設定がずれるので、使われていたら別のポートにせず起動を失敗させる
    port: 5173,
    strictPort: true,
  },
  build: {
    rollupOptions: {
      // 画面は2つ：アプリ本体（index.html）と、Spike #25 の試験の画面（spike-25.html）。
      // 試験の画面は、アプリ版（Capacitor）でも開けるように、同じビルドに入れる
      input: {
        main: resolve(import.meta.dirname, 'index.html'),
        spike25: resolve(import.meta.dirname, 'spike-25.html'),
      },
    },
  },
})
