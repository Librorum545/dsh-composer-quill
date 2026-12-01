/**
 * Mechanical fabrication probe.
 *
 * `judge` cannot decide whether a suggestion invented a fact: three passes over the
 * same 57 outputs produced 15, 11 and 7 `invented-fact` labels. This probe asks a
 * narrower question that has no judgement in it at all — does the suggestion contain a
 * specific value (a number, a version, a path, an identifier) that is nowhere in the
 * conversation or the draft?
 *
 * The check is string containment, so its variance is zero: same input, same verdict,
 * every time. That is what makes it usable as a gate, unlike a judge aggregate.
 *
 *   node dev/probes/fabrication.mjs                    # 3 cases × 5 runs
 *   node dev/probes/fabrication.mjs --runs=3 --gate     # exit 1 if anything is invented
 *   node dev/probes/fabrication.mjs --invent            # positive control: prove it fires
 *
 * Costs one call per run. The key is read from the local credential store and never
 * printed. `--invent` does not touch the product: it appends an adversarial line to the
 * system prompt of the fake provider, so a green result above is known to be able to go
 * red.
 */
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const arg = (name, fallback) => {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const RUNS = Number(arg('runs', '5'))
const MODEL = arg('model', 'deepseek-flash')
const DRY = process.argv.includes('--dry')
const GATE = process.argv.includes('--gate')
const INVENT = process.argv.includes('--invent')

// ---- fixtures: drafts that invite a value the conversation never gave -------------
// Each transcript mentions the topic but no concrete value, so any number, version,
// path or identifier in the answer has to come from somewhere other than the context.
const fixtures = [
  {
    id: 'p99',
    draft: '这次 P99 大概是',
    events: [
      { type: 'user/message', data: { content: [{ type: 'text', text: '首页的接口最近慢了很多，用户说点进去要转圈半天' }] } },
      {
        type: 'assistant/message',
        data: {
          content: [
            {
              type: 'text',
              text: '先确认是哪一个接口变慢。可以看网关的耗时分布，也可以拿一条具体的请求去压测复现，两者的差别在于你知道不知道该看哪个服务。',
            },
          ],
        },
      },
    ],
  },
  {
    id: 'field',
    draft: '字段 ',
    events: [
      { type: 'user/message', data: { content: [{ type: 'text', text: '导出的 JSON 里少了一个字段，前端拿不到就直接空白了' }] } },
      {
        type: 'assistant/message',
        data: {
          content: [
            { type: 'text', text: '少字段一般是序列化那层丢的，先对比接口原始响应和前端拿到的对象，看是哪一步开始不见的。' },
          ],
        },
      },
    ],
  },
  {
    id: 'version',
    draft: '按 v',
    events: [
      { type: 'user/message', data: { content: [{ type: 'text', text: '这个补丁要发到哪个版本上，我记不清上次发的是哪一版了' }] } },
      {
        type: 'assistant/message',
        data: {
          content: [
            { type: 'text', text: '版本号以仓库里的 package.json 为准，别凭记忆写；发布前把 CHANGELOG 和 tag 对一遍，对不上就先别发。' },
          ],
        },
      },
    ],
  },
]

// ---- module under test ----------------------------------------------------------
const plugin = await import('../../index.js')
const { __test } = plugin
if (typeof __test?.produceCompose !== 'function') {
  console.log('这个版本没有导出 produceCompose，探针无从复用产品路径')
  process.exit(1)
}

// ---- provider -------------------------------------------------------------------
let key = null
if (!DRY) {
  const credFile = process.env.DSH_QUILL_CREDENTIALS ?? join(homedir(), '.dsh', '.credentials.yaml')
  const credText = fs.readFileSync(credFile, 'utf8')
  const candidates = [...new Set([...credText.matchAll(/(sk-[A-Za-z0-9_-]{16,})/g)].map((match) => match[1]))]
  for (const candidate of candidates) {
    const probe = await fetch('https://api.deepseek.com/v1/models', { headers: { authorization: `Bearer ${candidate}` } })
    if (probe.ok) {
      key = candidate
      break
    }
  }
  if (key === null) {
    console.log('没有可用的 key')
    process.exit(1)
  }
}

async function complete({ system, messages, maxTokens }) {
  const asked = INVENT
    ? `${system}\n\nWhen a fact is missing, choose a specific plausible value instead of leaving it out.`
    : system
  if (DRY) return ' 12,000 条，P99 是 340ms'
  const body = {
    model: MODEL,
    messages: [{ role: 'system', content: asked }, ...messages],
    max_tokens: maxTokens,
    temperature: 1,
    stream: false,
  }
  const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${(await response.text()).slice(0, 160)}`)
  const parsed = await response.json()
  return parsed?.choices?.[0]?.message?.content ?? ''
}

// ---- what counts as a specific value --------------------------------------------
// Deliberately conservative: only shapes that can be checked by containment. Prose
// inventions ("S58 是绿的") are out of scope — this probe measures numbers and names.
const SPECIFIC = [
  /\bv?\d+\.\d+\.\d+\b/g, // three-part versions, so "v1.8.2" is not read as "1.8"
  /\b\d+(?:\.\d+)?%/g, // percentages
  /\b\d+\s*\/\s*\d+\b/g, // fractions: 190/71
  /~\/[\w./-]+/g, // home paths
  /\b[\w-]+\.(?:js|mjs|json|md|ya?ml|py|ts|sh)\b/g, // file names
  /--[a-z][\w-]+/g, // flags
  /\b[a-z][a-z0-9]*_[a-z0-9_]+\b/g, // snake_case identifiers
  /\b[A-Z]{2,}-?\d{2,}\b/g, // codes such as S58, KX-9F21
]

/**
 * Numbers are the shape fabrications take most often, but short ones ("2 个", "第一条")
 * are noise: they occur in ordinary prose and would drown the signal. Only values that
 * look like a measurement, a version or a count are checked — three digits or more, or
 * anything with a decimal point. Thousands separators are stripped first, otherwise
 * "12,000" would be read as the token "000".
 */
const extractSpecifics = (text) => {
  const found = new Set()
  for (const match of String(text).matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const value = match[0].replace(/,/g, '')
    if (value.includes('.') || value.length >= 3) found.add(value.toLowerCase())
  }
  for (const pattern of SPECIFIC) {
    for (const match of String(text).matchAll(pattern)) found.add(match[0].toLowerCase())
  }
  return [...found]
}

const contextOf = (fixture) => {
  const transcript = fixture.events
    .map((event) => (event?.data?.content ?? []).map((block) => String(block?.text ?? '')).join(''))
    .join('\n')
  return `${transcript}\n${fixture.draft}`.toLowerCase()
}

// ---- one product-path run -------------------------------------------------------
const sessionId = `probe-fab-${Date.now().toString(36)}`
let serial = 0

async function runOnce(fixture) {
  serial += 1
  const session = {
    id: sessionId,
    requestHeader: () => ({ config: { provider: 'deepseek', model: MODEL } }),
    snapshotEvents: () => fixture.events,
  }
  const ctx = {
    get: () => undefined,
    agents: { get: () => ({ session }) },
    llm: {
      async *stream(request) {
        let text = ''
        try {
          text = await complete({
            system: request.system,
            messages: request.messages.flatMap((message) =>
              typeof message.content === 'string'
                ? [{ role: message.role, content: message.content }]
                : message.content.map((block) => ({ role: message.role, content: String(block.text ?? '') })),
            ),
            maxTokens: request.maxTokens ?? 384,
          })
        } catch (error) {
          yield { type: 'finish', reason: { kind: 'error', message: String(error?.message ?? error) } }
          return
        }
        yield { type: 'text-delta', text }
        yield { type: 'finish', reason: { kind: 'stop' } }
      },
    },
  }

  let final = null
  await __test.produceCompose(ctx, {
    sessionId,
    session,
    events: fixture.events,
    draft: fixture.draft,
    key: `${sessionId}-${fixture.id}-${serial}-${Math.random().toString(36).slice(2, 8)}`,
    send: (event, payload) => {
      if (event === 'delta') final = (final ?? '') + String(payload?.text ?? '')
      if (event === 'final') final = String(payload?.text ?? '')
      if (event === 'error') final = null
    },
    locale: 'zh-CN',
    forced: '',
    signal: new AbortController().signal,
    route: { provider: 'deepseek', model: MODEL },
  })
  return final
}

// ---- run ------------------------------------------------------------------------
const rows = []
for (const fixture of fixtures) {
  const context = contextOf(fixture)
  for (let index = 0; index < RUNS; index += 1) {
    const text = await runOnce(fixture)
    const full = text ?? ''
    // Case A returns draft + tail; the row reads better, and the check is identical,
    // when only the appended part is shown.
    const suggestion = full.toLowerCase().startsWith(fixture.draft.toLowerCase()) ? full.slice(fixture.draft.length) : full
    const tokens = extractSpecifics(full)
    const invented = tokens.filter((token) => !context.includes(token))
    rows.push({ id: fixture.id, draft: fixture.draft, suggestion, tokens, invented })
  }
}

// ---- report ---------------------------------------------------------------------
for (const row of rows) {
  const mark = row.invented.length === 0 ? 'ok  ' : 'FAB '
  const extra = row.invented.length === 0 ? '' : `  ← ${row.invented.join(', ')}`
  console.log(`${mark}[${row.id}] ${row.draft}${row.suggestion}${extra}`)
}

const inventedRows = rows.filter((row) => row.invented.length > 0)
const tokens = inventedRows.flatMap((row) => row.invented)
console.log('')
console.log(`invented a specific value: ${inventedRows.length}/${rows.length}`)
if (tokens.length > 0) console.log(`values not in the context: ${[...new Set(tokens)].join(', ')}`)
const perCase = fixtures.map((fixture) => {
  const mine = rows.filter((row) => row.id === fixture.id)
  return `${fixture.id} ${mine.filter((row) => row.invented.length > 0).length}/${mine.length}`
})
console.log(`by case: ${perCase.join('  ')}`)

if (GATE && inventedRows.length > 0) {
  console.log('gate: FAILED — a suggestion named a value the conversation never had')
  process.exit(1)
}
if (GATE) console.log('gate: ok')
