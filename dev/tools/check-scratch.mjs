#!/usr/bin/env node
/**
 * Scratch scripts are the ones named `_*`: they are gitignored on purpose, they get
 * written in a hurry, and they are the code most likely to be wrong in a way that
 * only shows up when it runs against a real log.
 *
 * Two rules, both cheap enough to run on every commit:
 *
 *   1. they live in `dev/probes/` — a stray `_x.mjs` next to the sources is invisible
 *      to the next person and one `git add -A` away from being committed by accident;
 *   2. they parse — `node --check` for JS, `compile()` for Python, `bash -n` for shell.
 *
 * `--dir=<root>` points the same checks at a throwaway tree, which is how the unit test
 * covers them without touching the real workspace.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

/** Where scratch scripts are allowed to live, relative to the scanned root. */
export const SCRATCH_HOME = join('dev', 'probes')

/** Directories that never hold scratch scripts worth checking. */
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.npm-cache', '__pycache__'])

const SCRIPT_EXTENSIONS = new Set(['.mjs', '.js', '.py', '.sh'])

/** A scratch file is one whose name starts with an underscore. */
export const isScratch = (name) => name.startsWith('_') && SCRIPT_EXTENSIONS.has(extensionOf(name))

function extensionOf(name) {
  const at = name.lastIndexOf('.')
  return at <= 0 ? '' : name.slice(at)
}

/** Every file under `root`, as paths relative to it. */
function walk(root, current = root, found = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(root, join(current, entry.name), found)
      continue
    }
    if (!entry.isFile()) continue
    found.push(relative(root, join(current, entry.name)).split(sep).join('/'))
  }
  return found
}

/** The parser's verdict for one file: `null` when it parses. */
function syntaxProblem(file) {
  const extension = extensionOf(file)
  const run = extension === '.py'
    ? spawnSync('python', ['-c', 'import sys; compile(open(sys.argv[1], encoding="utf-8").read(), sys.argv[1], "exec")', file], { encoding: 'utf8' })
    : extension === '.sh'
      ? spawnSync('bash', ['-n', file], { encoding: 'utf8' })
      : spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (run.status === 0) return null
  // A missing interpreter is not a syntax problem: say so instead of pretending.
  if (run.error !== undefined && run.error !== null) return `${run.error.message}`
  const text = `${run.stderr ?? ''}${run.stdout ?? ''}`.trim().split('\n').filter((line) => line.trim() !== '')
  return text.slice(0, 4).join('\n') || `exited ${run.status}`
}

/**
 * Scan one tree. Returns `{ strays, checked, broken }` so the caller can print and decide;
 * the CLI below turns anything non-empty into a non-zero exit.
 */
export function checkScratch(root) {
  const files = walk(root)
  const strays = []
  const checked = []
  const broken = []

  // Paths are normalised to `/` while walking, so the tail is taken with the
  // same separator the scan produced rather than `path.sep`.
  const homePrefix = `${SCRATCH_HOME.split(sep).join('/')}/`
  for (const file of files) {
    const name = file.split('/').pop() ?? ''
    if (!isScratch(name)) continue
    const inHome = file.startsWith(homePrefix)
    if (!inHome) {
      strays.push(file)
      continue
    }
    checked.push(file)
    const problem = syntaxProblem(join(root, file))
    if (problem !== null) broken.push({ file, problem })
  }

  return { strays, checked, broken }
}

const invokedDirectly = (() => {
  const entry = process.argv[1]
  if (typeof entry !== 'string' || entry === '') return false
  try {
    return statSync(entry).isFile() && fileURLToPath(import.meta.url) === entry
  } catch {
    return false
  }
})()

if (invokedDirectly) {
  const dirArg = process.argv.find((item) => item.startsWith('--dir='))
  const root = dirArg === undefined
    ? join(dirname(fileURLToPath(import.meta.url)), '..', '..')
    : dirArg.slice('--dir='.length)

  const { strays, checked, broken } = checkScratch(root)

  for (const file of strays) {
    console.error(`scratch script outside dev/probes/: ${file}`)
  }
  for (const { file, problem } of broken) {
    console.error(`scratch script does not parse: ${file}`)
    console.error(problem.split('\n').map((line) => `  ${line}`).join('\n'))
  }

  if (strays.length > 0 || broken.length > 0) {
    process.exitCode = 1
  } else {
    console.log(`scratch: ${checked.length} checked, 0 strays, 0 broken`)
  }
}
