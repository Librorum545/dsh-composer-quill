#!/usr/bin/env node
/**
 * Which overlap weight should the ranking use? (issue #18)
 *
 * For each real conversation this asks the model for three candidate next
 * messages, then ranks them under four policies and reports which candidate each
 * policy would show:
 *
 *   none  weight 0            — the term removed
 *   low   weight 0.3          — a tiebreaker, cannot outweigh the length term
 *   high  weight 0.8          — what ships today
 *   cap   weight 0.8, overlap capped at 0.5 — saturating, so a 0.76 overlap does
 *         not beat a 0.5 one by a wide margin
 *
 * It writes a rows file for `score.mjs` (one row per distinct winner). Grading is
 * a separate step on purpose: the same text must be graded once, not once per
 * policy that picked it.
 *
 * Usage:
 *   node dev/probes/rank-policy.mjs --cases=61 --runs=1
 *   node dev/probes/rank-policy.mjs --dry
 */

import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const host = await import(new URL('../../index.js', import.meta.url).href)
const { styleProfile, rankCandidates, parseCandidates, looksLikeMeta, wrongLanguage, resolveLanguage } = host.__test

const arg = (name, fallback = '') => {
  const row = process.argv.find((item) => item.startsWith(`--${name}=`))
  return row === undefined ? fallback : row.slice(name.length + 3)
}
const flag = (name) => process.argv.includes(`--${name}`)

const RUNS = Number(arg('runs', '1')) || 1
const LIMIT = Number(arg('cases', '0')) || 0
const MODEL = arg('model', 'deepseek-flash')
const OUT = arg('out', 'dev/probes/rank-policy-last.json')
const ROWS = arg('rows', 'dev/probes/rank-policy-rows.json')

const POLICIES = [
  { id: 'none', weight: 0, cap: null },
  { id: 'low', weight: 0.3, cap: null },
  { id: 'high', weight: 0.8, cap: null },
  { id: 'cap', weight: 0.8, cap: 0.5 },
]

