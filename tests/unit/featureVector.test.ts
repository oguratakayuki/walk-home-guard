/**
 * 特徴量のまとまり（src/core/featureVector.ts の FEATURE_GROUPS）のテスト。
 *
 * [このファイルが担保すること]（Issue #113・#120）
 * - Lv.2 の「動き」に使うまとまり（motionWithoutTilt）に、傾きの変化が入っていない
 *   （スマホを手に取る・出し入れすると、傾きだけが大きく外れるため）
 * - Lv.2 の「音」に使うまとまり（audioLoud）は、音の大きさと急な変化だけ
 *   （スマホをポケットから出すと、高い音の割合だけが大きく外れるため）
 * - 全部のまとまり（audio・motion）は、解析ビューで見比べるために、すべての特徴量を持つ
 *
 * 単体テスト：まとまりの番号を、特徴量の名前に直して比べる。名前で比べるのは、特徴量の順が変わっても読めるようにするため。
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { AUDIO_LOUD, FEATURE_GROUPS, FEATURE_NAMES, MOTION_WITHOUT_TILT } from '../../src/core/featureVector.ts'

/** まとまりの名前から、入っている特徴量の名前を返す */
function namesOf(group: string): string[] {
  const found = FEATURE_GROUPS.find((g) => g.name === group)
  assert.ok(found, `${group} がない`)
  return found.indices.map((i) => FEATURE_NAMES[i])
}

describe('FEATURE_GROUPS：音と動きのまとまり', () => {
  it('全部のまとまりは、音 4つ・動き 5つ', () => {
    assert.deepEqual(namesOf('audio'), ['snrDb', 'centroidHz', 'highRatio', 'fluxDb'])
    assert.deepEqual(namesOf('motion'), ['accelStd', 'jerkMax', 'stepHz', 'gyroMean', 'pitchChangeDeg'])
  })

  it('Lv.2 の動きのまとまりには、傾きの変化が入らない（#113）', () => {
    assert.deepEqual(namesOf(MOTION_WITHOUT_TILT), ['accelStd', 'jerkMax', 'stepHz', 'gyroMean'])
  })

  it('Lv.2 の音のまとまりは、音の大きさと急な変化だけ。高い音の割合は入らない（#120）', () => {
    assert.deepEqual(namesOf(AUDIO_LOUD), ['snrDb', 'fluxDb'])
  })
})
