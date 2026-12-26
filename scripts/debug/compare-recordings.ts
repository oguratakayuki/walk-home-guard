/**
 * 【開発用】アプリからは呼ばれず、アプリにも入らない。判定を変える前後に、開発者が Mac のターミナルで動かして数字を見るための道具。
 *
 * 実機の記録を今の判定で流し、Lv.2・Lv.1 以上の回数・秒数・区間と、ラベルごとの内訳を出す（#115）。
 * オプションを渡すと、今の判定とオプションを変えた判定の両方を流し、差を（今 n秒）と並べる。
 *
 * 使い方（説明は docs/02-data-flow.md の「録音ファイルの形式」→「記録で判定を比べる」）
 *   node scripts/debug/compare-recordings.ts                         temp-data/ の記録をすべて流す
 *   node scripts/debug/compare-recordings.ts <ディレクトリ> ...       指定したディレクトリの記録だけ流す
 *   node scripts/debug/compare-recordings.ts --opts '<JSON>' ...     DetectionPipeline のオプションを変えて比べる
 *     例：--opts '{"anomaly":{"learnDelaySec":15}}'
 *
 * - 記録は、同じ「日付_時刻」で始まるファイルの組（motion.csv・audio-features.csv・speed.csv・labels.csv・handling.csv）
 * - handling.csv がない記録（#103 より前）は、ラベルのボタンの時刻から近似する（recordingSummary.ts）
 * - 音も動きもない記録（motion.csv がないもの）は、飛ばして、そう出す
 *
 * 記録の中身は出力に数字で出すだけで、どこにも書かない・送らない。temp-data/ はコミットしない（.gitignore）。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { DetectionPipeline, type PipelineOptions } from '../../src/core/pipeline.ts'
import { detect } from '../../src/sensors/detect.ts'
import { PlaybackSource } from '../../src/sensors/PlaybackSource.ts'
import { loadRecording, type RecordingFiles } from '../../src/sensors/recordingFiles.ts'
import type { Recording } from '../../src/sensors/SensorSource.ts'
import { approximateHandling, formatSummary, type LevelTick, type RecordingSummary, summarize } from './recordingSummary.ts'

const DEFAULT_DIR = 'temp-data'
/** 記録のファイル名の先頭（例：2026-12-26_1345_motion.csv の 2026-12-26_1345） */
const PREFIX = /^(\d{4}-\d{2}-\d{2}_\d{4})_/

/** 引数を、オプションの JSON とディレクトリに分ける */
function parseArgs(argv: readonly string[]): { opts: PipelineOptions | null; dirs: string[] } {
  const dirs: string[] = []
  let opts: PipelineOptions | null = null
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--opts') {
      opts = JSON.parse(argv[i + 1] ?? '{}') as PipelineOptions
      i += 1
    } else {
      dirs.push(argv[i])
    }
  }
  return { opts, dirs }
}

/** ディレクトリ（と、その1つ下）にある記録の組。キーは「ディレクトリ/日付_時刻」 */
function findRecordings(dirs: readonly string[]): Map<string, { dir: string; prefix: string }> {
  const found = new Map<string, { dir: string; prefix: string }>()
  const scan = (dir: string, depth: number) => {
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) {
        if (depth > 0) scan(path, depth - 1)
        continue
      }
      const prefix = PREFIX.exec(name)?.[1]
      if (prefix) found.set(`${basename(dir)}/${prefix}`, { dir, prefix })
    }
  }
  for (const dir of dirs) scan(dir, 1)
  return found
}

/** 記録の組を読み込む。ないファイルは渡さない（loadRecording が、ないものとして扱う） */
function readRecording(dir: string, prefix: string): Recording | null {
  const read = (kind: string) => {
    const path = join(dir, `${prefix}_${kind}`)
    return existsSync(path) ? readFileSync(path, 'utf8') : undefined
  }
  const motionCsv = read('motion.csv')
  if (motionCsv === undefined) return null
  const files: RecordingFiles = {
    motionCsv,
    audioFeaturesCsv: read('audio-features.csv'),
    speedCsv: read('speed.csv'),
    labelsCsv: read('labels.csv'),
    handlingCsv: read('handling.csv'),
  }
  const recording = loadRecording(files)
  return recording.handling ? recording : { ...recording, handling: approximateHandling(recording.labels, recording.durationSec) }
}

/** 記録を、待たずに一気に流して、0.5秒ごとのレベルを集める */
async function run(recording: Recording, opts: PipelineOptions): Promise<LevelTick[]> {
  const ticks: LevelTick[] = []
  const pipeline = new DetectionPipeline(recording.sampleRate, opts)
  await detect(new PlaybackSource('compare', recording, { speed: Infinity }), pipeline, (tick) => {
    ticks.push({ t: tick.t, level: tick.alert.level })
  })
  return ticks
}

const { opts, dirs } = parseArgs(process.argv.slice(2))
const recordings = findRecordings(dirs.length > 0 ? dirs : [DEFAULT_DIR])
if (recordings.size === 0) {
  console.error(`記録が見つからない：${dirs.join(' ') || DEFAULT_DIR}`)
  process.exit(1)
}
if (opts) console.log(`オプション：${JSON.stringify(opts)}（括弧の中は、今の判定の値）\n`)
for (const [name, { dir, prefix }] of recordings) {
  const recording = readRecording(dir, prefix)
  if (!recording) {
    console.log(`■ ${name}　motion.csv がないので飛ばす\n`)
    continue
  }
  const now: RecordingSummary = summarize(await run(recording, {}), recording.labels)
  const lines = opts ? formatSummary(name, summarize(await run(recording, opts), recording.labels), now) : formatSummary(name, now)
  console.log(`${lines.join('\n')}\n`)
}
