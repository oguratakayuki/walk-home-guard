/**
 * 【開発用】scripts/ の道具が共通で使う、リポジトリのいちばん上の場所（#126）。
 *
 * スクリプトの置き場所から `..` でたどると、ディレクトリを移したときに場所がずれ、エラーにならずに違う場所を読み書きする
 * （#126 で scripts/ を目的ごとに分けたとき、daily-status.ts と ask-llm.ts がそうなるところだった）。
 * git に聞けば、スクリプトをどこに置いても、どこから動かしても同じ場所になる。
 */
import { execFileSync } from 'node:child_process'

/** リポジトリのいちばん上の場所（絶対パス）。Ruby なら `git rev-parse --show-toplevel`.chomp */
export function repoRoot(): string {
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
}
