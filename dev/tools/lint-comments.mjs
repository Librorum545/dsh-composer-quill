#!/usr/bin/env node
/**
 * One style rule, mechanically checkable: a block comment that sits *inside* a call's
 * argument list gets an empty line above it.
 *
 *     render(item, {
 *       // good: the reason is separated from the argument above it
 *       value,
 *     })
 *
 *     render(item, {
 *       value,
 *       // bad: this reads as decoration of `value`
 *       name,
 *     })
 *
 * Only the shape is judged — the previous non-blank character is `(` or `,`, the comment
 * starts on a later line, and the line directly above it is not empty. Comment *content*
 * is never inspected, so the tool cannot argue about wording.
 *
 * `--max=N` tolerates N findings (default 0); `--list` prints all of them; `--dir=` scans
 * another tree, which is how the unit test covers it without touching the workspace.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Directories whose contents are never scanned. */
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.npm-cache', '__pycache__', '_arms', 'corpus'])

/** Only these extensions carry the style this tool enforces. */
const SOURCE_EXTENSIONS = ['.mjs', '.js']

function extensionOf(name) {
  const at = name.lastIndexOf('.')
  return at <= 0 ? '' : name.slice(at)
}

function walk(root, current = root, found = []) {
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue
      walk(root, join(current, entry.name), found)
      continue
    }
    if (!entry.isFile()) continue
    if (!SOURCE_EXTENSIONS.includes(extensionOf(entry.name))) continue
    found.push(join(current, entry.name))
  }
  return found
}

/**
 * Findings for one source text: `[{ line }]`, 1-based.
 *
 * One forward pass; strings, template literals and comments are skipped so their
 * punctuation cannot fake or restart an argument list. `previous` is the last significant
 * character outside comments and strings — that is what decides "inside a call".
 */
export function findUnspacedComments(text) {
  const findings = []
  let index = 0
  let line = 1
  let previous = ''
  let previousOffset = -1

  const advance = (count) => {
    for (let step = 0; step < count && index < text.length; step += 1) {
      if (text[index] === '\n') line += 1
      index += 1
    }
  }

  while (index < text.length) {
    const char = text[index]

    if (char === '/' && text[index + 1] === '/') {
      while (index < text.length && text[index] !== '\n') advance(1)
      continue
    }

    if (char === '/' && text[index + 1] === '*') {
      const startOffset = index
      const startLine = line
      const isDoc = text.startsWith('/**', index)
      advance(2)
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) advance(1)
      advance(2)

      const sameLineAsArgument = previousOffset >= 0 && text.lastIndexOf('\n', startOffset - 1) < previousOffset
      if (!isDoc && !sameLineAsArgument && (previous === '(' || previous === ',')) {
        const above = text.slice(previousOffset + 1, startOffset)
        // One newline means "the next line"; two mean a blank line separates them.
        if (!above.includes('\n\n')) findings.push({ line: startLine })
      }
      continue
    }

    if (char === '"' || char === "'" || char === '`') {
      const quote = char
      advance(1)
      while (index < text.length) {
        if (text[index] === '\\') {
          advance(2)
          continue
        }
        if (text[index] === quote) {
          advance(1)
          break
        }
        advance(1)
      }
      previous = quote
      previousOffset = index - 1
      continue
    }

    if (char.trim() !== '') {
      previous = char
      previousOffset = index
    }
    advance(1)
  }

  return findings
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
  const root = dirArg === undefined ? join(dirname(fileURLToPath(import.meta.url)), '..', '..') : dirArg.slice('--dir='.length)
  const rawMax = process.argv.find((item) => item.startsWith('--max='))?.slice('--max='.length)
  const max = rawMax === undefined ? 0 : Number(rawMax)
  const list = process.argv.includes('--list')

  const files = walk(root)
  const hits = []
  for (const file of files) {
    for (const finding of findUnspacedComments(readFileSync(file, 'utf8'))) {
      hits.push({ file: relative(root, file).split(sep).join('/'), line: finding.line })
    }
  }

  if (list) for (const hit of hits) console.log(`${hit.file}:${hit.line}`)
  const limit = Number.isFinite(max) ? max : 0
  if (hits.length > limit) {
    console.error(`comments: ${hits.length} block comments follow an argument with no blank line above (max ${limit})`)
    for (const hit of hits.slice(0, 10)) console.error(`  ${hit.file}:${hit.line}`)
    if (hits.length > 10) console.error(`  … and ${hits.length - 10} more (--list)`)
    process.exitCode = 1
  } else {
    console.log(`comments: ${hits.length} unspaced block comments (max ${limit}), ${files.length} files scanned`)
  }
}
