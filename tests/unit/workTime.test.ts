/**
 * 作業時間の計算（scripts/pm/workTime.ts、#75）の単体テスト。
 *
 * 何を：会話の記録の時刻から、AI の作業時間・PM の対応時間・リードタイムを、決めた定義どおりに求めること。
 *       - PM の発言から、Claude の最後の返答までが AI の作業時間
 *       - Claude の最後の返答から、PM の次の発言までが PM の対応時間。30分を超える間は 30分で切って数える（#85 案 A）
 *       - 「人なら」は、AI の作業時間 × 係数（#85 案 D）
 *       - 会話の記録の行のうち、PM が打った発言と Claude の返答だけを数える（ツールの結果・hook の知らせは数えない）
 * 何のために：ボードの「実績(h)」「AI の作業時間(h)」を、記事・見積もりの較正の元データにするため。
 *            定義がぶれると、Issue どうしで比べられなくなる。
 * 何を担保するか：record-work-time.ts がボードに入れる値は、この計算で決まる。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { HUMAN_PER_AI, parseTranscriptLine, summarizeWorkTime, type TranscriptEvent, toHours, toHumanHours } from '../../scripts/pm/workTime.ts'

/** 分をミリ秒にする（テストの時刻を「着手から何分」で書くため） */
const min = (m: number) => m * 60 * 1000
const human = (m: number): TranscriptEvent => ({ t: min(m), kind: 'human' })
const ai = (m: number): TranscriptEvent => ({ t: min(m), kind: 'assistant' })

describe('summarizeWorkTime：AI の作業時間・PM の対応時間・リードタイム', () => {
  it('発言 → 返答 → 確認 → 「OK」→ マージ を、それぞれの時間に分ける', () => {
    // 0分：着手の依頼 → 11分まで AI が作業 → 28分に PM が返信（確認 17分）→ 30分まで AI → 40分にマージ
    const events = [human(0), ai(1), ai(11), human(28), ai(30)]
    const time = summarizeWorkTime(events, 0, min(40))
    assert.equal(time.aiMs, min(11) + min(2))
    assert.equal(time.pmMs, min(17))
    assert.equal(time.leadMs, min(40))
    assert.equal(time.cappedGaps, 0)
  })

  it('30分を超える間は、30分で切って PM の対応時間に数える（回数も数える）', () => {
    // #58 では、PR と ADR を GitHub で 66分読んだ間が「離席」になり、実績が 0h になった（#85）
    const events = [human(0), ai(10), human(10 + 66), ai(80)]
    const time = summarizeWorkTime(events, 0, min(90))
    assert.equal(time.pmMs, min(30))
    assert.equal(time.cappedGaps, 1)
    assert.equal(time.aiMs, min(10) + min(4))
  })

  it('ちょうど 30分は数える（境目は「以下」）', () => {
    const time = summarizeWorkTime([human(0), ai(5), human(35)], 0, min(40))
    assert.equal(time.pmMs, min(30))
  })

  it('着手より前・マージより後の記録は数えない（前の Issue・次の Issue の会話）', () => {
    const events = [human(-20), ai(-10), human(0), ai(5), human(100), ai(110)]
    const time = summarizeWorkTime(events, 0, min(50))
    assert.equal(time.aiMs, min(5))
    assert.equal(time.pmMs, 0)
  })

  it('記録の順が前後していても（複数のセッションを混ぜたとき）、時刻の順に並べて求める', () => {
    const shuffled = [ai(11), human(28), human(0), ai(30), ai(1)]
    assert.deepEqual(summarizeWorkTime(shuffled, 0, min(40)), summarizeWorkTime([human(0), ai(1), ai(11), human(28), ai(30)], 0, min(40)))
  })

  it('着手のコメントが依頼の発言より後でも、着手から最初の返答の終わりまでを AI の作業時間に数える（#77）', () => {
    // -1分：PM の依頼 → 0分：着手のコメント → 10分まで AI が作業 → 12分に PM が「OK」→ 13分まで AI → 15分にマージ
    const events = [human(-1), ai(-0.5), ai(10), human(12), ai(13)]
    const time = summarizeWorkTime(events, 0, min(15))
    assert.equal(time.aiMs, min(10) + min(1))
    assert.equal(time.pmMs, min(2))
  })

  it('返答がまだない発言は、AI の作業時間に数えない', () => {
    const time = summarizeWorkTime([human(0), ai(5), human(10)], 0, min(10))
    assert.equal(time.aiMs, min(5))
    assert.equal(time.pmMs, min(5))
  })
})

describe('parseTranscriptLine：会話の記録の1行を読む', () => {
  const line = (entry: object) => JSON.stringify({ timestamp: '2026-12-20T07:19:39.561Z', ...entry })

  it('PM が打った発言（turnOrigin が human）は human', () => {
    assert.deepEqual(parseTranscriptLine(line({ type: 'user', turnOrigin: 'human' })), { t: Date.parse('2026-12-20T07:19:39.561Z'), kind: 'human' })
  })

  it('Claude の返答は assistant', () => {
    assert.equal(parseTranscriptLine(line({ type: 'assistant' }))?.kind, 'assistant')
  })

  it('ツールの結果・スキルの読み込み・hook の知らせ（turnOrigin がない user）は数えない', () => {
    assert.equal(parseTranscriptLine(line({ type: 'user', isMeta: true })), null)
    assert.equal(parseTranscriptLine(line({ type: 'user', rowSource: 'hook' })), null)
  })

  it('サブエージェントの記録・時刻のない行・壊れた行は数えない', () => {
    assert.equal(parseTranscriptLine(line({ type: 'assistant', isSidechain: true })), null)
    assert.equal(parseTranscriptLine(JSON.stringify({ type: 'assistant' })), null)
    assert.equal(parseTranscriptLine('{"type": "assis'), null)
  })
})

describe('toHours：時間に直す', () => {
  it('小数2桁に丸める（11分 → 0.18h）', () => {
    assert.equal(toHours(min(11)), 0.18)
  })
})

describe('toHumanHours：AI の作業時間を「人なら」に直す（#85 案 D）', () => {
  it('AI の時間 × 係数を、小数1桁に丸める（15分 × 24 → 6h）', () => {
    // 係数は、過去 11件の「人なら ÷ AI の作業時間」の中央値（workTime.ts の HUMAN_PER_AI）
    assert.equal(HUMAN_PER_AI, 24)
    assert.equal(toHumanHours(min(15)), 6)
    assert.equal(toHumanHours(min(7)), 2.8)
  })

  it('係数を渡せば、その値で直す（係数を見直したときに、過去の Issue を入れ直すため）', () => {
    assert.equal(toHumanHours(min(15), 10), 2.5)
  })
})
