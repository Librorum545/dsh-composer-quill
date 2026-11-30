/**
 * Would a cheap "invented specific" rule agree with the judge's `invented-fact` flag?
 *
 *   node dev/probes/measure-specifics.mjs dev/probes/score-base61.json dev/probes/regress-base61.json
 *
 * The rule is deliberately narrow: a suggestion may only introduce a number, path or
 * identifier that the draft already carries. Anything else is treated as invented, which
 * is wrong whenever the conversation legitimately supplies a new one — so this measures
 * precision against the judge before any of it is wired into the product.
 */
import fs from 'node:fs'

const [scorePath, regressPath] = process.argv.slice(2)
if (!scorePath) {
  console.log('usage: node dev/probes/measure-specifics.mjs <score.json> [regress.json]')
  process.exit(1)
}

// Numbers (2+ digits, decimals) and identifier-ish tokens (paths, filenames, snake/kebab).
const SPECIFIC = /(?:\d+(?:\.\d+)+)|(?:\b\d{2,}\b)|(?:\b[A-Za-z][A-Za-z0-9_./-]{2,}(?:\.[A-Za-z0-9]{1,5})?\b)/g

const specificsOf = (text) => {
  const found = new Set()
  for (const match of String(text ?? '').matchAll(SPECIFIC)) {
    const token = match[0]
    if (/^(the|and|for|that|this|you|your|with|from|have|will|not|but|are|was|were|has|had|can|could|should|would|there|then|than|when|what|which|while|into|over|after|before|about|also|just|only|more|most|some|any|all|one|two)$/i.test(token)) continue
    found.add(token)
  }
  return found
}

const score = JSON.parse(fs.readFileSync(scorePath, 'utf8'))
const rows = (score.rows ?? []).filter((row) => !row.error)
const regress = regressPath ? JSON.parse(fs.readFileSync(regressPath, 'utf8')) : { rows: [] }
const source = regress.rows ?? regress
const seen = new Map()
const index = new Map()
for (const row of source) {
  const n = (seen.get(row.id) ?? 0) + 1
  seen.set(row.id, n)
  index.set(`${row.id}#${n}`, row)
}
// The replay output keeps only {id, draft, text}; the transcript lives in the corpus.
const corpus = fs.existsSync('dev/probes/corpus/production.jsonl')
  ? fs.readFileSync('dev/probes/corpus/production.jsonl', 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  : []
const eventsById = new Map(corpus.map((row) => [row.id, row.events ?? []]))

const counts = new Map()
const counter = new Map()
const cases = []
for (const row of rows) {
  const n = (counter.get(row.id) ?? 0) + 1
  counter.set(row.id, n)
  const from = index.get(`${row.id}#${n}`) ?? {}
  const context = (eventsById.get(row.id) ?? from.events ?? [])
    .map((event) => (typeof event?.text === 'string' ? event.text : JSON.stringify(event?.data ?? event ?? '')))
    .join('\n')
  const draft = String(row.draft ?? '')
  const suggestion = String(row.suggestion ?? '')
  const draftSpecifics = specificsOf(draft)
  const contextSpecifics = specificsOf(`${context}\n${draft}`)
  const invented = []
  for (const token of specificsOf(suggestion)) {
    if (draftSpecifics.has(token) || contextSpecifics.has(token)) continue
    invented.push(token)
  }
  const judgeFlag = (row.violations ?? []).includes('invented-fact')
  // Grounding is only at stake when the draft itself carries a specific value; a
  // suggestion that introduces one into a vague draft is normal prose.
  const ruleFires = draftSpecifics.size > 0 && invented.length > 0
  for (const violation of row.violations ?? []) counts.set(violation, (counts.get(violation) ?? 0) + 1)
  cases.push({ id: row.id, draft, suggestion, invented, judgeFlag, ruleFires, overall: row.overall })
}

const tp = cases.filter((item) => item.ruleFires && item.judgeFlag).length
const fp = cases.filter((item) => item.ruleFires && !item.judgeFlag).length
const fn = cases.filter((item) => !item.ruleFires && item.judgeFlag).length
const tn = cases.filter((item) => !item.ruleFires && !item.judgeFlag).length
const pct = (part, whole) => `${((whole === 0 ? 0 : part / whole) * 100).toFixed(1)}%`

console.log(`\n${rows.length} graded rows · judge violations: ${JSON.stringify(Object.fromEntries(counts))}`)
console.log(`judge said invented-fact: ${cases.filter((item) => item.judgeFlag).length}`)
console.log(`\nrule fires on ${cases.filter((item) => item.ruleFires).length} rows`)
console.log(`  agrees with judge (tp): ${tp}`)
console.log(`  fires, judge says fine (fp): ${fp}  — precision ${pct(tp, tp + fp)}`)
console.log(`  silent, judge says invented (fn): ${fn}  — recall ${pct(tp, tp + fn)}`)

const show = cases.filter((item) => item.ruleFires).slice(0, 12)
if (show.length > 0) {
  console.log('\nrows the rule would touch:')
  for (const item of show) {
    console.log(`  ${item.judgeFlag ? 'JUDGE' : '     '} ${String(item.overall).padStart(2)}  ${JSON.stringify(item.draft).slice(0, 40)} → ${JSON.stringify(item.suggestion).slice(0, 70)}`)
    console.log(`         new specifics: ${item.invented.slice(0, 6).join(', ')}`)
  }
}
console.log()
