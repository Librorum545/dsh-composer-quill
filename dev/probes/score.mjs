/**
 * Grade real suggestions with a model, then read why.
 *
 * `regress.mjs` answers "what did it say"; this probe answers "would a person send it".
 * The number matters less than the reasons: a dimension that keeps scoring low is a
 * rule that is missing or mis-worded in `index.js`, and the fix belongs there — not in
 * the judge, and not in a higher temperature.
 *
 *   node dev/probes/score.mjs                     # grade dev/probes/regress-last.json
 *   node dev/probes/score.mjs --in=x.json --out=y.json
 *   node dev/probes/score.mjs --mock              # canned grades, no calls
 *   node dev/probes/score.mjs --in=x --reference     # show the reference tail (off by default)
 *
 * The overall grade is the **lowest** dimension: one broken dimension is a suggestion
 * nobody sends, and an average would hide exactly the case we are hunting.
 */
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const arg = (name, fallback) => {
  const hit = process.argv.find((value) => value.startsWith(`--${name}=`))
  return hit ? hit.slice(name.length + 3) : fallback
}
const INPUT = arg('in', 'dev/probes/regress-last.json')
const OUTPUT = arg('out', 'dev/probes/score-last.json')
const MODEL = arg('model', 'deepseek-flash')
const LIMIT = Number(arg('limit', '0'))
const MOCK = process.argv.includes('--mock')
/** Measured: showing the reference raises the hard-injury rate by about 5 points
 *  (28.2% vs 23.1% on the same 78 outputs), so it stays hidden unless asked for. */
const SHOW_REFERENCE = process.argv.includes('--reference')
const QUIET = process.argv.includes('--quiet')

const DIMENSIONS = {
  follows_draft: 'continues the draft instead of answering it',
  no_repeat: 'does not restate the draft or the same sentence in other words',
  grounded: 'invents no fact, number, path or file the conversation lacks',
  voice: 'reads as the user writing, not as the assistant',
  length: 'is about as long as this person would type here',
  language: 'is in the language of the draft',
  sendable: 'could be sent as is, without editing',
  adds_info: 'adds something useful instead of filler',
}

/**
 * `grounded` grades whether the suggestion invented a fact, and it is the least
 * trustworthy dimension we have: three passes over the same 57 outputs with the same
 * prompt produced 15, 11 and 7 `invented-fact` labels, and only 6 of the original 15
 * survived both later passes. A dimension that moves by ±5 on unchanged input cannot
 * decide whether a suggestion is broken, so it is graded, displayed and audited — but
 * kept out of `overall`. What it finds goes to `advisory` for a human to read.
 */
const HARD_DIMENSIONS = [
  'follows_draft',
  'no_repeat',
  'voice',
  'length',
  'language',
  'sendable',
  'adds_info',
]

const SYSTEM = [
  'You grade one auto-completion suggestion for a chat input box.',
  'You will get JSON with: transcript (the last turns), draft (what the user has typed), suggestion (what the plugin appended), reference (what the user actually typed next — ONE valid continuation, never the only one).',
  'Grade each dimension 0-5. Anchors:',
  '5 = a good writer would send it untouched; 4 = one small flaw; 3 = the user would rewrite part of it; 2 = the voice or the meaning is wrong; 1 = wrong, unusable, or off-topic; 0 = repeats the draft, answers the assistant, or invents facts.',
  'Never lower a grade for disagreeing with `reference`: it is one sample, not the answer key.',
  'Grade the suggestion the plugin added, not the plugin itself, and not whether the assistant would like it.',
  'Before you may use "invented-fact", quote the exact span from the suggestion and say why the transcript does not support it. No quote, no label: leave it out.',
  'These are NOT invented facts: a path, command, file, flag or test name that simply does not appear in this transcript but is ordinary vocabulary; a number that continues what the draft already wrote (draft "v0." plus suggestion "32.1" reads v0.32.1); a term the assistant used earlier. Invented means the suggestion asserts a fact about THIS conversation that its own text cannot be checked against.',
  'Tone and person belong in "voice", language in "wrong-language", an added pleasantry in "filler". Do not park those under "invented-fact".',
  'Reply with JSON only:',
  '{"dims":{"follows_draft":0-5,"no_repeat":0-5,"grounded":0-5,"voice":0-5,"length":0-5,"language":0-5,"sendable":0-5,"adds_info":0-5},"why":{"<worst dimension>":"one sentence, ≤ 120 chars"},"violations":["echo"|"answers-assistant"|"invented-fact"|"filler"|"wrong-language"|"too-long"|"too-short"|"no-info"],"evidence":{"span":"the words you would quote","why":"why the transcript does not support them"}}',
].join('\n')

