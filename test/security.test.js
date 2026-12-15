/**
 * Batch 1 hardening: injection, traversal and approval-scope boundaries.
 *
 * Each case here corresponds to a concrete escape that used to be possible:
 * a newline in an exclude, a `..` in `.gitmodules`, a home-directory mention in
 * an approval request, or a symlink pointing out of the trial directory.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DEFAULT_CONFIG, normalizeConfig } from '../src/config.js'
import { assertSessionId, sessionPaths } from '../src/dirs.js'
import { composeExcludes, normalizeExcludePath, renderExcludeFile } from '../src/excludes.js'
import { createTrialApprovals, hasHomeReference, isInside } from '../src/parallel-approval.js'
import { detectSubmodules } from '../src/submodules.js'

function scratch(t, prefix) {
  return mkdtemp(join(tmpdir(), prefix)).then((dir) => {
    t.after(() => rm(dir, { recursive: true, force: true }))
    return dir
  })
}

// ---------------------------------------------------------------- excludes

test('an exclude containing a newline, CR or NUL is refused', () => {
  assert.equal(normalizeExcludePath('foo\n!/.git/'), null)
  assert.equal(normalizeExcludePath('foo\r'), null)
  assert.equal(normalizeExcludePath('foo\0bar'), null)
  assert.equal(normalizeExcludePath('results'), 'results')
})

test('composeExcludes re-normalizes instead of trusting the caller', () => {
  const composed = composeExcludes(['dist/', 'foo\n!/.git/', '../escape', '!negation', 'ok'])
  assert.deepEqual(composed, ['/dist', '/ok'])

  const file = renderExcludeFile(['results', 'bad\n!/.git/'])
  assert.equal(file.includes('!/.git/'), false, 'no negation line can be injected')
  assert.equal(file.includes('/results'), true)
})

// ------------------------------------------------------------- .gitmodules

test('.gitmodules paths that escape the workspace are ignored', async (t) => {
  const workspace = await scratch(t, 'cr-gitmodules-')
  await writeFile(join(workspace, '.gitmodules'), [
    '[submodule "a"]',
    '  path = ../../outside',
    '[submodule "b"]',
    '  path = /etc',
    '[submodule "c"]',
    '  path = C:/Windows',
    '[submodule "d"]',
    '  path = nested/repo',
  ].join('\n'), 'utf8')

  const found = await detectSubmodules({ workspace, binary: 'git', timeoutMs: 300 })
  const paths = found.map(entry => entry.path)
  assert.equal(paths.some(path => path.includes('..')), false)
  assert.equal(paths.some(path => path.startsWith('/')), false)
  assert.equal(paths.some(path => /^[A-Za-z]:/u.test(path)), false)
})

// ------------------------------------------------------------ sessionPath

test('sessionPaths rejects traversal and control characters', () => {
  for (const bad of ['../../etc', '..', '.', 'a/b', 'a\\b', 'a\0b', 'a\nb', '', '-dash']) {
    assert.throws(() => sessionPaths('/root', bad), /not a valid session id/u, `accepted ${JSON.stringify(bad)}`)
  }
  const ok = sessionPaths('/root', 'session-abc-123')
  assert.equal(ok.tree, join('/root', 'sessions', 'session-abc-123', 'tree.json'))
  assert.equal(assertSessionId('session-abc-123'), 'session-abc-123')
})

// --------------------------------------------------------------- approvals

test('home-directory and environment references are refused', () => {
  const trialDir = join(tmpdir(), 'cr-home-scope')
  const approvals = createTrialApprovals({ autoApprove: true })
  approvals.register('child-home', { trialDir, parentSessionId: 'p', runId: 'r' })

  const attempts = [
    'write ~/.ssh/config',
    'cat ~\\secrets',
    'cd ~',
    'echo $HOME',
    'echo ${HOME}/.dsh',
    'type %USERPROFILE%\\x',
    '$USERPROFILE\\x',
    '%HOMEPATH%\\x',
  ]
  for (const reason of attempts) {
    assert.equal(approvals.decide({ agent: { id: 'child-home' }, toolName: 'write', reason }), 'rejected', reason)
  }
  assert.equal(hasHomeReference({ reason: 'write ~/x' }), true)
  assert.equal(hasHomeReference({ reason: 'write ./x' }), false, 'a plain relative path is not a home reference')
})

test('bare roots, UNC paths, more env vars and spaced paths are checked', () => {
  const trialDir = join(tmpdir(), 'cr-trial-scope')
  const spacedTrial = join(tmpdir(), 'cr trial scope')
  const approvals = createTrialApprovals({ autoApprove: true })
  approvals.register('child-hard', { trialDir, parentSessionId: 'p', runId: 'r' })
  approvals.register('child-spaced', { trialDir: spacedTrial, parentSessionId: 'p', runId: 'r' })

  const attempts = [
    'run rm -rf /',
    'ls /',
    'cat \\\\server\\share\\evil.txt',
    'type %APPDATA%\\x',
    'echo $APPDATA',
    'write /tmp/outside dir/file.txt',
    'write C:\\Other Dir\\file.txt',
  ]
  for (const reason of attempts) {
    assert.equal(
      approvals.decide({ agent: { id: 'child-hard' }, toolName: 'bash', reason }),
      'rejected',
      reason,
    )
  }
  assert.equal(
    approvals.decide({
      agent: { id: 'child-spaced' },
      toolName: 'write',
      reason: `write ${join(spacedTrial, 'a b.txt')}`,
    }),
    'allowed-once',
    'a path with spaces that stays inside the trial is still allowed',
  )
})

test('a symlink that leaves the trial directory is refused', async (t) => {
  const root = await scratch(t, 'cr-symlink-')
  const trialDir = join(root, 'trial')
  const outside = join(root, 'outside')
  await mkdir(trialDir, { recursive: true })
  await mkdir(outside, { recursive: true })
  try {
    await symlink(outside, join(trialDir, 'escape'), 'junction')
  } catch (error) {
    t.skip(`symlinks unavailable here: ${error.code ?? error.message}`)
    return
  }

  assert.equal(isInside(trialDir, join(outside, 'file.txt')), false)
  // Resolving through the link must land outside the trial.
  assert.equal(isInside(trialDir, join(trialDir, 'escape', 'file.txt')), false)

  const approvals = createTrialApprovals({ autoApprove: true })
  approvals.register('child-link', { trialDir, parentSessionId: 'p', runId: 'r' })
  assert.equal(
    approvals.decide({ agent: { id: 'child-link' }, toolName: 'write', reason: `write ${join(trialDir, 'escape', 'x')}` }),
    'rejected',
  )
  assert.equal(
    approvals.decide({ agent: { id: 'child-link' }, toolName: 'write', reason: `write ${join(trialDir, 'ok.txt')}` }),
    'allowed-once',
  )
})

test('autoApprove:false defers every trial request to the host policy', () => {
  const trialDir = join(tmpdir(), 'cr-auto-approve')
  const decisions = []
  const approvals = createTrialApprovals({ autoApprove: false, onDecision: entry => decisions.push(entry) })
  approvals.register('child-manual', { trialDir, parentSessionId: 'p', runId: 'r' })

  assert.equal(approvals.decide({ agent: { id: 'child-manual' }, toolName: 'write', reason: `write ${join(trialDir, 'a')}` }), null)
  assert.equal(approvals.decide({ agent: { id: 'child-manual' }, toolName: 'bash', reason: 'rm -rf ~' }), null)
  assert.equal(decisions.every(entry => entry.outcome === 'passthrough'), true)

  const defaults = createTrialApprovals()
  defaults.register('child-default', { trialDir, parentSessionId: 'p', runId: 'r' })
  assert.equal(
    defaults.decide({ agent: { id: 'child-default' }, toolName: 'write', reason: `write ${join(trialDir, 'a')}` }),
    null,
    'auto-approval is opt-in',
  )
})

// ------------------------------------------------------------------ config

test('parallel.autoApprove defaults to false and can be explicitly enabled', () => {
  assert.equal(DEFAULT_CONFIG.parallel.autoApprove, false)
  assert.equal(normalizeConfig({}).parallel.autoApprove, false)
  assert.equal(normalizeConfig({ parallel: { autoApprove: true } }).parallel.autoApprove, true)
  assert.equal(normalizeConfig({ parallel: { autoApprove: false } }).parallel.autoApprove, false)
  assert.equal(normalizeConfig({ parallel: { autoApprove: 'nope' } }).parallel.autoApprove, false)
})
