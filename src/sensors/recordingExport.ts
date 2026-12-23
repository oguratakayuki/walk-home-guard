/**
 * 記録モード（#21）の記録を、端末の外へ書き出す。開発中のデバッグ（しきい値合わせ。#90）だけに使う。
 *
 * - アプリ版（Capacitor）：ファイルをアプリのキャッシュ（一時置き場）に書き、Android の共有シートを開く。
 *   送り先（Google ドライブ・Mac への送信など）は、PM がそこで選ぶ
 * - ブラウザ：ファイルを1つずつダウンロードする
 *
 * 「生の音声・位置・センサーの値を端末の外に送らない」は、リリースするアプリ（見守り）の決まり。
 * 記録モードは開発者向けで、PM が「書き出す」を押したときだけ外に出す（自動では送らない。ADR-003 の追記）。
 * 緯度経度は、もともと記録に入っていない。
 */
import { Capacitor } from '@capacitor/core'
import { Directory, Encoding, Filesystem } from '@capacitor/filesystem'
import { Share } from '@capacitor/share'
import type { NamedRecordingFile } from './recordingFiles.ts'

/** 書き出す。共有シートを閉じた（送らなかった）ときも、エラーにはしない */
export async function exportRecordingFiles(files: readonly NamedRecordingFile[], title: string): Promise<void> {
  if (!Capacitor.isNativePlatform()) {
    for (const file of files) download(file)
    return
  }
  const uris: string[] = []
  for (const file of files) {
    const result = await Filesystem.writeFile({
      path: `recordings/${file.name}`,
      directory: Directory.Cache,
      recursive: true,
      // 文字は UTF-8 のまま、バイト列（WAV）は base64 の文字にして渡す（プラグインは文字しか受け取れない）
      ...(typeof file.content === 'string' ? { data: file.content, encoding: Encoding.UTF8 } : { data: toBase64(file.content) }),
    })
    uris.push(result.uri)
  }
  try {
    await Share.share({ title, files: uris })
  } catch (error) {
    // 共有シートを閉じただけなら、何もしない（プラグインは 'Share canceled' で失敗にする）
    if (error instanceof Error && /cancel/i.test(error.message)) return
    throw error
  }
}

/** ブラウザで、1つのファイルをダウンロードさせる */
function download(file: NamedRecordingFile): void {
  const blob = new Blob([file.content], { type: typeof file.content === 'string' ? 'text/csv' : 'audio/wav' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = file.name
  a.click()
  // すぐに消すと、ダウンロードが始まらないことがあるので、少し待つ
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/** バイト列を base64 の文字にする。大きい WAV（数十MB）でも止まらないよう、少しずつ文字にする */
function toBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes)
  const parts: string[] = []
  const step = 0x8000
  for (let i = 0; i < view.length; i += step) parts.push(String.fromCharCode(...view.subarray(i, i + step)))
  return btoa(parts.join(''))
}
