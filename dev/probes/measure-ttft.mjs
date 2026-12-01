/**
 * Time-to-first-token at three prompt sizes, streamed, so the number is the wait a
 * user actually feels. Three calls total.
 *
 *   node dev/probes/measure-ttft.mjs <events.json>
 */
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const host = await import(new URL('../../index.js', import.meta.url).href)
const { transcriptOf, sessionDigest, styleProfile, composePrompt, COMPOSE_RULES } = host.__test

const file = process.argv[2]
const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
const events = raw.map((entry) => {
  const content = [{ type: 'text', text: String(entry.text ?? '') }]
  return entry.type === 'user/message'
    ? { type: entry.type, data: { content } }
    : { type: entry.type, data: { message: { content } } }
})
const nonce = ` #${Date.now().toString(36)}`
const keyFile = join(homedir(), '.dsh', '.credentials.yaml')
const keys = [...fs.readFileSync(keyFile, 'utf8').matchAll(/sk-[A-Za-z0-9]{10,}/g)].map((hit) => hit[0])

for (const budget of [3200, 9600, 38400]) {
  const prompt = composePrompt({
    draft: '这个接口返回的是空数组，帮我看下是不是' + nonce,
    context: transcriptOf(events, { rows: 400, chars: budget }),
    digest: sessionDigest(events),
    style: styleProfile(events),
    assistant: '好，我先把仓库里那个读取函数改成返回完整响应体。',
    settingLanguage: 'zh',
  })
  const started = Date.now()
  const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${keys[0]}`, accept: 'text/event-stream' },
    body: JSON.stringify({
      model: 'deepseek-flash',
      max_tokens: 24,
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: 'system', content: COMPOSE_RULES },
        { role: 'user', content: prompt },
      ],
    }),
  })
  let first = 0
  let firstByte = 0
  let usage = null
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  while (true) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += decoder.decode(value, { stream: true })
    if (firstByte === 0) firstByte = Date.now() - started
    if (first === 0 && /"delta":\{[^}]*"content":"[^"]/.test(buffer)) first = Date.now() - started
    const hit = buffer.match(/"usage":\{[^}]*\}/)
    if (hit) usage = hit[0]
  }
  console.log(JSON.stringify({
    budgetChars: budget,
    promptChars: prompt.length + COMPOSE_RULES.length,
    firstByteMs: firstByte,
    ttftMs: first,
    totalMs: Date.now() - started,
    usage,
  }))
}
