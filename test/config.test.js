
/**
 * Configuration defaults, git candidate discovery and the `/cr` grammar.
 */

import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { DEFAULT_CONFIG, gitBinaryCandidates, normalizeConfig } from '../src/config.js'
import { parseCrInput } from '../src/command-parse.js'
import { forcedConfig } from '../src/git-exec.js'
import { resolveDshHome } from '../src/runtime.js'

test('normalization fills defaults from an empty row', () => {
  const config = normalizeConfig(undefined)
  assert.equal(config.autoSave.enabled, DEFAULT_CONFIG.autoSave.enabled)
  assert.equal(config.autoSave.intervalMinutes, 30)
  assert.equal(config.preTurn.keepTemps, 5)
  assert.equal(config.restore.autoBackup, true)
  assert.deepEqual(config.extraExcludes, [])
})

test('normalization rejects nonsense without throwing', () => {
  const config = normalizeConfig({
    dataDir: '',
    gitBinary: 'C:\\Tools\\Git\\cmd\\git.exe',
    autoSave: { enabled: 'yes', intervalMinutes: -4 },
    preTurn: { keepTemps: 2.5, maxMs: 'soon' },
    extraExcludes: ['build/', 42, ''],
  })
  assert.equal(config.dataDir, null)
  assert.equal(config.gitBinary, 'C:\\Tools\\Git\\cmd\\git.exe')
  assert.equal(config.autoSave.enabled, true, 'a non-boolean falls back to the default')
  assert.equal(config.autoSave.intervalMinutes, 30)
  assert.equal(config.preTurn.keepTemps, 5)
  assert.equal(config.preTurn.maxMs, 8000)
  assert.deepEqual(config.extraExcludes, ['build/'])
})

test('the data root follows DSH_HOME and then ~/.dsh', () => {
  assert.equal(resolveDshHome({ DSH_HOME: 'D:\\custom' }), 'D:\\custom')
  assert.equal(resolveDshHome({}, () => 'C:\\fake-home'), join('C:\\fake-home', '.dsh'))
  assert.equal(resolveDshHome({ DSH_HOME: '' }, () => homedir()), join(homedir(), '.dsh'))
})

test('submodule protection is on unless explicitly disabled', () => {
  assert.equal(normalizeConfig({}).protect.submodules, true)
  assert.equal(normalizeConfig({ protect: { submodules: false } }).protect.submodules, false)
  assert.equal(normalizeConfig({ protect: { submodules: 'nope' } }).protect.submodules, true, 'a bad value falls back to safe')
})

test('extraExcludes keeps only usable strings and defaults to empty', () => {
  assert.deepEqual(normalizeConfig({}).extraExcludes, [])
  assert.deepEqual(
    normalizeConfig({ extraExcludes: ['dist/', '', 7, null, 'artifacts'] }).extraExcludes,
    ['dist/', 'artifacts'],
  )
})

test('git candidates are platform-specific', () => {
  const posix = gitBinaryCandidates('linux')
  assert.equal(posix[0], 'git')
  assert.equal(posix.includes('/usr/bin/git'), true)
  assert.equal(posix.includes('/usr/local/bin/git'), true)
  assert.equal(posix.some(candidate => candidate.includes('\\')), false, 'no Windows paths on POSIX')

  const mac = gitBinaryCandidates('darwin')
  assert.equal(mac.includes('/opt/homebrew/bin/git'), true)
  assert.equal(mac.some(candidate => candidate.includes('\\')), false)

  const windows = gitBinaryCandidates('win32')
  assert.equal(windows.includes('C:\\Program Files\\Git\\cmd\\git.exe'), true)
  assert.equal(windows.some(candidate => candidate.startsWith('/usr/')), false)
})

test('core.fileMode stays native on POSIX and is forced only on Windows', () => {
  const posix = forcedConfig('linux')
  assert.equal(posix.some(entry => entry.startsWith('core.fileMode')), false, 'the +x bit must survive')
  assert.equal(posix.some(entry => entry.startsWith('core.symlinks')), false)
  assert.equal(posix.some(entry => entry.startsWith('core.longpaths')), false)
  assert.equal(posix.some(entry => entry === 'core.autocrlf=false'), true)

  const windows = forcedConfig('win32')
  assert.equal(windows.includes('core.fileMode=false'), true)
  assert.equal(windows.includes('core.symlinks=false'), true)
  assert.equal(windows.includes('core.longpaths=true'), true)
})

