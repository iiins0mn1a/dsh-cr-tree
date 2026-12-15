/**
 * Snapshot exclusion policy.
 *
 * The shadow repository protects two kinds of paths:
 *   - the built-in `.git` rules, which must never be snapshotted or cleaned;
 *   - user and node paths (`dist/`, `build/results/`, a submodule, …).
 *
 * Every pattern written to `info/exclude` is absolute (`/results`) so it only
 * matches at the workspace root and never somewhere deeper by accident.
 *
 * Restore unions four sources instead of taking the node's list alone: a path
 * the user protected *after* a node was created must still be protected when
 * that older node is restored, otherwise `git clean -fd` deletes it.
 */

/** Always present, whatever the configuration says. */
export const BUILTIN_EXCLUDES = Object.freeze(['.git/', '.git', '/.git/', '/.git'])

/** Header written above the managed block; the whole file is generated. */
export const EXCLUDE_HEADER = '# cr-tree: generated from the plugin configuration — do not edit by hand'

/**
 * Canonicalize one configured path.
 *
 * Backslashes become `/`, a leading `./` and any leading/trailing slashes are
 * dropped, and `..` segments are refused (gitignore has no meaning for them).
 * @param {unknown} raw
 * @returns {string | null} `results` for `.\\results\\`, or null when unusable
 */
export function normalizeExcludePath(raw) {
  if (typeof raw !== 'string') return null
  // Newlines and NUL are the injection vector for `info/exclude`: a value like
  // `foo\n!/.git/` would add a second, negating pattern to the generated file.
  if (/[\0\r\n]/u.test(raw)) return null
  let value = raw.trim().replace(/\\/gu, '/')
  if (value.length === 0) return null
  // Negation patterns would re-include a built-in we must keep excluded.
  if (value.startsWith('!')) return null
  value = value.replace(/^\.\//u, '')
  value = value.replace(/^\/+/u, '').replace(/\/+$/u, '')
  if (value.length === 0) return null
  if (value.split('/').some(part => part === '.' || part === '..')) return null
  return value
}

/**
 * Normalize a configured list into absolute ignore patterns.
 * `['dist/', 'build/results', 'artifacts\\']` → `['/dist', '/build/results', '/artifacts']`.
 * @param {readonly unknown[] | null | undefined} input
 * @returns {string[]}
 */
export function normalizeExcludes(input) {
  const out = []
  const seen = new Set()
  for (const raw of input ?? []) {
    const path = normalizeExcludePath(raw)
    if (path === null) continue
    const pattern = `/${path}`
    if (seen.has(pattern)) continue
    seen.add(pattern)
    out.push(pattern)
  }
  return out
}

/**
 * Union several pattern groups, keeping the order they were given in.
 * Every group is normalized again, so a stored node list stays idempotent.
 * @param {...(readonly string[] | null | undefined)} groups
 * @returns {string[]}
 */
export function composeExcludes(...groups) {
  const out = []
  const seen = new Set()
  for (const group of groups) {
    for (const raw of group ?? []) {
      // Re-normalize instead of trusting the caller's string: this is the last
      // stop before the patterns reach `info/exclude`.
      const path = normalizeExcludePath(raw)
      if (path === null) continue
      const pattern = `/${path}`
      if (seen.has(pattern)) continue
      seen.add(pattern)
      out.push(pattern)
    }
  }
  return out
}

/**
 * @param {readonly string[]} patterns
 * @returns {string} the complete `info/exclude` document
 */
export function renderExcludeFile(patterns) {
  // Built-ins are trusted constants and stay verbatim; only caller-supplied
  // patterns go through normalization (and its injection filter).
  const merged = []
  for (const entry of [...BUILTIN_EXCLUDES, ...composeExcludes(patterns)]) {
    if (merged.includes(entry)) continue
    merged.push(entry)
  }
  return `\n${EXCLUDE_HEADER}\n${merged.join('\n')}\n`
}

