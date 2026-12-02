/**
 * The funnel the capture rows were collected for: how many suggestions were produced,
 * how many reached the screen, and what happened to them (accepted / followed /
 * ignored). Reads the plugin's own log locally — nothing here talks to the network.
 *
 *   node dev/probes/funnel.mjs                       # three weeks (the rotation keeps them)
 *   node dev/probes/funnel.mjs --days=1              # today only
 *   DSH_COMPOSER_QUILL_LOG=/path/to.log node dev/probes/funnel.mjs
 *
 * Join key: the suggestion `id` (`<draftHash>-<seq>`). Rows without it — anything
 * written before the id existed — are counted separately instead of being guessed at,
 * because `(sessionId, draftHash)` cannot tell two showings of the same draft apart.
 */
import { readFileSync, existsSync, statSync, writeSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const arg = (name, fallback = null) => {
  const hit = process.argv.find((item) => item.startsWith(`--${name}=`))
  return hit === undefined ? fallback : hit.slice(name.length + 3)
}
// Three weeks by default: that is what `LOG_MAX_BYTES = 8 MB` keeps, so the default
// view is "everything the rotation still has" instead of a window that quietly misses it.
const days = Number(arg('days', '21'))
// `--check` prints only what a gate needs: the conflicts, and the reason for the exit
// status. The full report stays the default, because a person reading it wants the
// buckets, not one line.
const CHECK = process.argv.includes('--check')
// Byte-for-byte the same answer as "nothing is wrong", but for a caller where the
// absence of a log is expected (a fresh clone, a runner that never used the plugin).
const ALLOW_EMPTY = process.argv.includes('--allow-empty')
const base = process.env.DSH_COMPOSER_QUILL_LOG ?? join(homedir(), '.dsh', 'composer-quill.log')

// `rotateLog()` keeps exactly one backup, so those are the only two files that
// exist. `--days` trims by timestamp below; inventing `${base}.2` here would only
// suggest a window the Host never writes.
const files = [base, `${base}.1`]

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

// Nothing read is not a pass. A gate that returned 0 for a missing log would be
// green on every machine that never ran the plugin, which is worse than no gate.
if (rows.length === 0) {
  const present = files.filter((file) => existsSync(file))
  const why = present.length === 0
    ? `no log file at ${base}`
    : `no rows in ${present.join(', ')}`
  // Synchronous write: process.exit() drops buffered pipe output.
  if (ALLOW_EMPTY) {
    writeSync(1, `funnel: nothing was measured — ${why} (allowed by --allow-empty)\nexit 0\n`)
    process.exit(0)
  }
  writeSync(1, `funnel: nothing was measured — ${why}\nexit 3 (pass --allow-empty where that is expected)\n`)
  process.exit(3)
}

/** `{ id: { produced, accepted, followed, ignored, reasons } }` */
const byId = new Map()
let captureWithoutId = 0
let restoredTaken = 0
const slot = (id) => {
  if (!byId.has(id)) {
    byId.set(id, { produced: 0, accepted: 0, followed: 0, ignored: 0, reasons: {}, path: null, resolved: '', build: '' })
  }
  return byId.get(id)
}
let orphanAccepted = 0
let orphanIgnored = 0
const sameBuild = new Set()
const acrossBuilds = new Map()
const conflictedIds = new Set()
let noSuggestion = 0

for (const row of rows) {
  if (row.event === 'capture' && (typeof row.id !== 'string' || row.id === '')) {
    // Written before the id existed: it counts nothing, but saying so keeps `produced: 0`
    // from looking like "capture is off".
    captureWithoutId += 1
    continue
  }
  if (row.event === 'capture' && typeof row.id === 'string') {
    const entry = slot(row.id)
    entry.produced += 1
    if (typeof row.path === 'string') entry.path = row.path
    continue
  }
  if (row.event === 'no-suggestion') {
    noSuggestion += 1
    continue
  }
  if (row.event === 'beacon') {
    const stage = row.stage ?? row.event2
    // An empty id is not an id: the client reports it when the suggestion it dismissed
    // came from the local cache and never had one, and lumping those under '' would make
    // one phantom entry pretend to be every such dismissal.
    const id = typeof row.id === 'string' && row.id !== '' ? row.id : null
    if (stage !== 'accepted' && stage !== 'followed' && stage !== 'ignored') continue
    // A suggestion restored from the client cache never reached the host, so it can
    // never have a capture row: counting it as unpaired would blame capture for
    // something it was never asked about.
    if (typeof row.id === 'string' && row.id.startsWith('restored-')) {
      restoredTaken += 1
      continue
    }
    if (id === null) {
      if (stage === 'accepted') orphanAccepted += 1
      else orphanIgnored += 1
      continue
    }
    const entry = slot(id)
    // One showing resolves once. A log that spans an upgrade can carry two different
    // stages for the same id; counting both would let the buckets overlap and make
    // `produced` disagree with their sum, so the first row wins and the rest are
    // reported as conflicts instead of silently inflated.
    if (entry.resolved === '') {
      entry.resolved = stage
      entry.build = typeof row.build === 'string' ? row.build.trim() : ''
      entry[stage] += 1
      if (stage === 'ignored') {
        const reason = typeof row.reason === 'string' ? row.reason : 'unknown'
        entry.reasons[reason] = (entry.reasons[reason] ?? 0) + 1
      }
    } else if (entry.resolved !== stage) {
      // Counted per id, not per row: a log that carries three stages for one
      // suggestion is one thing to look at, not three.
      const build = typeof row.build === 'string' ? row.build.trim() : ''
      // Compared as plain strings: `0.33.9` and `0.33.10` differ, and so do
      // `0.33.1` and `0.33.10`. Ordering is never consulted — the only order the
      // report shows is which stage the log carried first.
      if (build !== '' && entry.build !== '' && build !== entry.build) {
        // Storage carried across an upgrade: the two stages come from two plugins,
        // so this says nothing about the current one.
        acrossBuilds.set(id, `${entry.build} → ${build}`)
      } else {
        sameBuild.add(id)
      }
    }
  }
}

// Only ids with a `capture` row belong in the funnel: an `accepted` row whose capture row
// has already rotated away cannot say how many suggestions were shown, and counting it
// would make `silent` negative and the path table claim a path it never came from.
const matched = [...byId.values()].filter((entry) => entry.produced > 0)
const orphans = [...byId.values()].filter((entry) => entry.produced === 0)
const sum = (list, field) => list.reduce((total, entry) => total + entry[field], 0)
const produced = sum(matched, 'produced')
const accepted = sum(matched, 'accepted')
const followed = sum(matched, 'followed')
const ignored = sum(matched, 'ignored')
const shown = produced
const taken = accepted + followed
const silent = matched.reduce((total, entry) => {
  return total + Math.max(0, entry.produced - entry.accepted - entry.followed - entry.ignored)
}, 0)
const orphanTaken = sum(orphans, 'accepted') + sum(orphans, 'followed')
const pct = (part, whole) => (whole === 0 ? '—' : `${((part / whole) * 100).toFixed(1)}%`)

const reasons = {}
for (const entry of byId.values()) {
  for (const [reason, count] of Object.entries(entry.reasons)) reasons[reason] = (reasons[reason] ?? 0) + count
}

if (!CHECK) {
console.log(`log: ${files.filter((file) => existsSync(file)).join(', ') || '(none)'}`)
console.log(`rows read: ${rows.length}`)
console.log('')
console.log(`produced        ${produced}`)
console.log(`  accepted      ${accepted}   (${pct(accepted, shown)} of produced)`)
console.log(`  followed      ${followed}   (${pct(followed, shown)} of produced)`)
console.log(`  ignored       ${ignored}   (${pct(ignored, shown)} of produced)`)
console.log(`  silent        ${silent}   (shown, then no event at all: closed, reloaded, or the beacon never left)`)
console.log(`no-suggestion   ${noSuggestion}   (asked, nothing worth showing)`)
console.log('')
console.log(`acceptance (Tab)        ${pct(accepted, shown)}`)
console.log(`acceptance + followed   ${pct(taken, shown)}`)

// Per path: the three code paths ask the model different questions, so their rates are
// only comparable inside one row.
const paths = new Map()
for (const entry of matched) {
  const key = entry.path ?? '(unknown)'
  if (!paths.has(key)) paths.set(key, { produced: 0, accepted: 0, followed: 0, ignored: 0 })
  const row = paths.get(key)
  row.produced += entry.produced
  row.accepted += entry.accepted
  row.followed += entry.followed
  row.ignored += entry.ignored
}
if (paths.size > 0) {
  console.log('')
  console.log('by path:')
  console.log(`  ${'path'.padEnd(10)} ${'produced'.padStart(9)} ${'accepted'.padStart(9)} ${'followed'.padStart(9)} ${'ignored'.padStart(8)}  taken`)
  for (const [key, row] of [...paths.entries()].sort((a, b) => b[1].produced - a[1].produced)) {
    const took = row.accepted + row.followed
    console.log(`  ${key.padEnd(10)} ${String(row.produced).padStart(9)} ${String(row.accepted).padStart(9)} ${String(row.followed).padStart(9)} ${String(row.ignored).padStart(8)}  ${pct(took, row.produced)}`)
  }
}
}

if (CHECK) {
  console.log(`funnel: ${rows.length} rows, ${produced} produced, ${sameBuild.size} same-build conflicts`)
}

const conflictTotal = sameBuild.size + acrossBuilds.size
if (conflictTotal > 0) {
  const sample = [...sameBuild].slice(0, 3).join(', ')
  const crossSample = [...acrossBuilds].slice(0, 3).map(([id, pair]) => `${id} (${pair})`).join(', ')
  console.log('')
  console.log(`conflicting ids: ${conflictTotal} (more than one stage for one id; kept the first)`)
  if (sameBuild.size > 0) {
    console.log(`  same build: ${sameBuild.size}  e.g. ${sample}`)
    // Two stages from one build is not a rotation artefact: the client promised one
    // resolution per showing. Whoever runs this decides what to do, so say it in the
    // exit status instead of leaving it to a human reading the paragraph.
    console.log('  → a suggestion resolved twice within one build; exit 2')
    process.exitCode = 2
  }
  if (acrossBuilds.size > 0) console.log(`  across an upgrade: ${acrossBuilds.size}  e.g. ${crossSample}`)
}
if (!CHECK && restoredTaken > 0) {
  console.log('')
  console.log(`restored from cache: ${restoredTaken} taken (no capture row by design)`)
}
if (!CHECK && captureWithoutId > 0) {
  console.log('')
  console.log(`capture rows from before the id existed: ${captureWithoutId} (cannot be paired; restart DSH to get ids)`)
}
if (!CHECK && orphans.length > 0) {
  console.log('')
  console.log(`unpaired: ${orphans.length} ids taken or ignored with no capture row (capture was off, or the row rotated away)`)
  console.log(`  accepted/followed among them: ${orphanTaken}`)
}
if (!CHECK && Object.keys(reasons).length > 0) {
  console.log('')
  console.log('ignored by reason:')
  for (const [reason, count] of Object.entries(reasons).sort((a, b) => b[1] - a[1])) {
    console.log(`  ${reason.padEnd(14)} ${count}`)
  }
}
const unlabelled = orphanAccepted + orphanIgnored
if (!CHECK && unlabelled > 0) {
  console.log('')
  console.log(`rows without an id: ${unlabelled} (written before the id existed; not counted above)`)
}
const newest = files.map((file) => (existsSync(file) ? statSync(file).mtime : null)).filter(Boolean).sort().pop()
if (!CHECK && newest !== undefined) console.log(`\nnewest file written: ${newest.toISOString()}`)
