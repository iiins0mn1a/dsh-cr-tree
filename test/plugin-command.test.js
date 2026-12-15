/**
 * The shipped `/cr` command handlers are exercised through the real plugin
 * entry, not only through the parser. This catches handler-level regressions
 * such as an undefined variable referenced only when a node exists.
 */

import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

import { apply } from '../index.js'
import { makeSession } from './helpers.js'

test('/cr log renders a checkpoint label through the real command handler', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'cr-cmd-'))
  const workspace = join(root, 'ws')
  const dataDir = join(root, 'data')
  await mkdir(workspace, { recursive: true })
  await writeFile(join(workspace, 'a.txt'), 'one\n', 'utf8')

  const session = makeSession([
    { role: 'user', text: 'hello' },
    { role: 'assistant', text: 'hi' },
  ])
  let command = null
  const cleanups = []
  const ctx = {
    commands: {
      register(entry) {
        command = entry
        return () => {}
      },
    },
    get: () => undefined,
    on: () => () => {},
    inject: () => () => {},
    effect(fn) {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
    logger: { info() {}, warn() {} },
    workingDirectory: { get: () => workspace },
    sessions: { get: () => session },
    agents: { list: () => [], get: () => undefined },
  }

  apply(ctx, { dataDir, autoSave: { enabled: false }, preTurn: { enabled: false } })
  t.after(async () => {
    for (const dispose of cleanups) dispose()
    await rm(root, { recursive: true, force: true })
  })

  assert.equal(typeof command?.handler, 'function', 'the plugin registered the /cr command')
  const invoke = rawInput => command.handler({
    rawInput,
    agent: { session, model: { current: () => undefined } },
  })

  const init = await invoke('init')
  assert.equal(init.kind, 'success')
  await writeFile(join(workspace, 'a.txt'), 'two\n', 'utf8')
  const saved = await invoke('save first checkpoint')
  assert.equal(saved.kind, 'success')

  const log = await invoke('log 10')
  assert.equal(log.kind, 'success')
  assert.match(log.text, /first checkpoint/u)
  assert.match(log.text, /n_/u)
})
