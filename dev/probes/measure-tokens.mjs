/**
 * Token calibration: send the real prompt shape once and read `usage.prompt_tokens`,
 * so char counts can be turned into tokens without guessing a ratio.
 *
 *   node dev/probes/measure-tokens.mjs <events.json> <chars-budget>
 */
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const host = await import(new URL('../../index.js', import.meta.url).href)
const { transcriptOf, sessionDigest, styleProfile, composePrompt, COMPOSE_RULES } = host.__test

const file = process.argv[2]
const chars = Number(process.argv[3] ?? '3200')
const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
const events = raw.map((entry) => {
  const content = [{ type: 'text', text: String(entry.text ?? '') }]
  return entry.type === 'user/message'
    ? { type: entry.type, data: { content } }
    : { type: entry.type, data: { message: { content } } }
})

const prompt = composePrompt({
  draft: '这个接口返回的是空数组，帮我看下是不是',
  context: transcriptOf(events, { rows: 200, chars }),
  digest: sessionDigest(events),
  style: styleProfile(events),
  assistant: '好，我先把仓库里那个读取函数改成返回完整响应体。',
  settingLanguage: 'zh',
})

const keyFile = join(homedir(), '.dsh', '.credentials.yaml')
const text = fs.readFileSync(keyFile, 'utf8')
const keys = [...text.matchAll(/sk-[A-Za-z0-9]{10,}/g)].map((hit) => hit[0])
if (keys.length === 0) {
  console.error('no key found')
  process.exit(2)
}

const started = Date.now()
const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${keys[0]}` },
  body: JSON.stringify({
    model: 'deepseek-flash',
    max_tokens: 1,
    messages: [
      { role: 'system', content: COMPOSE_RULES },
      { role: 'user', content: prompt },
    ],
  }),
})
const payload = await response.json()
console.log(JSON.stringify({
  budgetChars: chars,
  promptChars: prompt.length,
  systemChars: COMPOSE_RULES.length,
  totalChars: prompt.length + COMPOSE_RULES.length,
  status: response.status,
  usage: payload.usage ?? payload,
  ms: Date.now() - started,
}, null, 1))
