/**
 * The funnel the capture rows were collected for: how many suggestions were produced,
 * how many reached the screen, and what happened to them (accepted / followed /
 * ignored). Reads the plugin's own log locally — nothing here talks to the network.
 *
 *   node dev/probes/funnel.mjs                       # today's log
 *   node dev/probes/funnel.mjs --days=7              # the rotated files too
 *   DSH_COMPOSER_QUILL_LOG=/path/to.log node dev/probes/funnel.mjs
 *
 * Join key: the suggestion `id` (`<draftHash>-<seq>`). Rows without it — anything
 * written before the id existed — are counted separately instead of being guessed at,
 * because `(sessionId, draftHash)` cannot tell two showings of the same draft apart.
 */
import { readFileSync, existsSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const arg = (name, fallback = null) => {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`))
  return hit === undefined ? fallback : hit.slice(name.length + 3)
}
const days = Number(arg('days', '1'))
const base = process.env.DSH_COMPOSER_QUILL_LOG ?? join(homedir(), '.dsh', 'composer-quill.log')

const files = [base]
for (let i = 1; i < Math.max(1, days); i += 1) files.push(`${base}.${i}`)

const rows = []
for (const file of files) {
  if (!existsSync(file)) continue
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const text = line.trim()
    if (text === '' || text[0] !== '{') continue
    try {
      rows.push(JSON.parse(text))
    } catch {
      // A half-written line at a rotation boundary: skip it, never crash the reader.
    }
  }
}

/** `{ id: { produced, accepted, followed, ignored, reasons } }` */
const byId = new Map()
const slot = (id) => {
  if (!byId.has(id)) byId.set(id, { produced: 0, accepted: 0, followed: 0, ignored: 0, reasons: {}, paths: new Set() })
  return byId.get(id)
}
let orphanAccepted = 0
let orphanIgnored = 0
let noSuggestion = 0

for (const row of rows) {
  if (row.event === 'capture' && typeof row.id === 'string') {
    const entry = slot(row.id)
    entry.produced += 1
    if (typeof row.path === 'string') entry.paths.add(row.path)
    continue
  }
  if (row.event === 'no-suggestion') {
    noSuggestion += 1
    continue
  }
  if (row.event === 'beacon') {
    const stage = row.stage ?? row.event2
    const id = typeof row.id === 'string' ? row.id : null
    if (stage !== 'accepted' && stage !== 'followed' && stage !== 'ignored') continue
    if (id === null) {
      if (stage === 'accepted') orphanAccepted += 1
      else orphanIgnored += 1
      continue
    }
    const entry = slot(id)
    entry[stage] += 1
    if (stage === 'ignored') {
      const reason = typeof row.reason === 'string' ? row.reason : 'unknown'
      entry.reasons[reason] = (entry.reasons[reason] ?? 0) + 1
    }
  }
}

const produced = [...byId.values()].reduce((sum, entry) => sum + entry.produced, 0)
const accepted = [...byId.values()].reduce((sum, entry) => sum + entry.accepted, 0)
const followed = [...byId.values()].reduce((sum, entry) => sum + entry.followed, 0)
const ignored = [...byId.values()].reduce((sum, entry) => sum + entry.ignored, 0)
const shown = produced
const taken = accepted + followed
const pct = (part, whole) => (whole === 0 ? '—' : `${((part / whole) * 100).toFixed(1)}%`)

const reasons = {}
for (const entry of byId.values()) {
  for (const [reason, count] of Object.entries(entry.reasons)) reasons[reason] = (reasons[reason] ?? 0) + count
}

console.log(`log: ${files.filter((file) => existsSync(file)).join(', ') || '(none)'}`)
console.log(`rows read: ${rows.length}`)
console.log('')
console.log(`produced        ${produced}`)
console.log(`  accepted      ${accepted}   (${pct(accepted, shown)} of produced)`)
console.log(`  followed      ${followed}   (${pct(followed, shown)} of produced)`)
console.log(`  ignored       ${ignored}   (${pct(ignored, shown)} of produced)`)
console.log(`  silent        ${shown - taken - ignored}   (shown, then nothing recorded)`)
console.log(`no-suggestion   ${noSuggestion}   (asked, nothing worth showing)`)
console.log('')
console.log(`acceptance (Tab)        ${pct(accepted, shown)}`)
console.log(`acceptance + followed   ${pct(taken, shown)}`)
if (Object.keys(reasons).length > 0) {
  console.log('')
  console.log('ignored by reason:')
  for (const [reason, count] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${reason.padEnd(14)} ${count}`)
  }
}
const orphans = orphanAccepted + orphanIgnored
if (orphans > 0) {
  console.log('')
  console.log(`rows without an id: ${orphans} (written before the id existed; not counted above)`)
}
const newest = files.map((file) => (existsSync(file) ? statSync(file).mtime : null)).filter(Boolean).sort().pop()
if (newest !== undefined) console.log(`\nnewest file written: ${newest.toISOString()}`)
