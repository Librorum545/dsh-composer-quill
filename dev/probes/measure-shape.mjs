// Measure the shape filter before choosing its numbers.
//
// The question is narrow: comparing each real suggestion (61 cases, produced by
// regress.mjs through the product path) to the draft it continues, which
// (length, ratio) cut separates "this is a reply" from "this is a continuation"?
//
// A judge answers the binary question per row; then this sweeps thresholds and
// prints precision/recall for every pair, so the number in the code comes from
// data rather than from the sibling plugin's constants.
//
//   node dev/probes/measure-shape.mjs            # judge + sweep
//   node dev/probes/measure-shape.mjs --dry      # sweep on cached labels only

import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const arg = (name, fallback) => {
  const hit = process.argv.slice(2).find((value) => value.startsWith(`--${name}=`))
  return hit === undefined ? fallback : hit.slice(name.length + 3)
}
const DRY = process.argv.includes('--dry')
const IN_PATH = 'dev/probes/regress-last.json'
const LABEL_PATH = join(process.env.TEMP ?? '.', 'shape-labels.json')
const MODEL = arg('model', 'deepseek-flash')
const WORKERS = Number(arg('workers', '8'))

const remainderOf = (draft, text) => {
  const typed = String(draft ?? '').trim()
  const whole = String(text ?? '').trim()
  if (typed !== '' && whole.startsWith(typed)) return whole.slice(typed.length)
  return whole
}

const rows = JSON.parse(readFileSync(IN_PATH, 'utf8')).rows.filter((row) => row.text !== null && row.text !== undefined)
console.log(`读入 ${rows.length} 条真实输出（草稿 + 建议）`)

// "Is this a reply?" cannot be judged without the line it would be replying to.
// The corpus cases carry the whole transcript; take the last assistant message
// from there (the regress rows only kept the draft and the output).
const corpus = new Map()
for (const line of readFileSync('dev/probes/corpus/production.jsonl', 'utf8').split('\n')) {
  if (line.trim() === '') continue
  const item = JSON.parse(line)
  const said = [...(item.events ?? [])].reverse().find((event) => event?.type === 'assistant/message')
  corpus.set(item.id, String(said?.text ?? '').slice(0, 600))
}
console.log(`语料里带助手最后一句话的 ${[...corpus.values()].filter((value) => value !== '').length} 条`)

async function credentials() {
  if (process.env.DEEPSEEK_API_KEY) return process.env.DEEPSEEK_API_KEY
  const file = process.env.DSH_QUILL_CREDENTIALS ?? join(homedir(), '.dsh', '.credentials.yaml')
  if (!existsSync(file)) return null
  const text = readFileSync(file, 'utf8')
  for (const match of text.matchAll(/sk-[A-Za-z0-9]{16,}/g)) {
    const probe = await fetch('https://api.deepseek.com/v1/models', { headers: { authorization: `Bearer ${match[0]}` } })
    if (probe.ok) return match[0]
  }
  return null
}

const SYSTEM = [
  'You label one candidate suggestion in a chat where the USER is typing a message to an assistant.',
  'The suggestion is what the plugin would append to the draft, so it must read as the user continuing their own message.',
  'Answer one question: is it instead a REPLY to the assistant - answering its question, agreeing with or commenting on what it said, thanking it, or offering to do work?',
  'A continuation may introduce new instructions, add constraints, or ask the assistant for something. Those are NOT replies.',
  'Reply with JSON only: {"reply": true|false, "why": "<one short clause>"}.',
].join('\n')