test('the /cr grammar owns its subcommands', () => {
  assert.deepEqual(parseCrInput(''), { verb: 'help' })
  assert.deepEqual(parseCrInput('   '), { verb: 'help' })
  assert.deepEqual(parseCrInput('init'), { verb: 'init' })
  assert.deepEqual(parseCrInput('  INIT  '), { verb: 'init' })
  assert.deepEqual(parseCrInput('Save  Keep This Casing'), { verb: 'save', label: 'Keep This Casing' })
  assert.deepEqual(parseCrInput('init now'), { verb: 'invalid', reason: 'init takes no arguments' })
  assert.deepEqual(parseCrInput('save'), { verb: 'save', label: null })
  assert.deepEqual(parseCrInput('save  before refactor  '), { verb: 'save', label: 'before refactor' })
  assert.deepEqual(parseCrInput('status'), { verb: 'status' })
  assert.deepEqual(parseCrInput('log'), { verb: 'log', count: 20 })
  assert.deepEqual(parseCrInput('log 5'), { verb: 'log', count: 5 })
  assert.equal(parseCrInput('log 0').verb, 'invalid')
  assert.equal(parseCrInput('log 500').verb, 'invalid')
})

test('restore requires both a node and a known mode', () => {
  assert.deepEqual(parseCrInput('restore n_1 fs_only'), { verb: 'restore', nodeId: 'n_1', mode: 'fs_only' })
  assert.deepEqual(parseCrInput('restore n_1 hard'), { verb: 'restore', nodeId: 'n_1', mode: 'hard' })
  assert.deepEqual(parseCrInput('restore n_1 distilled'), { verb: 'restore', nodeId: 'n_1', mode: 'distilled' })
  assert.equal(parseCrInput('restore n_1').verb, 'invalid')
  assert.equal(parseCrInput('restore n_1 nope').verb, 'invalid')
  assert.equal(parseCrInput('restore n_1 hard extra').verb, 'invalid')
  assert.equal(parseCrInput('nonsense').verb, 'unknown')
  assert.equal(parseCrInput('1bad').verb, 'invalid')
})

test('rename needs a node and a non-empty label, and keeps inner spaces', () => {
  assert.deepEqual(parseCrInput('rename n_1 before the refactor'), {
    verb: 'rename',
    nodeId: 'n_1',
    label: 'before the refactor',
  })
  assert.equal(parseCrInput('rename n_1').verb, 'invalid')
  assert.equal(parseCrInput('rename').verb, 'invalid')
  assert.deepEqual(parseCrInput('rename n_1 x'), { verb: 'rename', nodeId: 'n_1', label: 'x' })
})

test('redo carries the steering tail verbatim', () => {
  assert.deepEqual(parseCrInput('redo'), { verb: 'redo', steering: null })
  assert.deepEqual(parseCrInput('redo   use the streaming api  '), {
    verb: 'redo',
    steering: 'use the streaming api',
  })
})

test('open takes no arguments', () => {
  assert.deepEqual(parseCrInput('open'), { verb: 'open' })
  assert.equal(parseCrInput('open now').verb, 'invalid')
})

test('delete and purge parse into their own verbs', () => {
  assert.deepEqual(parseCrInput('delete n_1'), { verb: 'delete', nodeId: 'n_1' })
  assert.equal(parseCrInput('delete').verb, 'invalid')
  assert.equal(parseCrInput('delete n_1 n_2').verb, 'invalid')

  assert.deepEqual(parseCrInput('purge current'), { verb: 'purge', target: 'current' })
  assert.deepEqual(parseCrInput('purge others'), { verb: 'purge', target: 'others' })
  assert.deepEqual(parseCrInput('purge session-abc'), { verb: 'purge', target: 'session-abc' })
  assert.equal(parseCrInput('purge').verb, 'invalid')
  assert.equal(parseCrInput('purge a b').verb, 'invalid')
})
