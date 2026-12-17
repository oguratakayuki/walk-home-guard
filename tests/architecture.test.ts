/**
 * src/core/ の依存の決まりを確かめるテスト。
 *
 * [何を検証するか]
 * - src/core/ の .ts ファイルが、src/core/ の外のファイルや npm のパッケージ（react など）を import していないこと
 * - ブラウザにしかないもの（window・document・navigator・AudioContext など）を使っていないこと
 *
 * [何のためか]
 * src/core/ の信号処理・統計の計算は、ブラウザ（PWA）・Node のテスト・将来の Capacitor のどれでも
 * 同じように動かしたい（docs/design/adr-001-pwa-then-capacitor.md）。ブラウザの機能に一度でも触れると、
 * Node のテストで動かせなくなり、移植のときに切り離す作業が発生する。
 *
 * [何を担保するか]
 * 決まりを破るコードを書くと、CI がこのテストで失敗する。ドキュメントを読み忘れても気づける。
 * RSpec でいえば、Rails の packwerk のような「依存の向き」の検査を、テストとして自分で書いたもの。
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const CORE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../src/core')

/** ブラウザにしかないグローバル。core で使うと Node のテストで動かない */
const BROWSER_GLOBALS = [
  'window',
  'document',
  'navigator',
  'localStorage',
  'indexedDB',
  'AudioContext',
  'DeviceMotionEvent',
]

/**
 * ソースコードから、決まりに違反している箇所を探して、説明の文字列の配列で返す。
 *
 * @param source ファイルの中身
 * @param fileDir そのファイルがあるディレクトリ（相対 import の行き先を求めるのに使う）
 */
function findViolations(source: string, fileDir: string): string[] {
  // コメントの中の単語（「window 関数」など）で誤って失敗しないよう、先にコメントを取り除く
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
  const violations: string[] = []

  // `import ... from '...'` と `export ... from '...'` の行き先をすべて取り出す。
  // matchAll は、正規表現に当てはまる箇所を順に返す（Ruby の String#scan に近い）
  for (const match of code.matchAll(/(?:import|export)[^'"]*?from\s*['"]([^'"]+)['"]/g)) {
    const target = match[1]
    if (!target.startsWith('.')) {
      violations.push(`パッケージを import している: ${target}`)
      continue
    }
    const resolved = resolve(fileDir, target)
    // relative() の結果が '..' で始まれば、core の外を指している
    if (relative(CORE_DIR, resolved).startsWith('..')) {
      violations.push(`core の外を import している: ${target}`)
    }
  }

  // 文字列の中身も取り除く。import 先の './window.ts'（窓関数のファイル）のような
  // 文字列を、ブラウザの window と取り違えないため
  const codeWithoutStrings = code.replace(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g, "''")
  for (const name of BROWSER_GLOBALS) {
    // \b は単語の境目。`windowSize` のような別の名前には当てはまらない
    if (new RegExp(`\\b${name}\\b`).test(codeWithoutStrings)) {
      violations.push(`ブラウザの機能を使っている: ${name}`)
    }
  }
  return violations
}

/** ディレクトリの下にある .ts ファイルを、サブディレクトリも含めてすべて返す */
function listTsFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts'))
    .map((path) => join(dir, path))
}

describe('findViolations（検査そのものが正しく働くか）', () => {
  // core にファイルが少ないうちは、下の「実際のファイル」の検査は何も見ずに通ってしまう。
  // そこで、違反を含む見本の文字列で、検査が本当に違反を見つけることを先に確かめておく
  const dspDir = join(CORE_DIR, 'dsp')

  it('core の中どうしの相対 import は許す', () => {
    const source = "import { hann } from './window.ts'\nimport { mean } from '../stats/mean.ts'"
    assert.deepEqual(findViolations(source, dspDir), [])
  })

  it('パッケージ（react など）の import を見つける', () => {
    assert.deepEqual(findViolations("import { useState } from 'react'", dspDir), [
      'パッケージを import している: react',
    ])
  })

  it('core の外（src/ui など）への import を見つける', () => {
    assert.deepEqual(findViolations("import App from '../../ui/App.tsx'", dspDir), [
      'core の外を import している: ../../ui/App.tsx',
    ])
  })

  it('ブラウザのグローバル（navigator など）を見つける', () => {
    assert.deepEqual(findViolations('const ua = navigator.userAgent', dspDir), [
      'ブラウザの機能を使っている: navigator',
    ])
  })

  it('コメントの中の単語や、似た名前の変数は違反にしない', () => {
    const source = '// window 関数（Hann 窓）をかける\nconst windowSize = 2048'
    assert.deepEqual(findViolations(source, dspDir), [])
  })
})

describe('src/core/ の実際のファイル', () => {
  it('どのファイルも、core の外やブラウザの機能に依存していない', () => {
    const report = listTsFiles(CORE_DIR).flatMap((file) =>
      findViolations(readFileSync(file, 'utf8'), dirname(file)).map(
        (violation) => `${relative(CORE_DIR, file)}: ${violation}`,
      ),
    )
    assert.deepEqual(report, [])
  })
})
