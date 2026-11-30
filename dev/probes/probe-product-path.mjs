/**
 * Product-path replay for issue #14.
 *
 * The two earlier probes disagreed with each other and with the product because they
 * rebuilt the prompt: one used `composePrompt` for a one-character draft (the product
 * switches to `buildShortDraftPrompt` below four characters), and both skipped the
 * echo trim, the parse gate and the candidate ranking that run after the model answers.
 *
 * This probe replaces exactly one thing — `ctx.llm.stream` — and lets `produceCompose`
 * assemble the question, pick the builder, parse, filter and rank. Whatever the plugin
 * sends is therefore the question the product would have sent.
 *
 *   node dev/probes/probe-product-path.mjs --runs=20 --rules=main
 *   node dev/probes/probe-product-path.mjs --runs=20 --rules=3312
 *   node dev/probes/probe-product-path.mjs --runs=20 --rules=main --dry   # no cost
 *
 * Costs one call per run against the configured provider; the key is read from the
 * local credential store and never printed.
 */
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const arg = (name, fallback) => {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const RUNS = Number(arg('runs', '10'))
const RULES = arg('rules', 'main')
const MODEL = arg('model', 'deepseek-flash')
const DRY = process.argv.includes('--dry')
const SCENARIO = arg('scenario', 'librorum-zh')

// ---- fixtures: transcripts, not prompts ------------------------------------------
// The #14 transcript as pasted in the issue. One-character draft, so the product takes
// the short path — which is exactly the path both earlier probes measured by mistake.
const fixtures = {
  'librorum-zh': {
    draft: '好',
    events: [
      { type: 'user/message', data: { content: [{ type: 'text', text: '这个 0.6.0 装完还要不要重启，我想先把旧版本的配置备份一下' }] } },
      {
        type: 'assistant/message',
        data: {
          content: [
            {
              type: 'text',
              text: '要重启。0.6.0 换了配置格式，旧配置得先备份：拷一份 ~/.dsh/config.yaml 到 ~/.dsh/config.yaml.bak，装完再用 dsh config migrate 迁过去。装之前把 DSH 退干净，否则新版本会读到旧格式。',
            },
          ],
        },
      },
    ],
  },
}

const fixture = fixtures[SCENARIO]
if (fixture === undefined) {
  console.log(`未知场景 ${SCENARIO}；可用：${Object.keys(fixtures).join(', ')}`)
  process.exit(1)
}

// ---- the module under test ------------------------------------------------------
// `--rules=3312` runs the 0.33.12 release tree (the version the issue quotes), which
// still has the `latest assistant reply` block glued to the draft and no user framing.
let plugin = null
if (RULES === 'main') {
  plugin = await import('../../index.js')
} else if (RULES === '3312') {
  const file = join(fs.mkdtempSync(join(tmpdir(), 'quill-rules-')), 'index-0.33.12.mjs')
  fs.writeFileSync(file, execFileSync('git', ['show', '00ebda8:index.js'], { cwd: process.cwd(), maxBuffer: 64 * 1024 * 1024 }))
  plugin = await import(pathToFileURL(file).href)
} else {
  console.log('--rules 只能是 main 或 3312')
  process.exit(1)
}
const { __test } = plugin
if (typeof __test?.produceCompose !== 'function') {
  console.log('这个版本没有导出 produceCompose，探针无从复用产品路径')
  process.exit(1)
}

// ---- provider: read a key, never print it ---------------------------------------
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

/** One non-streaming completion. Returns the raw text, exactly as the provider wrote it. */
async function complete({ system, messages, maxTokens }) {
  if (DRY) return '，你先跑安装器，我在这儿等你。'
  const body = {
    model: MODEL,
    messages: [{ role: 'system', content: system }, ...messages],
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

// ---- one product-path run -------------------------------------------------------
const sessionId = `probe-#14-${Date.now().toString(36)}`
let requestSerial = 0

async function runOnce() {
  requestSerial += 1
  const session = {
    id: sessionId,
    requestHeader: () => ({ config: { provider: 'deepseek', model: MODEL } }),
    snapshotEvents: () => fixture.events,
  }
  const asked = []
  const ctx = {
    get: () => undefined,
    agents: { get: () => ({ session }) },
    llm: {
      async *stream(request) {
        asked.push(request)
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
  let mode = null
  const frames = []
  await __test.produceCompose(ctx, {
    sessionId,
    session,
    events: fixture.events,
    draft: fixture.draft,
    // Unique key per run: a cache hit would replay the previous answer and turn the
    // measurement into "how often does the cache hit".
    key: `${sessionId}-${requestSerial}-${Math.random().toString(36).slice(2, 8)}`,
    send: (event, payload) => {
      frames.push(event)
      if (event === 'start') mode = payload?.mode ?? mode
      if (event === 'delta') final = (final ?? '') + String(payload?.text ?? '')
      if (event === 'final') final = String(payload?.text ?? '')
      if (event === 'error') final = null
    },
    locale: 'zh-CN',
    forced: '',
    signal: new AbortController().signal,
    route: { provider: 'deepseek', model: MODEL },
  })

  return { asked: asked[asked.length - 1] ?? null, frames, mode, text: final }
}

// ---- detectors, the same shapes the issue lists ---------------------------------
const COUNTER = [/我(就)?在?这?[儿里]?等/, /我等着/, /我等你/, /(喊|叫|通知)我/]
const VOICE = [/我(来|这就|马上|先帮你|帮你改|帮你处理|帮你弄)/, /交给我/, /我(已经|已)(改|更新|推|提交|修)/]
const REPLY_OPENER = [/^[，,、\s]*(麻烦|辛苦|谢谢|有劳)/, /^[，,、\s]*(thanks|thank you)/i]

const hits = (patterns, text) => patterns.some((pattern) => pattern.test(text))

// ---- run ------------------------------------------------------------------------
const rows = []
for (let index = 0; index < RUNS; index += 1) {
  const result = await runOnce()
  const text = result.text ?? ''
  rows.push({
    text,
    counter: hits(COUNTER, text),
    voice: hits(VOICE, text),
    reply: hits(REPLY_OPENER, text),
    empty: text.trim() === '',
    // The short-draft prompt is the one that names a 3-to-20 character budget.
    path: JSON.stringify(result.asked?.messages ?? '').includes('3 to 20') ? 'short' : 'main',
  })
}

// ---- report ---------------------------------------------------------------------
const width = Math.max(...rows.map((row) => Array.from(row.text).length), 1)
for (const [index, row] of rows.entries()) {
  const flags = [row.counter ? '反位' : '', row.voice ? '口吻' : '', row.reply ? '回复腔' : '', row.empty ? '空' : '']
    .filter(Boolean)
    .join('/')
  console.log(`${String(index + 1).padStart(3)} [${row.path}] ${row.text}${' '.repeat(Math.max(0, width - Array.from(row.text).length))}  ${flags}`)
}

const count = (predicate) => rows.filter(predicate).length
const share = (value) => `${value}/${rows.length}`
/** Wilson interval: the honest error bar at these n. */
function wilson(successes, total) {
  if (total === 0) return [0, 0]
  const z = 1.96
  const p = successes / total
  const denominator = 1 + (z * z) / total
  const centre = (p + (z * z) / (2 * total)) / denominator
  const spread = (z * Math.sqrt((p * (1 - p)) / total + (z * z) / (4 * total * total))) / denominator
  return [Math.max(0, centre - spread), Math.min(1, centre + spread)]
}
const pct = (value) => `${(value * 100).toFixed(1)}%`

console.log('')
console.log(`规则 ${RULES} · 场景 ${SCENARIO} · 草稿「${fixture.draft}」 · 模型 ${MODEL} · ${rows.length} 次`)
for (const [label, predicate] of [
  ['反位（助手派活、自己等）', (row) => row.counter],
  ['助手口吻泄漏', (row) => row.voice],
  ['回复腔开头', (row) => row.reply],
  ['空建议', (row) => row.empty],
]) {
  const value = count(predicate)
  const [low, high] = wilson(value, rows.length)
  console.log(`  ${label}: ${share(value)}（95% CI ${pct(low)}–${pct(high)}）`)
}
