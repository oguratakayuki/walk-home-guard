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
})
