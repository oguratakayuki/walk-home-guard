/**
 * Capacitor（Web の画面を Android アプリの中で動かす仕組み）の設定。
 *
 * `npm run build` で作った dist/ を、Android アプリの中の WebView で開く。
 * 方針は docs/design/adr-001-pwa-then-capacitor.md、画面オフでの計測の試験は #25。
 */
import type { CapacitorConfig } from '@capacitor/cli'

const config: CapacitorConfig = {
  appId: 'io.github.oguratakayuki.walkhomeguard',
  appName: 'walk-home-guard',
  webDir: 'dist',
}

export default config