async function label(key, row, index) {
  const suggestion = remainderOf(row.draft, row.text)
  const body = {
    model: MODEL,
    temperature: 0,
    // 120 tokens was not enough: one answer came back empty (the model spent the
    // budget before writing JSON), and JSON.parse threw on the empty string.
    max_tokens: 512,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: [
          `Assistant's last message: ${JSON.stringify(corpus.get(row.id) ?? '')}`,
          `Draft the user has typed: ${JSON.stringify(row.draft)}`,
          `Suggestion appended after the draft: ${JSON.stringify(suggestion)}`,
        ].join('\n'),
      },
    ],
  }
  const text = await call(key, body)
  const match = /\{[\s\S]*\}/.exec(text)
  if (match === null) {
    process.stdout.write(`\r标注 ${index + 1}/${rows.length} (无 JSON，按未标注计)`)
    return { reply: false, why: 'unlabeled' }
  }
  const parsed = JSON.parse(match[0])
  process.stdout.write(`\r标注 ${index + 1}/${rows.length}`)
  return { reply: parsed.reply === true, why: String(parsed.why ?? '').slice(0, 60) }
}

async function call(key, body) {
  const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`judge HTTP ${response.status}`)
  const payload = await response.json()
  return payload?.choices?.[0]?.message?.content ?? ''
}

let labels
if (DRY) {
  labels = JSON.parse(readFileSync(LABEL_PATH, 'utf8'))
  console.log(`\n用缓存标签 ${labels.length} 条`)
} else {
  const key = await credentials()
  if (key === null) throw new Error('没有可用的 key')
  labels = []
  for (let start = 0; start < rows.length; start += WORKERS) {
    const slice = rows.slice(start, start + WORKERS)
    const done = await Promise.all(slice.map((row, offset) => label(key, row, start + offset)))
    labels.push(...done)
  }
  writeFileSync(LABEL_PATH, JSON.stringify(labels, null, 1))
  console.log('')
}

// ---- sweep ----------------------------------------------------------------------
const scored = rows.map((row, index) => {
  const suggestion = remainderOf(row.draft, row.text)
  const draftChars = String(row.draft ?? '').trim().length
  const chars = Array.from(suggestion.trim()).length
  return { row, chars, draftChars, ratio: draftChars === 0 ? Infinity : chars / draftChars, label: labels[index] }
})

const replies = scored.filter((item) => item.label.reply)
console.log(`被判为「回复」的 ${replies.length}/${scored.length} 条（${((replies.length / scored.length) * 100).toFixed(1)}%）`)
for (const item of replies) {
  console.log(`  ${String(item.chars).padStart(3)} 字 / 草稿 ${String(item.draftChars).padStart(3)} 字 (×${item.ratio.toFixed(1)}) ${item.label.why}`)
}

const conts = scored.filter((item) => !item.label.reply)
const pct = (value) => `${(value * 100).toFixed(1)}%`
console.log('\n阈值扫描（min 字 / 倍数）——精确率 = 抓到的里面真的是回复的比例，误伤 = 好建议被丢的比例')
console.log('min  k     抓到  精确率  误伤   漏')
for (const min of [30, 40, 50, 60, 80, 100]) {
  for (const k of [2, 2.5, 3, 4]) {
    const hit = scored.filter((item) => item.chars >= min && item.ratio > k)
    const truePos = hit.filter((item) => item.label.reply).length
    const falsePos = hit.length - truePos
    const missed = replies.length - truePos
    const precision = hit.length === 0 ? 0 : truePos / hit.length
    const harm = conts.length === 0 ? 0 : falsePos / conts.length
    console.log(
      `${String(min).padStart(3)}  ${String(k).padEnd(4)} ${String(hit.length).padStart(4)}  ${pct(precision).padStart(6)}  ${pct(harm).padStart(6)}  ${String(missed).padStart(3)}`,
    )
  }
}

console.log('\n候选阈值 min=40 k=3 命中的行（要看它们像不像「回复」）：')
for (const item of scored.filter((entry) => entry.chars >= 40 && entry.ratio > 3)) {
  const text = String(item.row.text ?? '').replace(/\s+/g, ' ')
  console.log(`  ${String(item.chars).padStart(3)}字 ×${item.ratio.toFixed(1)}  ${text.slice(0, 90)}`)
}
