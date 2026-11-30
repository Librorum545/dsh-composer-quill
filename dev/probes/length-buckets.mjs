/**
 * Re-bucket a graded run by suggestion length, without spending another model call.
 *
 *   node dev/probes/length-buckets.mjs dev/probes/score-new.json [dev/probes/regress-new.json]
 *
 * The optional second file backfills `agree` for runs graded before score.mjs started
 * recording it; rows are matched by position, which holds because both files come from
 * the same replay in the same order (check the printed alignment before trusting it).
 */
import fs from 'node:fs'

const [scorePath, regressPath] = process.argv.slice(2)
if (!scorePath) {
  console.log('usage: node dev/probes/length-buckets.mjs <score.json> [regress.json]')
  process.exit(1)
}

const score = JSON.parse(fs.readFileSync(scorePath, 'utf8'))
const rows = (score.rows ?? []).filter((row) => !row.error)

if (regressPath) {
  const regress = JSON.parse(fs.readFileSync(regressPath, 'utf8'))
  const source = Array.isArray(regress) ? regress : (regress.rows ?? [])
  // The same case is replayed several times, so position is ambiguous once a grading
  // fails; key on "case id + which run of that case" instead.
  const seen = new Map()
  const index = new Map()
  for (const row of source) {
    const n = (seen.get(row.id) ?? 0) + 1
    seen.set(row.id, n)
    index.set(`${row.id}#${n}`, row)
  }
  const counts = new Map()
  let missed = 0
  for (const row of rows) {
    const n = (counts.get(row.id) ?? 0) + 1
    counts.set(row.id, n)
    const from = index.get(`${row.id}#${n}`)
    if (from === undefined) {
      missed += 1
      continue
    }
    if (row.agree === null || row.agree === undefined) {
      const value = Number(from.agree)
      row.agree = Number.isFinite(value) ? value : null
    }
  }
  for (const row of rows) {
    if (!Number.isFinite(row.chars)) row.chars = Array.from(String(row.suggestion ?? '')).length
  }
  if (missed > 0) {
    console.log(`!! ${missed} graded rows had no matching replay row — their agree stays empty`)
  }
  console.log(`joined ${rows.length - missed}/${rows.length} graded rows against ${regressPath}`)
}

const LENGTH_BUCKETS = [
  { label: '<=6', max: 6 },
  { label: '7-12', max: 12 },
  { label: '13-25', max: 25 },
  { label: '26+', max: Number.POSITIVE_INFINITY },
]
const label = (chars) => (LENGTH_BUCKETS.find((bucket) => chars <= bucket.max) ?? LENGTH_BUCKETS[0]).label
const mean = (values) => (values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length)
const pct = (part, whole) => `${((whole === 0 ? 0 : part / whole) * 100).toFixed(1)}%`

const triggered = rows.filter((row) => String(row.suggestion ?? '').trim() !== '')
console.log(`\n${scorePath}: ${rows.length} graded, ${triggered.length} triggered\n`)
console.log(`${'length'.padEnd(9)}${'rows'.padEnd(6)}${'hard'.padEnd(14)}${'agree'.padEnd(14)}`)

for (const bucket of LENGTH_BUCKETS) {
  const rowsIn = triggered.filter((row) => label(Array.from(String(row.suggestion)).length) === bucket.label)
  const hard = rowsIn.filter((row) => Number(row.overall) <= 2)
  const agreed = rowsIn.filter((row) => Number.isFinite(row.agree))
  console.log(
    `${bucket.label.padEnd(9)}${String(rowsIn.length).padEnd(6)}` +
      `${`${hard.length}/${rowsIn.length} ${pct(hard.length, rowsIn.length)}`.padEnd(14)}` +
      `${agreed.length === 0 ? '-' : `${mean(agreed.map((row) => row.agree)).toFixed(2)} (${agreed.length})`}`,
  )
}

const allAgreed = triggered.filter((row) => Number.isFinite(row.agree))
console.log(
  `\npooled: hard ${triggered.filter((row) => Number(row.overall) <= 2).length}/${triggered.length} = ` +
    `${pct(triggered.filter((row) => Number(row.overall) <= 2).length, triggered.length)}, ` +
    `mean agree ${allAgreed.length === 0 ? '-' : mean(allAgreed.map((row) => row.agree)).toFixed(2)}\n`,
)
