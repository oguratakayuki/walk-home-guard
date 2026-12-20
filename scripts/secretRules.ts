/**
 * コミット・push の前に、個人情報と秘密の値が入っていないかを判定するルール（#70）。
 *
 * git を呼ばない純粋な関数だけを置く。git から中身を取り出すのは check-secrets.ts。
 * そのため、ルールは Node のテストで直接確かめられる（tests/unit/secretRules.test.ts）。
 *
 * 見つけた値は、画面や CI のログに全部は出さない（mask）。ログから秘密が漏れるのを防ぐため。
 */

/** 見つかったもの1件 */
export interface Finding {
  /** どのルールに当たったか（画面に出す日本語の名前） */
  rule: string
  /** どこで見つかったか（「ファイル:行」「コミットのメッセージ」など） */
  where: string
  /** 見つかった値の先頭だけ（残りは伏せる） */
  masked: string
}

/** 調べる1行。where は、画面に出す場所の説明 */
export interface Line {
  where: string
  text: string
}

/** 中身の行で探すルール。pattern は g（すべての一致を探す）を付ける */
interface LineRule {
  name: string
  pattern: RegExp
  /** 一致しても許すもの（noreply のメールなど）。なければ、一致はすべて見つかったものになる */
  allow?: (match: string) => boolean
}

/** 公開してよいメールアドレス。GitHub の noreply・コミットの共著者・例示用のドメイン */
const ALLOWED_EMAILS: RegExp[] = [
  /@users\.noreply\.github\.com$/i,
  /^noreply@anthropic\.com$/i,
  /^noreply@github\.com$/i,
  /^git@github\.com$/i,
  /@example\.(com|org|net)$/i,
]

export function isAllowedEmail(email: string): boolean {
  // some は Ruby の any? にあたる
  return ALLOWED_EMAILS.some((pattern) => pattern.test(email))
}

const LINE_RULES: LineRule[] = [
  {
    name: 'メールアドレス（noreply 以外）',
    pattern: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    allow: isAllowedEmail,
  },
  {
    // 家の LAN の IP アドレス（ローカル LLM の URL など）。(?<![\d.]) と (?![\d.]) は、
    // 「1.10.0.0.1」のような長い数字の並びの一部には当てないための前後の条件
    name: '家の LAN の IP アドレス',
    pattern: /(?<![\d.])(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}(?![\d.])/g,
  },
  { name: 'GitHub のトークン', pattern: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g },
  { name: 'AWS のアクセスキー', pattern: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Google の API キー', pattern: /\bAIza[0-9A-Za-z_-]{35}/g },
  { name: 'Anthropic・OpenAI の API キー', pattern: /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/g },
  { name: 'Slack のトークン', pattern: /\bxox[abprs]-[A-Za-z0-9-]{10,}/g },
  { name: '秘密鍵', pattern: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  {
    // api_key = "..."・"password": "..." のように、秘密らしい名前に8文字以上の値を入れている書き方
    name: '秘密らしい名前への値の代入',
    pattern: /\b(?:api[_-]?key|secret|token|password|passwd)["']?\s*[:=]\s*["'][^"'\s]{8,}["']/gi,
  },
]

/** コミットしてはいけないファイル名。[ルールの名前, パターン] */
const PATH_RULES: [string, RegExp][] = [
  ['環境変数のファイル（.env）', /(^|\/)\.env(\.(?!example$)[^/]*)?$/],
  ['鍵・証明書のファイル', /\.(pem|key|p12|pfx|jks|keystore)$/i],
  ['実際の記録の置き場所（recordings/）', /(^|\/)recordings\//],
]

/** 値の先頭4文字だけを残して伏せる */
export function mask(value: string): string {
  return value.length <= 4 ? '****' : `${value.slice(0, 4)}…（${value.length}文字）`
}

/**
 * 行の中身を調べる。denyWords は、手元だけの禁止語（住所・最寄り駅など）。大文字・小文字を区別しない
 */
export function scanLines(lines: Line[], denyWords: string[] = []): Finding[] {
  const findings: Finding[] = []
  const words = denyWords.map((word) => word.toLowerCase())
  for (const { where, text } of lines) {
    for (const rule of LINE_RULES) {
      // matchAll は、g の付いた正規表現のすべての一致を返す（Ruby の String#scan にあたる）
      for (const match of text.matchAll(rule.pattern)) {
        if (rule.allow?.(match[0])) continue
        findings.push({ rule: rule.name, where, masked: mask(match[0]) })
      }
    }
    const lower = text.toLowerCase()
    for (const word of words) {
      if (lower.includes(word)) findings.push({ rule: '手元の禁止語（.git/info/secret-words）', where, masked: mask(word) })
    }
  }
  return findings
}

/** 追加・名前を変えたファイルの名前を調べる */
export function scanPaths(paths: string[]): Finding[] {
  return paths.flatMap((path) =>
    PATH_RULES.filter(([, pattern]) => pattern.test(path)).map(([rule]) => ({ rule, where: path, masked: path })),
  )
}

/** コミットの作者・コミッターのメールを調べる。noreply 以外は止める */
export function scanAuthorEmails(emails: { where: string; email: string }[]): Finding[] {
  return emails
    .filter(({ email }) => !isAllowedEmail(email))
    .map(({ where, email }) => ({ rule: 'コミットのメールが noreply ではない', where, masked: mask(email) }))
}

/**
 * git diff -U0 の出力から、追加された行だけを取り出す。
 * 「+++ b/ファイル名」でファイル、「@@ -a,b +c,d @@」で追加側の行番号を知る
 */
export function addedLines(diff: string, prefix = ''): Line[] {
  const lines: Line[] = []
  let file = ''
  let lineNo = 0
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++ ')) {
      file = raw.slice(4).replace(/^b\//, '')
    } else if (raw.startsWith('@@')) {
      const start = /\+(\d+)/.exec(raw)
      lineNo = start ? Number(start[1]) : 0
    } else if (raw.startsWith('+')) {
      lines.push({ where: `${prefix}${file}:${lineNo}`, text: raw.slice(1) })
      lineNo += 1
    }
  }
  return lines
}

/** 禁止語のファイルの中身を、語の一覧にする。空の行と # で始まる行は飛ばす */
export function parseDenyWords(content: string): string[] {
  return content
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('#'))
}

/** 見つかったものを、画面に出す文にする */
export function formatFindings(findings: Finding[]): string {
  return findings.map((f) => `  - ${f.rule}：${f.where}（${f.masked}）`).join('\n')
}
