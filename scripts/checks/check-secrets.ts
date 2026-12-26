/**
 * コミット・push の前に、個人情報と秘密の値が入っていないかを確かめる（#70）。
 * 見つかったら、理由を出して終了コード 1 で止める。判定のルールは secretRules.ts。
 *
 * 使い方（ふだんは git の hook が自動で呼ぶ。.githooks/ を参照）
 *   node scripts/checks/check-secrets.ts staged          コミットの前：ステージした変更と、作者のメール
 *   node scripts/checks/check-secrets.ts message <file>  コミットのメッセージ
 *   node scripts/checks/check-secrets.ts push            push の前：送るコミットすべて（標準入力に git が渡す）
 *   node scripts/checks/check-secrets.ts all             追跡しているすべてのファイル（CI）
 *
 * 手元だけの禁止語（住所・最寄り駅など）は .git/info/secret-words に1行1語で書く。
 * .git の中なので、リポジトリには入らない。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import {
  addedLines,
  type Finding,
  formatFindings,
  type Line,
  parseDenyWords,
  scanAuthorEmails,
  scanLines,
  scanPaths,
} from './secretRules.ts'

/** git を実行して、出力を文字列で返す（Ruby の `git ...` のバッククォートにあたる） */
function git(...args: string[]): string {
  return execFileSync('git', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
}

function denyWords(): string[] {
  const path = git('rev-parse', '--git-path', 'info/secret-words').trim()
  return existsSync(path) ? parseDenyWords(readFileSync(path, 'utf8')) : []
}

/** 「名前 <メール> 時刻」の形から、メールを取り出す */
function emailOf(ident: string): string {
  return /<([^>]*)>/.exec(ident)?.[1] ?? ''
}

const NO_COMMIT = '0000000000000000000000000000000000000000'

function checkStaged(words: string[]): Finding[] {
  const diff = git('diff', '--cached', '-U0', '--no-color', '--no-ext-diff')
  const paths = git('diff', '--cached', '--name-only', '--diff-filter=AR').split('\n').filter(Boolean)
  return [
    ...scanLines(addedLines(diff), words),
    ...scanPaths(paths),
    ...scanAuthorEmails([
      { where: '作者（author）', email: emailOf(git('var', 'GIT_AUTHOR_IDENT')) },
      { where: 'コミッター（committer）', email: emailOf(git('var', 'GIT_COMMITTER_IDENT')) },
    ]),
  ]
}

function checkMessage(file: string, words: string[]): Finding[] {
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => !line.startsWith('#'))
    .map((text, i): Line => ({ where: `コミットのメッセージ:${i + 1}`, text }))
  return scanLines(lines, words)
}

/** push で送るコミットの一覧。git は「手元の参照 手元の sha 送り先の参照 送り先の sha」を1行ずつ渡す */
function commitsToPush(input: string): string[] {
  const shas = new Set<string>()
  for (const line of input.split('\n').filter(Boolean)) {
    const [, localSha, , remoteSha] = line.split(' ')
    if (localSha === NO_COMMIT) continue // ブランチを消す push
    // 新しいブランチなら、まだどのリモートにもないコミット。あれば、送り先の続きのコミット
    const range = remoteSha === NO_COMMIT ? [localSha, '--not', '--remotes'] : [`${remoteSha}..${localSha}`]
    for (const sha of git('rev-list', ...range).split('\n').filter(Boolean)) shas.add(sha)
  }
  return [...shas]
}

function checkCommit(sha: string, words: string[]): Finding[] {
  const short = sha.slice(0, 7)
  const [author, committer] = git('show', '-s', '--format=%ae%n%ce', sha).split('\n')
  const message = git('show', '-s', '--format=%B', sha)
    .split('\n')
    .map((text, i): Line => ({ where: `${short} のメッセージ:${i + 1}`, text }))
  const diff = git('show', '--format=', '-U0', '--no-color', '--no-ext-diff', sha)
  const paths = git('show', '--format=', '--name-only', '--diff-filter=AR', sha).split('\n').filter(Boolean)
  return [
    ...scanLines([...message, ...addedLines(diff, `${short} `)], words),
    ...scanPaths(paths),
    ...scanAuthorEmails([
      { where: `${short} の作者`, email: author },
      { where: `${short} のコミッター`, email: committer },
    ]),
  ]
}

function checkAll(words: string[]): Finding[] {
  const paths = git('ls-files').split('\n').filter(Boolean)
  const lines: Line[] = []
  for (const path of paths) {
    if (!existsSync(path)) continue // 消したがまだコミットしていないファイル
    const content = readFileSync(path, 'utf8')
    if (content.includes('\0')) continue // 画像などのバイナリ
    content.split('\n').forEach((text, i) => lines.push({ where: `${path}:${i + 1}`, text }))
  }
  return [...scanLines(lines, words), ...scanPaths(paths)]
}

function main(): void {
  const [mode, arg] = process.argv.slice(2)
  const words = denyWords()
  let findings: Finding[]
  if (mode === 'staged') findings = checkStaged(words)
  else if (mode === 'message' && arg) findings = checkMessage(arg, words)
  else if (mode === 'push') findings = commitsToPush(readFileSync(0, 'utf8')).flatMap((sha) => checkCommit(sha, words))
  else if (mode === 'all') findings = checkAll(words)
  else {
    console.error('使い方：node scripts/checks/check-secrets.ts staged | message <file> | push | all')
    process.exit(2)
  }

  if (findings.length === 0) return
  console.error(
    [
      '個人情報か秘密の値らしいものが見つかったので、止めました（#70）。',
      formatFindings(findings),
      '',
      '対処：該当の行やファイルを直してから、もう一度コミット・push してください。',
      'コミットのメールは noreply を使います：git -c user.email=4105216+oguratakayuki@users.noreply.github.com commit ...',
      '誤検知のときは、--no-verify で飛ばさず、PM に相談してルール（scripts/checks/secretRules.ts）を直します。',
    ].join('\n'),
  )
  process.exit(1)
}

main()
