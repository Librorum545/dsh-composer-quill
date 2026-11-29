// The build stamp and the package version have to be the same string.
//
// They are written in two places by hand during a release, and nothing used to
// compare them: bumping `package.json` and forgetting `client/prelude.js` produced a
// package whose UI says one version and whose tarball says another, and the only
// thing that noticed was a human reading the diff.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (name) => readFileSync(join(root, name), 'utf8')

const pkg = JSON.parse(read('package.json'))
const prelude = read('client/prelude.js')
const client = read('client.js')

const stamp = prelude.match(/const BUILD = '([^']+)'/)
const built = client.match(/const BUILD = '([^']+)'/)

const problems = []
if (stamp === null) problems.push('client/prelude.js has no `const BUILD = \'...\'` line')
if (built === null) problems.push('client.js has no `const BUILD = \'...\'` line (rebuild it)')
if (stamp !== null && stamp[1] !== pkg.version) {
  problems.push(`client/prelude.js says ${stamp[1]}, package.json says ${pkg.version}`)
}
if (built !== null && stamp !== null && built[1] !== stamp[1]) {
  problems.push(`client.js says ${built[1]}, client/prelude.js says ${stamp[1]} (run npm run build:client)`)
}

// The docs quote the version they were written for; a stale one is a lie in the
// same way, but it is prose, so it only warns when the file exists.
const docs = [
  'docs/ARCHITECTURE.md',
  'docs/DEVELOPMENT.md',
  'docs/PROTOCOL.md',
  'docs/REQUEST_STATE_MACHINE.md',
  'docs/REQUEST_TRIGGERS.md',
]
const warnings = []
for (const name of docs) {
  let text = ''
  try {
    text = read(name)
  } catch {
    continue
  }
  const line = text.split('\n').find((row) => row.includes('适用版本'))
  if (line === undefined) continue
  if (!line.includes(pkg.version)) warnings.push(`${name}: ${line.trim()}`)
}

if (problems.length > 0) {
  for (const problem of problems) console.error(`version: ${problem}`)
  process.exit(1)
}
for (const warning of warnings) console.warn(`version: docs mention an older version — ${warning}`)
console.log(`version: ${pkg.version} (package.json, client/prelude.js and client.js agree)`)
