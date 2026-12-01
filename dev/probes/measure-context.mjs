/**
 * Offline size measurement: how many characters the transcript costs at each budget,
 * and how much of the prompt is fixed. No provider calls.
 *
 *   node dev/probes/measure-context.mjs <events.json>
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const host = await import(new URL('../../index.js', import.meta.url).href)
const { transcriptOf, sessionDigest, styleProfile, composePrompt, COMPOSE_RULES, CONTEXT_BUDGET } = host.__test

const file = process.argv[2]
if (!file) {
  console.error('usage: node dev/probes/measure-context.mjs <events.json>')
  process.exit(2)
}
const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
const events = raw.map((entry) => {
  const content = [{ type: 'text', text: String(entry.text ?? '') }]
  return entry.type === 'user/message'
    ? { type: entry.type, data: { content } }
    : { type: entry.type, data: { message: { content } } }
})
const draft = '这个接口返回的是空数组，帮我看下是不是'

const measure = (label, options) => {
  const text = transcriptOf(events, options)
  console.log(`${label.padEnd(28)} chars=${String(text.length).padStart(6)} rows=${text.split('\n').length}`)
  return text
}

console.log(`events=${events.length}`)
console.log(`CONTEXT_BUDGET=${JSON.stringify(CONTEXT_BUDGET)}`)
console.log(`COMPOSE_RULES chars=${COMPOSE_RULES.length}`)
const asText = (value) => (typeof value === 'string' ? value : JSON.stringify(value ?? ''))
console.log(`digest chars=${asText(sessionDigest(events)).length} | style chars=${asText(styleProfile(events)).length}`)
console.log('')

measure('current short 120/2400', { rows: 120, chars: 2400 })
measure('current main 200/3200', { rows: 200, chars: 3200 })
measure('150% 300/4800', { rows: 300, chars: 4800 })
measure('200% 400/6400', { rows: 400, chars: 6400 })
measure('300% 600/9600', { rows: 600, chars: 9600 })
measure('chars-only 200/9600', { rows: 200, chars: 9600 })
measure('rows-only 600/3200', { rows: 600, chars: 3200 })
measure('no budget', { rows: 100000, chars: 10_000_000 })

const prompt = composePrompt({
  draft,
  context: transcriptOf(events, { rows: 200, chars: 3200 }),
  digest: sessionDigest(events),
  style: styleProfile(events),
  assistant: '好，我先把仓库里那个读取函数改成返回完整响应体。',
  settingLanguage: 'zh',
})
console.log('')
console.log(`composePrompt(main) chars=${prompt.length}`)
const fixed = prompt.length - transcriptOf(events, { rows: 200, chars: 3200 }).length - draft.length
console.log(`  of which transcript=${transcriptOf(events, { rows: 200, chars: 3200 }).length}, rest (rules+labels+digest+style+draft)=${fixed}`)
