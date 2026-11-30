/**
 * Compare two graded runs at equal coverage.
 *
 * Smart Compose picks a per-model confidence threshold so both models trigger at the
 * same rate before comparing quality (KDD'19 §3.4). We have no log-probability, so the
 * closest honest equivalent is to compare only the rows where *both* arms actually
 * showed something: an arm that stays silent cannot be blamed for what it never showed,
 * and a pooled hard rate hides that difference.
 *
 *   node dev/probes/coverage.mjs dev/probes/score-base17.json dev/probes/score-new.json
 */
import fs from 'node:fs'

const [basePath, nextPath] = process.argv.slice(2)
if (!basePath || !nextPath) {
  console.log('usage: node dev/probes/coverage.mjs <base.json> <new.json>')
  process.exit(1)
}

const load = (path) => {
  const file = JSON.parse(fs.readFileSync(path, 'utf8'))
  const rows = (file.rows ?? []).filter((row) => !row.error)
  const seen = new Map()
  for (const row of rows) {
    const n = (seen.get(row.id) ?? 0) + 1
    seen.set(row.id, n)
    row.key = `${row.id}#${n}`
    row.triggered = row.triggered === true || String(row.suggestion ?? '').trim() !== ''
    row.hard = Number(row.overall) <= 2
  }
  return { name: path.split(/[\\/]/).pop(), rows, byKey: new Map(rows.map((row) => [row.key, row])) }
}

const base = load(basePath)
const next = load(nextPath)
const pct = (part, whole) => `${((whole === 0 ? 0 : part / whole) * 100).toFixed(1)}%`

const arm = (file) => {
  const triggered = file.rows.filter((row) => row.triggered)
  const hard = file.rows.filter((row) => row.hard)
  const hardTriggered = triggered.filter((row) => row.hard)
  const silent = file.rows.length - triggered.length
  return {
    name: file.name,
    rows: file.rows.length,
    triggered: triggered.length,
    silent,
    triggerRate: pct(triggered.length, file.rows.length),
    hard,
    hardTriggered,
    hardRate: pct(hard.length, file.rows.length),
    hardRateTriggered: pct(hardTriggered.length, triggered.length),
  }
}

const a = arm(base)
const b = arm(next)

// Paired, at equal coverage: only the rows both arms showed.
let both = 0
let bothHardBase = 0
let bothHardNext = 0
let onlyBase = 0
let onlyBaseHard = 0
let onlyNext = 0
let onlyNextHard = 0
let neither = 0
for (const [key, row] of base.byKey) {
  const other = next.byKey.get(key)
  if (!other) continue
  if (row.triggered && other.triggered) {
    both += 1
    if (row.hard) bothHardBase += 1
    if (other.hard) bothHardNext += 1
  } else if (row.triggered) {
    onlyBase += 1
    if (row.hard) onlyBaseHard += 1
  } else if (other.triggered) {
    onlyNext += 1
    if (other.hard) onlyNextHard += 1
  } else {
    neither += 1
  }
}

const line = (label, value) => console.log(`${label.padEnd(26)}${value}`)
console.log('\n=== each arm on its own ===')
for (const item of [a, b]) {
  console.log(`\n${item.name}`)
  line('  rows graded', item.rows)
  line('  triggered / silent', `${item.triggered} / ${item.silent}`)
  line('  coverage (trigger rate)', item.triggerRate)
  line('  hard, pooled', `${item.hard.length}/${item.rows} = ${item.hardRate}`)
  line('  hard, among triggered', `${item.hardTriggered.length}/${item.triggered} = ${item.hardRateTriggered}`)
}

console.log('\n=== paired, at equal coverage (both arms showed a suggestion) ===')
line('  rows in both arms', both)
line(`  hard ${a.name}`, `${bothHardBase}/${both} = ${pct(bothHardBase, both)}`)
line(`  hard ${b.name}`, `${bothHardNext}/${both} = ${pct(bothHardNext, both)}`)
console.log('\n  rows only one arm showed:')
line(`  only ${a.name}`, `${onlyBase} (hard ${onlyBaseHard})`)
line(`  only ${b.name}`, `${onlyNext} (hard ${onlyNextHard})`)
line('  neither showed', neither)
console.log(
  '\nRead the paired rows first: the pooled rates move with coverage, and coverage is a\n' +
    'product decision (silence is a legal answer), not a quality signal.\n',
)
