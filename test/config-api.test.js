/**
 * `/cr-tree/config`: the read-only status endpoint and the guarded writer.
 *
 * The writer is exercised through the real `registerPost` gate, so the CSRF
 * behaviour of Batch 1 is part of this contract rather than a separate concern.
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createHttpSurface } from '../src/http.js'
import { readUserConfig, userConfigPath, verifyGitBinary, writeUserConfig } from '../src/user-config.js'

function fakeServer() {
  const routes = new Map()
  return {
    routes,
    register(route) {
      routes.set(route.path, route)
      return () => routes.delete(route.path)
    },
  }
}

function fakeRequest(method, url, body, headers = {}) {
  const request = new EventEmitter()
  request.method = method
  request.url = url
  request.destroy = () => {}
  request.headers = {
    'content-type': 'application/json',
    'x-cr-tree-client': '1',
    host: '127.0.0.1:60794',
    ...headers,
  }
  if (body !== undefined) {
    queueMicrotask(() => {
      request.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)))
      request.emit('end')
    })
  } else {
    queueMicrotask(() => request.emit('end'))
  }
  return request
}

function fakeResponse() {
  const out = { status: 0, headers: {}, body: null }
  return {
    out,
    writeHead(status, headers) {
      out.status = status
      out.headers = headers ?? {}
    },
    end(body) {
      out.body = body === undefined ? null : String(body)
    },
    on() {},
  }
}

const STATE = Object.freeze({
  gitBinary: null,
  resolvedGit: 'C:\\Git\\cmd\\git.exe',
  gitVersion: 'git version 2.47.0',
  gitError: null,
})

function surface(overrides = {}) {
  const server = fakeServer()
  const calls = []
  const http = createHttpSurface({
    server,
    readState: async () => ({ initialized: true }),
    readConfig: async () => STATE,
    writeConfig: async (body) => {
      calls.push(body)
      if (typeof body.gitBinary === 'string' && body.gitBinary.startsWith('bad')) {
        const error = new Error('cr-tree: not git')
        error.code = 'CR_INVALID_GIT_BINARY'
        throw error
      }
      return { ...STATE, gitBinary: body.gitBinary ?? null }
    },
    ...overrides,
  })
  return { server, http, calls }
}

test('GET config reports the effective git', async () => {
  const { server, http } = surface()
  const res = fakeResponse()
  await server.routes.get('/cr-tree/config').handler(fakeRequest('GET', '/cr-tree/config'), res)
  assert.equal(res.out.status, 200)
  assert.equal(JSON.parse(res.out.body).resolvedGit, STATE.resolvedGit)
  http.dispose()
})

test('HEAD config carries headers but no body', async () => {
  const { server, http } = surface()
  const request = fakeRequest('HEAD', '/cr-tree/config')
  const res = fakeResponse()
  res.req = request
  await server.routes.get('/cr-tree/config').handler(request, res)
  assert.equal(res.out.status, 200)
  assert.equal(res.out.body, null)
  http.dispose()
})

test('the writer inherits the CSRF gate', async () => {
  const { server, http } = surface()
  const route = server.routes.get('/cr-tree/config')

  const plain = fakeResponse()
  await route.handler(fakeRequest('POST', '/cr-tree/config', { gitBinary: 'git' }, { 'content-type': 'text/plain' }), plain)
  assert.equal(plain.out.status, 415)

  const noHeader = fakeResponse()
  await route.handler(fakeRequest('POST', '/cr-tree/config', { gitBinary: 'git' }, { 'x-cr-tree-client': undefined }), noHeader)
  assert.equal(noHeader.out.status, 403)

  const crossSite = fakeResponse()
  await route.handler(fakeRequest('POST', '/cr-tree/config', { gitBinary: 'git' }, { origin: 'https://evil.example' }), crossSite)
  assert.equal(crossSite.out.status, 403)
  http.dispose()
})

test('a rejected binary answers 400 with its reason', async () => {
  const { server, http, calls } = surface()
  const res = fakeResponse()
  await server.routes.get('/cr-tree/config').handler(
    fakeRequest('POST', '/cr-tree/config', { gitBinary: 'bad-path' }),
    res,
  )
  assert.equal(res.out.status, 400)
  assert.equal(JSON.parse(res.out.body).code, 'CR_INVALID_GIT_BINARY')
  assert.deepEqual(calls, [{ gitBinary: 'bad-path' }])
  http.dispose()
})

test('a valid binary returns the fresh state', async () => {
  const { server, http } = surface()
  const res = fakeResponse()
  await server.routes.get('/cr-tree/config').handler(
    fakeRequest('POST', '/cr-tree/config', { gitBinary: 'C:\\Git\\cmd\\git.exe' }),
    res,
  )
  assert.equal(res.out.status, 200)
  assert.equal(JSON.parse(res.out.body).gitBinary, 'C:\\Git\\cmd\\git.exe')
  http.dispose()
})

test('verifyGitBinary accepts a real git and rejects nonsense', async () => {
  const ok = await verifyGitBinary('git')
  assert.match(ok.version, /^git version\b/iu)
  await assert.rejects(verifyGitBinary('cr-tree-not-a-real-git'), (error) => {
    assert.equal(error.code, 'CR_INVALID_GIT_BINARY')
    return true
  })
  await assert.rejects(verifyGitBinary('git\n--help'), (error) => {
    assert.equal(error.code, 'CR_INVALID_GIT_BINARY')
    return true
  })
})

test('verifyGitBinary rejects an executable whose basename is not git', async () => {
  await assert.rejects(verifyGitBinary(process.execPath), (error) => {
    assert.equal(error.code, 'CR_INVALID_GIT_BINARY')
    assert.match(error.message, /not a git executable/u)
    return true
  })
})

test('the user config round-trips and clears atomically', async t => {
  const root = await mkdtemp(join(tmpdir(), 'cr-usercfg-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  assert.deepEqual(await readUserConfig(root), { gitBinary: null })
  await writeUserConfig(root, { gitBinary: '  C:\\Git\\git.exe  ' })
  assert.deepEqual(await readUserConfig(root), { gitBinary: 'C:\\Git\\git.exe' })
  const onDisk = JSON.parse(await readFile(userConfigPath(root), 'utf8'))
  assert.deepEqual(onDisk, { gitBinary: 'C:\\Git\\git.exe' })

  await writeUserConfig(root, { gitBinary: null })
  assert.deepEqual(await readUserConfig(root), { gitBinary: null })
})
