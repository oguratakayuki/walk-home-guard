/**
 * 秘匿情報の判定のルール（scripts/checks/secretRules.ts、#70）の単体テスト。
 *
 * 何を：メール・家の LAN の IP・API キーの形・ファイル名・作者のメール・手元の禁止語を、
 *       止めるべきものは止め、公開してよいもの（noreply のメール・127.0.0.1 など）は通すこと。
 * 何のために：公開リポジトリに、個人情報や秘密の値を push しないため。一度 push すると取り消しにくい。
 * 何を担保するか：git の hook（.githooks/）と CI が、このルールで判定するので、
 *                 ここが通れば「止めるべきものを見逃さない」「ふだんのコミットを止めない」が保たれる。
 *
 * 例の値は、文字列をつないで作る（'AKIA' + '...'）。テストのファイル自体が、
 * CI の全ファイルの確かめ（npm run check:secrets）で引っかからないようにするため。
 */
import { strict as assert } from 'node:assert'
import { describe, it } from 'node:test'
import {
  addedLines,
  isAllowedEmail,
  mask,
  parseDenyWords,
  scanAuthorEmails,
  scanLines,
  scanPaths,
} from '../../scripts/checks/secretRules.ts'

/** 1行だけを調べて、当たったルールの名前の一覧を返す */
function rulesOf(text: string, denyWords: string[] = []): string[] {
  return scanLines([{ where: 'x.ts:1', text }], denyWords).map((f) => f.rule)
}

const AT = '@'

describe('secretRules：止めるもの', () => {
  it('noreply 以外のメールアドレスを止める', () => {
    assert.deepEqual(rulesOf(`連絡先は taro.yamada${AT}gmail.com です`), ['メールアドレス（noreply 以外）'])
  })

  it('家の LAN の IP アドレス（10.x・172.16〜31.x・192.168.x）を止める', () => {
    for (const ip of ['192.' + '168.1.23', '10.' + '0.0.5', '172.' + '20.3.4']) {
      assert.deepEqual(rulesOf(`OLLAMA_URL=http://${ip}:11434`), ['家の LAN の IP アドレス'], ip)
    }
  })

  it('API のキー・トークン・秘密鍵の形を止める', () => {
    const samples: [string, string][] = [
      ['GitHub のトークン', 'gh' + 'p_' + 'a'.repeat(36)],
      ['AWS のアクセスキー', 'AKIA' + 'ABCDEFGHIJKLMNOP'],
      ['Google の API キー', 'AIza' + 'B'.repeat(35)],
      ['Anthropic・OpenAI の API キー', 'sk-' + 'ant-' + 'c'.repeat(30)],
      ['Slack のトークン', 'xox' + 'b-' + '1234567890-abc'],
      ['秘密鍵', '-----BEGIN ' + 'RSA PRIVATE KEY-----'],
    ]
    for (const [rule, value] of samples) assert.ok(rulesOf(`const v = ${value}`).includes(rule), rule)
  })

  it('秘密らしい名前に値を入れている書き方を止める', () => {
    assert.deepEqual(rulesOf(`api_key = "${'q'.repeat(12)}"`), ['秘密らしい名前への値の代入'])
    assert.deepEqual(rulesOf(`"password": "${'w'.repeat(10)}"`), ['秘密らしい名前への値の代入'])
  })

  it('手元の禁止語は、大文字・小文字を区別せずに止める', () => {
    assert.deepEqual(rulesOf('最寄りは Sample駅 です', ['sample駅']), ['手元の禁止語（.git/info/secret-words）'])
  })

  it('.env・鍵のファイル・実際の記録の置き場所は、ファイル名で止める', () => {
    const rules = scanPaths(['.env', 'android/.env.local', 'release.jks', 'key.pem', 'recordings/2027-01-18.csv']).map(
      (f) => f.rule,
    )
    assert.equal(rules.length, 5)
  })

  it('コミットの作者のメールが noreply でなければ止める', () => {
    const findings = scanAuthorEmails([
      { where: '作者', email: `someone${AT}gmail.com` },
      { where: 'コミッター', email: `4105216+oguratakayuki${AT}users.noreply.github.com` },
    ])
    assert.deepEqual(
      findings.map((f) => f.where),
      ['作者'],
    )
  })
})

describe('secretRules：通すもの（ふだんのコミットを止めない）', () => {
  it('noreply のメール・共著者のメール・例示用のドメインは通す', () => {
    for (const email of [
      `4105216+oguratakayuki${AT}users.noreply.github.com`,
      `noreply${AT}anthropic.com`,
      `user${AT}example.com`,
    ]) {
      assert.ok(isAllowedEmail(email), email)
      assert.deepEqual(rulesOf(`Co-Authored-By: X <${email}>`), [], email)
    }
  })

  it('localhost・バージョンの数字・npm のパッケージ名は止めない', () => {
    assert.deepEqual(rulesOf('http://127.0.0.1:5173 と 0.0.0.0'), [])
    assert.deepEqual(rulesOf('"version": "1.10.0.1.2"'), [])
    assert.deepEqual(rulesOf('import type { X } from "@types/node"'), [])
  })

  it('秘密らしい名前でも、値が短い・変数を渡しているだけなら止めない', () => {
    assert.deepEqual(rulesOf('const token = getToken()'), [])
    assert.deepEqual(rulesOf('password: ""'), [])
  })

  it('.env.example は通す', () => {
    assert.deepEqual(scanPaths(['.env.example', 'src/core/env.ts']), [])
  })
})

describe('secretRules：補助の関数', () => {
  it('見つかった値は、先頭4文字だけを残して伏せる（ログから漏らさない）', () => {
    assert.equal(mask('AKIA' + 'ABCDEFGHIJKLMNOP'), 'AKIA…（20文字）')
    assert.equal(mask('abc'), '****')
  })

  it('git diff -U0 から、追加された行と、その行番号を取り出す', () => {
    const diff = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -3,0 +4,2 @@',
      '+const one = 1',
      '+const two = 2',
      '@@ -10 +12 @@',
      '-old',
      '+new',
    ].join('\n')
    assert.deepEqual(addedLines(diff), [
      { where: 'a.ts:4', text: 'const one = 1' },
      { where: 'a.ts:5', text: 'const two = 2' },
      { where: 'a.ts:12', text: 'new' },
    ])
  })

  it('禁止語のファイルは、空の行と # の行を飛ばす', () => {
    assert.deepEqual(parseDenyWords('# 住所など\n\n  博多区サンプル町  \nSample駅\n'), ['博多区サンプル町', 'Sample駅'])
  })
})