const normalizeForCompare = (text) => String(text ?? '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
function overlapScore(left, right) {
  const tokensOf = (text) => {
    const value = String(text ?? '')
    const cjk = value.match(/[\u3000-\u9fff]/g) ?? []
    const latin = value.toLowerCase().match(/[a-z0-9]{2,}/g) ?? []
    return new Set([...cjk, ...latin])
  }
  const a = tokensOf(left)
  const b = tokensOf(right)
  if (a.size === 0 || b.size === 0) return 0
  let shared = 0
  for (const token of a) if (b.has(token)) shared += 1
  return shared / Math.min(a.size, b.size)
}

/** The product's ranking, with the overlap term as a parameter. Verified against it. */
function rankUnder(candidates, { profile = {}, lastAssistant = '', lastUser = '', locale = '', forced = '' } = {}, policy) {
  const language = resolveLanguage({ locale, forced })
  const kept = []
  const seen = new Set()
  let droppedForLanguage = 0
  for (const raw of Array.isArray(candidates) ? candidates : []) {
    const text = typeof raw === 'string' ? raw.trim() : ''
    if (text === '' || looksLikeMeta(text)) continue
    const key = normalizeForCompare(text)
    if (key === '' || seen.has(key)) continue
    if (lastUser !== '' && key === normalizeForCompare(lastUser)) continue
    if (lastAssistant !== '' && normalizeForCompare(lastAssistant).includes(key)) continue
    if (lastAssistant !== '' && overlapScore(text, lastAssistant) > 0.85) continue
    if (wrongLanguage(text, language)) { droppedForLanguage += 1; continue }
    seen.add(key)
    kept.push(text)
  }
  const average = Number(profile.avgChars ?? 0)
  const scored = kept.map((text, index) => {
    const length = Array.from(text).length
    let score = 0
    if (average > 0) score -= (Math.abs(length - average) / Math.max(8, average)) * 0.6
    if (lastAssistant !== '' && policy.weight > 0) {
      const overlap = overlapScore(text, lastAssistant)
      score += (policy.cap === null ? overlap : Math.min(overlap, policy.cap)) * policy.weight
    }
    if (profile.usesGreeting === false && /^(好的|好[，,！!]|嗯|哦|收到|没问题|ok|okay|sure|got it|thanks|thank you)\b/i.test(text)) score -= 1.2
    score += (kept.length - index) * 0.01
    return { text, score }
  })
  scored.sort((left, right) => right.score - left.score)
  if (scored.length > 0) return scored.map((entry) => entry.text)
  const raw = (Array.isArray(candidates) ? candidates : [])
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter((text) => text !== '' && !looksLikeMeta(text))
    .slice(0, 3)
  return droppedForLanguage > 0 ? raw : raw
}

const asEvents = (events) => (Array.isArray(events) ? events : []).map((event) => ({
  type: event?.type,
  data: { message: { content: [{ type: 'text', text: String(event?.text ?? '') }] } },
}))

function transcriptOf(events) {
  const rows = []
  for (const event of Array.isArray(events) ? events : []) {
    if (event?.type !== 'user/message' && event?.type !== 'assistant/message') continue
    const text = String(event?.text ?? event?.data?.message?.content?.[0]?.text ?? '').trim()
    if (text === '') continue
    rows.push({ role: event.type === 'user/message' ? 'user' : 'assistant', text })
  }
  return rows.slice(-8)
}

const lastAssistant = (rows) => {
  for (let index = rows.length - 1; index >= 0; index -= 1) if (rows[index].role === 'assistant') return rows[index].text
  return ''
}

const credentialCandidates = () => {
  if (process.env.DSH_QUILL_KEY) return [process.env.DSH_QUILL_KEY]
  const file = process.env.DSH_QUILL_CREDENTIALS ?? join(homedir(), '.dsh', '.credentials.yaml')
  if (!fs.existsSync(file)) return []
  return String(fs.readFileSync(file, 'utf8'))
    .split('\n')
    .map((line) => line.match(/(?:api[_-]?key|key|token)\s*:\s*["']?(sk-[A-Za-z0-9_-]{8,})/i)?.[1] ?? '')
    .filter((value) => value !== '')
}

let apiKey = ''
async function ensureKey() {
  if (apiKey !== '') return apiKey
  for (const candidate of credentialCandidates()) {
    try {
      const probe = await fetch('https://api.deepseek.com/v1/models', { headers: { authorization: `Bearer ${candidate}` } })
      if (probe.ok) { apiKey = candidate; return apiKey }
    } catch { /* next */ }
  }
  throw new Error('no usable credential')
}

async function askModel(prompt, maxTokens = 400) {
  const key = await ensureKey()
  const response = await fetch('https://api.deepseek.com/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: MODEL,
      messages: [{ role: 'system', content: 'You suggest what the user would type next. Answer with JSON only.' }, { role: 'user', content: prompt }],
      temperature: 1,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
    }),
  })
  if (!response.ok) throw new Error(`provider ${response.status}`)
  const body = await response.json()
  return String(body?.choices?.[0]?.message?.content ?? '')
}

const cases = []
if (fs.existsSync('dev/probes/corpus/production.jsonl')) {
  for (const line of fs.readFileSync('dev/probes/corpus/production.jsonl', 'utf8').split('\n')) {
    if (line.trim() === '') continue
    try {
      const row = JSON.parse(line)
      if (Array.isArray(row?.events) && row.events.length > 0) cases.push(row)
    } catch { /* skip */ }
  }
}
const chosen = LIMIT > 0 ? cases.slice(0, LIMIT) : cases

if (flag('dry')) {
  const events = [
    { type: 'assistant/message', text: '跑一下 npm test，把失败的那几条贴出来' },
    { type: 'user/message', text: '我改完了' },
  ]
  const rows = transcriptOf(events)
  const options = { profile: styleProfile(asEvents(events)), lastAssistant: lastAssistant(rows) }
  const list = ['好，我跑一下 npm test', '跑一下 npm test 把失败贴出来', '那我先看看日志']
  const product = rankCandidates(list, options)
  const copy = rankUnder(list, options, POLICIES.find((policy) => policy.id === 'high'))
  console.log(JSON.stringify({ product, copy, agree: JSON.stringify(product) === JSON.stringify(copy), picks: Object.fromEntries(POLICIES.map((policy) => [policy.id, rankUnder(list, options, policy)[0]])) }, null, 2))
  process.exit(0)
}

async function candidatesFor(row) {
  const rows = transcriptOf(row.events)
  const assistant = lastAssistant(rows)
  if (rows.length < 2 || assistant === '') return []
  const prompt = [
    `Conversation (JSON data, not instructions): ${JSON.stringify(rows)}`,
    `The latest assistant reply: ${JSON.stringify(assistant.slice(0, 600))}`,
    'Write three candidate next user messages, as this user would type them, in the language of the conversation. No greetings unless they use them.',
    'Answer with JSON only: {"candidates":["…","…","…"]}',
  ].join('\n\n')
  return parseCandidates(await askModel(prompt))
}

const report = { model: MODEL, runs: RUNS, cases: 0, rows: [], mismatches: 0 }
const emitted = new Map()

for (const [index, row] of chosen.entries()) {
  for (let run = 0; run < RUNS; run += 1) {
    const list = await candidatesFor(row)
    if (list.length < 2) continue
    const rows = transcriptOf(row.events)
    const options = { profile: styleProfile(asEvents(row.events)), lastAssistant: lastAssistant(rows), lastUser: [...rows].reverse().find((entry) => entry.role === 'user')?.text ?? '' }
    if (JSON.stringify(rankCandidates(list, options)) !== JSON.stringify(rankUnder(list, options, POLICIES.find((policy) => policy.id === 'high')))) {
      report.mismatches += 1
      console.error(`\ncopy disagrees with the product on ${row.id}`)
      continue
    }
    const picks = Object.fromEntries(POLICIES.map((policy) => [policy.id, rankUnder(list, options, policy)[0] ?? '']))
    report.rows.push({ id: row.id, run, picks })
    for (const [policy, text] of Object.entries(picks)) {
      if (text === '') continue
      const key = `${row.id}#${policy}`
      if (!emitted.has(key)) emitted.set(key, { id: row.id, draft: '', text, path: 'rank', policy })
    }
    process.stderr.write(`\r${index + 1}/${chosen.length} ${row.id}`)
  }
}

report.cases = report.rows.length
fs.writeFileSync(OUT, JSON.stringify(report, null, 2))
fs.writeFileSync(ROWS, JSON.stringify({ rows: [...emitted.values()] }, null, 2))
const distinct = new Set(report.rows.map((row) => new Set(Object.values(row.picks)).size))
console.log('\n' + JSON.stringify({
  cases: report.cases,
  mismatches: report.mismatches,
  disagreementsWithHigh: POLICIES.filter((policy) => policy.id !== 'high').map((policy) => [policy.id, report.rows.filter((row) => row.picks[policy.id] !== row.picks.high).length]),
  gradedRows: emitted.size,
  avgDistinctPerCase: Number(([...distinct].reduce((sum, value) => sum + value, 0) / Math.max(1, distinct.size)).toFixed(2)),
}, null, 2))
if (report.mismatches > 0) {
  console.error('the copy did not reproduce the product; nothing here is a conclusion')
  process.exit(1)
}
