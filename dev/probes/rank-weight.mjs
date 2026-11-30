#!/usr/bin/env node
/**
 * What does the `overlapScore(lastAssistant) * 0.8` term in `rankCandidates()`
 * actually decide?
 *
 * The coefficient arrived with the first ranking implementation (55ee828) and no
 * document states where the number came from. This probe measures whether it is
 * load-bearing: for each real conversation it asks the model for three candidate
 * next messages, parses them with the product's own `parseCandidates()`, then
 * ranks them with the product's own `rankCandidates()` and with a byte-for-byte
 * copy whose weight can move.
 *
 * The copy is only trusted after it reproduces the product's ordering exactly at
 * the product's own weight — otherwise the probe exits, because a copy that does
 * not agree cannot tell us anything about the original.
 *
 * Usage:
 *   node dev/probes/rank-weight.mjs --cases=20 --runs=1
 *   node dev/probes/rank-weight.mjs --dry          # no model calls, uses fixtures
 */

import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const host = await import(new URL('../../index.js', import.meta.url).href)
const { styleProfile, rankCandidates, parseCandidates, looksLikeMeta, wrongLanguage, resolveLanguage } = host.__test

// Two small helpers the ranking uses but the host does not export. They are copied
// verbatim; `--dry` and the per-case guard both verify the copy against the product.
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

const arg = (name, fallback = '') => {
  const row = process.argv.find((item) => item.startsWith(`--${name}=`))
  return row === undefined ? fallback : row.slice(name.length + 3)
}
const flag = (name) => process.argv.includes(`--${name}`)

const RUNS = Number(arg('runs', '1')) || 1
const LIMIT = Number(arg('cases', '0')) || 0
const MODEL = arg('model', 'deepseek-flash')
const WEIGHTS = [0, 0.2, 0.4, 0.8, 1.6]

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
    } catch { /* try the next one */ }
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

/**
 * A verbatim copy of the product's scoring half, with the weight as a parameter.
 * Anything that does not reproduce the product at w = 0.8 means this copy is
 * stale, and the probe refuses to draw conclusions from it.
 */
function rankWithWeight(candidates, { profile = {}, lastAssistant = '', lastUser = '', locale = '', forced = '' } = {}, weight) {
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
    if (lastAssistant !== '') score += overlapScore(text, lastAssistant) * weight
    if (profile.usesGreeting === false && /^(好的|好[，,！!]|嗯|哦|收到|没问题|ok|okay|sure|got it|thanks|thank you)\b/i.test(text)) score -= 1.2
    score += (kept.length - index) * 0.01
    return { text, score, overlap: lastAssistant === '' ? 0 : overlapScore(text, lastAssistant), length }
  })
  scored.sort((left, right) => right.score - left.score)
  const ordered = scored.map((entry) => entry.text)
  if (ordered.length > 0) return scored
  // The product's two fallbacks: nothing survived the filters, so it shows raw
  // candidates rather than nothing. Copied verbatim — the guard below proves it.
  const raw = (Array.isArray(candidates) ? candidates : [])
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter((text) => text !== '' && !looksLikeMeta(text))
    .slice(0, 3)
  if (droppedForLanguage > 0) return raw.map((text) => ({ text, score: 0, overlap: 0, length: Array.from(text).length }))
  return raw.map((text) => ({ text, score: 0, overlap: 0, length: Array.from(text).length }))
}

function transcriptOf(events) {
  const rows = []
  for (const event of Array.isArray(events) ? events : []) {
    const role = event?.type === 'user/message' ? 'user' : event?.type === 'assistant/message' ? 'assistant' : ''
    if (role === '') continue
    const content = event?.data?.message?.content ?? event?.data?.content
    const text = typeof event?.text === 'string'
      ? event.text
      : (Array.isArray(content) ? content : []).filter((block) => block?.type === 'text').map((block) => block.text).join('')
    if (String(text ?? '').trim() === '') continue
    rows.push({ role, text: String(text).trim() })
  }
  return rows.slice(-8)
}

function lastAssistant(rows) {
  for (let index = rows.length - 1; index >= 0; index -= 1) if (rows[index].role === 'assistant') return rows[index].text
  return ''
}

const asEvents = (events) => (Array.isArray(events) ? events : []).map((event) => ({
  type: event?.type,
  data: { message: { content: [{ type: 'text', text: String(event?.text ?? '') }] } },
}))