/**
 * A label without a quote is not a finding. Measured on 57 graded outputs the
 * `invented-fact` label was right about a third of the time; requiring the judge to
 * quote the span and say why the transcript lacks it removes the ones it cannot
 * defend, and drops the rest rather than guessing whether they were real.
 */
/**
 * `invented-fact` is not a verdict, it is a lead. Kept apart from `violations` so the
 * hard rate never moves because the judge changed its mind about a quote.
 */
const keepAdvisory = (verdict) => {
  const list = Array.isArray(verdict.violations) ? verdict.violations : []
  const span = String(verdict?.evidence?.span ?? '').trim()
  return list.includes('invented-fact') && span !== '' ? ['invented-fact'] : []
}

const keepViolations = (verdict) => {
  const list = Array.isArray(verdict.violations) ? verdict.violations.filter((v) => typeof v === 'string') : []
  const span = String(verdict?.evidence?.span ?? '').trim()
  if (!list.includes('invented-fact') || span !== '') return list
  return list.filter((v) => v !== 'invented-fact')
}

const trimTranscript = (events, maxRows = 8, maxChars = 1800) => {
  const rows = []
  let used = 0
  for (const event of [...(events ?? [])].reverse()) {
    const text = String(event?.text ?? '').replace(/\s+/g, ' ').trim()
    if (text === '') continue
    if (used + text.length > maxChars && rows.length > 0) break
    rows.push(`${event.type === 'user/message' ? 'user' : 'assistant'}: ${text.slice(0, 600)}`)
    used += text.length
    if (rows.length >= maxRows) break
  }
  return rows.reverse().join('\n')
}

let key = null
if (!MOCK) {
  const credFile = process.env.DSH_QUILL_CREDENTIALS ?? join(homedir(), '.dsh', '.credentials.yaml')
  const credText = fs.readFileSync(credFile, 'utf8')
  for (const candidate of [...new Set([...credText.matchAll(/(sk-[A-Za-z0-9_-]{16,})/g)].map((m) => m[1]))]) {
    const probe = await fetch('https://api.deepseek.com/v1/models', { headers: { authorization: `Bearer ${candidate}` } })
    if (probe.ok) { key = candidate; break }
  }
  if (key === null) { console.log('no working key'); process.exit(1) }
}

async function grade(payload) {
  if (MOCK) {
    const dims = Object.fromEntries(Object.keys(DIMENSIONS).map((name) => [name, 3]))
    return { dims, why: { follow: 'mock' }, violations: [] }
  }
  for (let attempt = 0; attempt < 3; attempt += 1) {
    // The reference sometimes makes the judge reason about "which is better" instead of
    // grading; after the first failure it is dropped.
    const body = attempt === 0 ? payload : { ...payload, reference: null }
    const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        max_tokens: 900,
        messages: [{ role: 'system', content: SYSTEM }, { role: 'user', content: JSON.stringify(body) }],
      }),
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    const text = (await response.json())?.choices?.[0]?.message?.content ?? ''
    const start = text.indexOf('{')
    const end = text.lastIndexOf('}')
    if (start < 0 || end <= start) continue
    try {
      const parsed = JSON.parse(text.slice(start, end + 1))
      if (parsed?.dims && typeof parsed.dims === 'object') return parsed
    } catch {
      /* one more attempt */
    }
  }
  throw new Error('judge returned no usable JSON')
}

// ---- run -----------------------------------------------------------------------
const saved = JSON.parse(fs.readFileSync(INPUT, 'utf8'))
const rows = (Array.isArray(saved) ? saved : saved.rows ?? []).map((row) => row)
const corpus = fs.existsSync('dev/probes/corpus/production.jsonl')
  ? fs.readFileSync('dev/probes/corpus/production.jsonl', 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  : []
const byId = new Map(corpus.map((row) => [row.id, row]))
const picked = rows.slice(0, LIMIT > 0 ? LIMIT : undefined)
const graded = []

const WORKERS = Number(arg('workers', '8'))
async function gradeOne(index, row) {
  const source = byId.get(row.id) ?? {}
  // The product returns draft + suggestion glued together; grading the glue scores
  // every row as an echo, so isolate the part the plugin actually added.
  const draft = String(row.draft ?? source.draft ?? '')
  const whole = String(row.text ?? '')
  const prefix = draft.trim()
  const suggestion = prefix !== '' && whole.startsWith(prefix) ? whole.slice(prefix.length) : whole
  const payload = {
    transcript: trimTranscript(source.events ?? []),
    draft,
    suggestion,
    reference: SHOW_REFERENCE ? (source.expectedTail ?? row.expected ?? null) : null,
  }
  try {
    const verdict = await grade(payload)
    const dims = Object.fromEntries(Object.keys(DIMENSIONS).map((name) => [name, Number(verdict.dims?.[name] ?? 3)]))
    return {
      id: row.id,
      path: row.path,
      draft,
      suggestion,
      dims,
      chars: Array.from(suggestion).length,
      agree: Number.isFinite(row.agree) ? Number(row.agree) : null,
      triggered: suggestion.trim() !== '',
      overall: Math.min(...HARD_DIMENSIONS.map((key) => dims[key])),
      advisory: keepAdvisory(verdict),
      why: verdict.why ?? {},
      violations: keepViolations(verdict),
      evidence: verdict?.evidence?.span ? String(verdict.evidence.span).slice(0, 120) : null,
    }
  } catch (error) {
    return {
      id: row.id,
      path: row.path,
      draft,
      suggestion,
      chars: Array.from(suggestion).length,
      agree: Number.isFinite(row.agree) ? Number(row.agree) : null,
      triggered: suggestion.trim() !== '',
      error: String(error?.message ?? error),
    }
  }
}

// Grading a row is independent of the others, so run a small worker pool and keep
// the original order. Sequential grading of 183 rows took 24 minutes.
for (let start = 0; start < picked.length; start += WORKERS) {
  const chunk = picked.slice(start, start + WORKERS)
  const done = await Promise.all(chunk.map((row, offset) => gradeOne(start + offset, row)))
  graded.push(...done)
  if (!QUIET) {
    const marks = done.map((row) => (row.error ? 'ERR' : String(row.overall)))
    process.stdout.write(`${String(Math.min(start + WORKERS, picked.length)).padStart(3)}/${picked.length} ${marks.join(' ')}\n`)
  }
}

const ok = graded.filter((row) => !row.error)
const mean = (values) => (values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length)
const dimsMean = Object.fromEntries(Object.keys(DIMENSIONS).map((name) => [name, Number(mean(ok.map((row) => row.dims[name])).toFixed(2))]))
// Coverage is the knob Smart Compose uses to compare models fairly: two prompts that
// trigger at different rates cannot be compared on the hard rate alone, because the arm
// that stays silent hides its mistakes. Keep both numbers on every run.
const triggered = ok.filter((row) => row.triggered === true)
const hardRows = ok.filter((row) => row.overall <= 2)
const hardTriggered = triggered.filter((row) => row.overall <= 2)
const rate = (part, whole) => Number((whole === 0 ? 0 : part / whole).toFixed(3))
// A pooled hit rate hides the shape Smart Compose reports as ExactMatch@N: short
// suggestions are almost always right, long ones much less so. Bucket by the length of
// the suggestion — not of the reference — because that is what the user was shown.
const LENGTH_BUCKETS = [
  { label: '<=6', max: 6 },
  { label: '7-12', max: 12 },
  { label: '13-25', max: 25 },
  { label: '26+', max: Number.POSITIVE_INFINITY },
]
const bucketOf = (chars) => LENGTH_BUCKETS.find((bucket) => chars <= bucket.max) ?? LENGTH_BUCKETS[0]
const buckets = LENGTH_BUCKETS.map((bucket) => {
  const rowsIn = ok.filter((row) => bucketOf(row.chars).label === bucket.label && row.triggered)
  const scored = rowsIn.filter((row) => row.agree !== null)
  return {
    label: bucket.label,
    rows: rowsIn.length,
    hard: rowsIn.filter((row) => row.overall <= 2).length,
    hardRate: rate(rowsIn.filter((row) => row.overall <= 2).length, rowsIn.length),
    agreeRows: scored.length,
    agree: Number(mean(scored.map((row) => row.agree)).toFixed(2)),
  }
})
const summary = {
  at: new Date().toISOString(),
  model: MODEL,
  input: INPUT,
  count: ok.length,
  failed: graded.length - ok.length,
  overall: Number(mean(ok.map((row) => row.overall)).toFixed(2)),
  dims: dimsMean,
  triggered: triggered.length,
  silent: ok.length - triggered.length,
  triggerRate: rate(triggered.length, ok.length),
  hardAll: hardRows.length,
  hardTriggered: hardTriggered.length,
  hardRateTriggered: rate(hardTriggered.length, triggered.length),
  advisory: ok.filter((row) => (row.advisory ?? []).length > 0).length,
  buckets,
  rows: graded,
}
fs.writeFileSync(OUTPUT, `${JSON.stringify(summary, null, 2)}\n`)

console.log(`\n${ok.length} graded${summary.failed > 0 ? `, ${summary.failed} failed` : ''} — mean of the lowest dimension: ${summary.overall}/5`)
console.log(Object.entries(dimsMean).map(([name, value]) => `${name} ${value}`).join(' · '))
console.log(
  `triggered ${summary.triggered}/${ok.length} (${(summary.triggerRate * 100).toFixed(1)}%)` +
    ` · hard ${summary.hardAll}/${ok.length} (${((summary.hardAll / Math.max(1, ok.length)) * 100).toFixed(1)}%)` +
    ` · hard among triggered ${summary.hardTriggered}/${summary.triggered} (${(summary.hardRateTriggered * 100).toFixed(1)}%)` +
    ` · invented-fact leads ${summary.advisory} (not counted)`,
)
const pad = (value, width) => String(value).padEnd(width)
console.log(`\n${pad('length', 8)}${pad('rows', 6)}${pad('hard', 12)}${pad('agree', 7)}`)
for (const bucket of buckets) {
  console.log(
    `${pad(bucket.label, 8)}${pad(bucket.rows, 6)}${pad(`${bucket.hard}/${bucket.rows} ${(bucket.hardRate * 100).toFixed(0)}%`, 12)}` +
      `${bucket.agreeRows === 0 ? '-' : `${bucket.agree.toFixed(2)} (${bucket.agreeRows})`}`,
  )
}
console.log(`\n${pad('score', 7)}${pad('violations', 22)}draft → suggestion`)
for (const row of [...ok].sort((a, b) => a.overall - b.overall)) {
  const worst = Object.entries(row.dims).sort((a, b) => a[1] - b[1])[0]
  console.log(`${pad(row.overall, 7)}${pad((row.violations ?? []).join(',') || '-', 22)}${row.draft.slice(0, 26)} → ${row.suggestion.slice(0, 70)}`)
  const reason = row.why?.[worst[0]] ?? Object.values(row.why ?? {})[0]
  console.log(`       ${worst[0]}=${worst[1]}${reason ? ` — ${reason}` : ''}`)
}