const cases = []
const corpusPath = 'dev/probes/corpus/production.jsonl'
if (fs.existsSync(corpusPath)) {
  for (const line of fs.readFileSync(corpusPath, 'utf8').split('\n')) {
    if (line.trim() === '') continue
    try {
      const row = JSON.parse(line)
      if (Array.isArray(row?.events) && row.events.length > 0) cases.push(row)
    } catch { /* skip a broken line */ }
  }
}

const chosen = LIMIT > 0 ? cases.slice(0, LIMIT) : cases
const report = { model: MODEL, runs: RUNS, cases: chosen.length, rows: [], summary: {} }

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
  const reply = await askModel(prompt)
  return parseCandidates(reply)
}

if (flag('dry')) {
  // Fixtures only exercise the maths: three candidates with known overlaps.
  const row = { events: [{ type: 'user/message', data: { content: [{ type: 'text', text: '我改完了' }] } }, { type: 'assistant/message', data: { content: [{ type: 'text', text: '跑一下 npm test，把失败的那几条贴出来' }] } }] }
  const list = ['好，我跑一下 npm test', '跑一下 npm test 把失败贴出来', '那我先看看日志']
  const rows = transcriptOf(row.events)
  const profile = styleProfile(asEvents(row.events))
  const assistant = lastAssistant(rows)
  const product = rankCandidates(list, { profile, lastAssistant: assistant })
  const copy = rankWithWeight(list, { profile, lastAssistant: assistant }, 0.8).map((entry) => entry.text)
  console.log(JSON.stringify({ product, copy, agree: JSON.stringify(product) === JSON.stringify(copy), byWeight: WEIGHTS.map((w) => [w, rankWithWeight(list, { profile, lastAssistant: assistant }, w).map((e) => e.text)[0]]) }, null, 2))
  process.exit(0)
}

let mismatches = 0
for (const [index, row] of chosen.entries()) {
  for (let run = 0; run < RUNS; run += 1) {
    const list = await candidatesFor(row)
    if (list.length < 2) continue
    const rows = transcriptOf(row.events)
    // `styleProfile()` reads `data.message.content`, so hand it full blocks: the
    // corpus stores `{type, text}`, and passing that shape straight through makes
    // the profile look empty, which silently switches the length term off.
    const profile = styleProfile(asEvents(row.events))
    const assistant = lastAssistant(rows)
    const lastUserRow = [...rows].reverse().find((entry) => entry.role === 'user')
    const options = { profile, lastAssistant: assistant, lastUser: lastUserRow?.text ?? '' }
    const product = rankCandidates(list, options)
    const atProduct = rankWithWeight(list, options, 0.8).map((entry) => entry.text)
    if (JSON.stringify(product) !== JSON.stringify(atProduct)) {
      mismatches += 1
      console.error(`copy disagrees with the product on case ${row.id}: ${JSON.stringify(product)} vs ${JSON.stringify(atProduct)}`)
      continue
    }
    const tops = {}
    for (const weight of WEIGHTS) {
      const ranked = rankWithWeight(list, options, weight)
      tops[String(weight)] = { text: ranked[0]?.text ?? '', margin: Number((ranked[0].score - (ranked[1]?.score ?? ranked[0].score)).toFixed(3)), topOverlap: Number((ranked[0].overlap ?? 0).toFixed(3)) }
    }
    report.rows.push({ id: row.id, run, candidates: list, tops })
    process.stderr.write(`\r${index + 1}/${chosen.length} ${row.id}`)
  }
}

const share = (predicate) => report.rows.filter(predicate).length
const total = report.rows.length
report.summary = {
  total,
  mismatches,
  topChanges: WEIGHTS.filter((weight) => weight !== 0.8).map((weight) => [weight, share((row) => row.tops[String(weight)].text !== row.tops['0.8'].text)]),
  overlapOfWinner: total === 0 ? 0 : Number((report.rows.reduce((sum, row) => sum + row.tops['0.8'].topOverlap, 0) / total).toFixed(3)),
  marginWhenOverlapDecides: total === 0 ? 0 : Number((report.rows.filter((row) => row.tops['0'].text !== row.tops['0.8'].text).reduce((sum, row) => sum + Math.abs(row.tops['0.8'].margin), 0) / Math.max(1, share((row) => row.tops['0'].text !== row.tops['0.8'].text))).toFixed(3)),
}
fs.writeFileSync('dev/probes/rank-weight-last.json', JSON.stringify(report, null, 2))
console.log('\n' + JSON.stringify(report.summary, null, 2))
if (mismatches > 0) {
  console.error('\nthe copy did not reproduce the product; nothing here is a conclusion')
  process.exit(1)
}
