/**
 * The HTTP surface: state JSON plus the SSE wake-up channel.
 *
 * The server is faked at the `register` boundary, so this exercises the real
 * handlers — including that a commit published through `publish()` reaches every
 * subscriber of that session and nobody else's.
 */

import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'

import { createHttpSurface } from '../src/http.js'

function fakeServer() {
  const routes = new Map()
  return {
    routes,
    register(route) {
      routes.set(`${route.kind}:${route.path}`, route)
      return () => routes.delete(`${route.kind}:${route.path}`)
    },
  }
}

function fakeRequest(url) {
  const req = new EventEmitter()
  req.url = url
  req.method = 'GET'
  return req
}

function fakeResponse() {
  const res = new EventEmitter()
  res.status = 0
  res.headers = {}
  res.chunks = []
  res.ended = false
  res.writeHead = function writeHead(status, headers) {
    this.status = status
    this.headers = headers ?? {}
  }
  res.write = function write(chunk) {
    this.chunks.push(chunk)
    return true
  }
  res.end = function end(chunk) {
    if (chunk !== undefined) this.chunks.push(chunk)
    this.ended = true
  }
  res.body = function body() {
    return this.chunks.join('')
  }
  return res
}

const STATE = {
  session: 's1',
  initialized: true,
  head: 'n_1',
  nodes: [{ node_id: 'n_1', parent_id: null, temp: false }],
  temps: [],
  availability: { n_1: { hard: true, reason: null } },
}

function build(overrides = {}) {
  const server = fakeServer()
  const surface = createHttpSurface({
    server,
    readState: async sessionId => (sessionId === 's1' ? STATE : { ...STATE, session: sessionId }),
    ...overrides,
  })
  return { server, surface }
}

test('both routes register under the default prefix', () => {
  const { server, surface } = build()
  assert.equal(server.routes.has('exact:/cr-tree/state'), true)
  assert.equal(server.routes.has('exact:/cr-tree/events'), true)
  surface.dispose()
  assert.equal(server.routes.size, 0)
})

test('the state route answers JSON for a session', async () => {
  const { server, surface } = build()
  const route = server.routes.get('exact:/cr-tree/state')
  const res = fakeResponse()
  await route.handler(fakeRequest('/cr-tree/state?session=s1'), res)
  assert.equal(res.status, 200)
  assert.equal(res.headers['content-type'], 'application/json; charset=utf-8')
  assert.deepEqual(JSON.parse(res.body()), { ...STATE, parallelRun: null })
  surface.dispose()
})

test('the state route rejects a request without a session', async () => {
  const { server, surface } = build()
  const route = server.routes.get('exact:/cr-tree/state')
  const res = fakeResponse()
  await route.handler(fakeRequest('/cr-tree/state'), res)
  assert.equal(res.status, 400)
  assert.match(res.body(), /missing \?session/u)
  surface.dispose()
})

test('a failing state read still answers 200 so the panel can explain', async () => {
  const { server, surface } = build({
    readState: async () => {
      throw new Error('boom')
    },
  })
  const route = server.routes.get('exact:/cr-tree/state')
  const res = fakeResponse()
  await route.handler(fakeRequest('/cr-tree/state?session=s1'), res)
  assert.equal(res.status, 200)
  assert.match(res.body(), /boom/u)
  surface.dispose()
})

test('SSE subscribers receive a frame per publish, scoped to their session', () => {
  const { server, surface } = build()
  const route = server.routes.get('exact:/cr-tree/events')

  const first = fakeResponse()
  const firstReq = fakeRequest('/cr-tree/events?session=s1')
  route.handler(firstReq, first)
  const second = fakeResponse()
  route.handler(fakeRequest('/cr-tree/events?session=s1'), second)
  const other = fakeResponse()
  route.handler(fakeRequest('/cr-tree/events?session=s2'), other)

  assert.equal(first.status, 200)
  assert.match(first.headers['content-type'], /text\/event-stream/u)
  assert.match(first.body(), /event: ready/u)
  assert.equal(surface.subscriberCount('s1'), 2)
  assert.equal(surface.subscriberCount('s2'), 1)

  assert.equal(surface.publish('s1'), true)
  assert.match(first.body(), /event: change/u)
  assert.match(second.body(), /event: change/u)
  assert.doesNotMatch(other.body(), /event: change/u)

  assert.equal(surface.publish('s3'), false, 'nobody to publish to')

  firstReq.emit('close')
  assert.equal(surface.subscriberCount('s1'), 1)
  surface.dispose()
  assert.equal(surface.publish('s1'), false)
})

test('the open request reaches subscribers of that session only', () => {
  const { server, surface } = build()
  const route = server.routes.get('exact:/cr-tree/events')

  const first = fakeResponse()
  route.handler(fakeRequest('/cr-tree/events?session=s1'), first)
  const other = fakeResponse()
  route.handler(fakeRequest('/cr-tree/events?session=s2'), other)

  assert.equal(surface.open('s1'), true)
  assert.match(first.body(), /event: open/u)
  assert.doesNotMatch(other.body(), /event: open/u, 'other sessions are untouched')
  assert.equal(surface.open('s3'), false, 'no listener means the caller must explain the failure')
  surface.dispose()
})

test('change and open are distinct events on the same stream', () => {
  const { server, surface } = build()
  const route = server.routes.get('exact:/cr-tree/events')
  const res = fakeResponse()
  route.handler(fakeRequest('/cr-tree/events?session=s1'), res)

  surface.publish('s1')
  surface.open('s1')
  const body = res.body()
  assert.match(body, /event: change/u)
  assert.match(body, /event: open/u)
  assert.equal(body.indexOf('event: change') < body.indexOf('event: open'), true)
  surface.dispose()
})

test('a custom prefix is honoured', () => {
  const { server, surface } = build({ prefix: '/x' })
  assert.equal(server.routes.has('exact:/x/state'), true)
  assert.equal(server.routes.has('exact:/x/events'), true)
  surface.dispose()
})

test('the state route refuses a non-GET method', async () => {
  const { server, surface } = build()
  const route = server.routes.get('exact:/cr-tree/state')
  const res = fakeResponse()
  const req = fakeRequest('/cr-tree/state?session=s1')
  req.method = 'POST'
  await route.handler(req, res)
  assert.equal(res.status, 405)
  assert.equal(res.headers.allow, 'GET, HEAD')
  surface.dispose()
})

test('the events route refuses non-GET methods with a 405 and Allow', async () => {
  const { server, surface } = build()
  const route = server.routes.get('exact:/cr-tree/events')
  const res = fakeResponse()
  const req = fakeRequest('/cr-tree/events?session=s1')
  req.method = 'POST'
  await route.handler(req, res)
  assert.equal(res.status, 405)
  assert.equal(res.headers.allow, 'GET, HEAD')
  assert.equal(surface.subscriberCount('s1'), 0)
  surface.dispose()
})

test('the storage route answers the inventory and receives the session hint', async () => {
  const server = fakeServer()
  const seen = []
  const surface = createHttpSurface({
    server,
    readState: async () => STATE,
    readStorage: async (sessionId) => {
      seen.push(sessionId)
      return { total_bytes: 2048, sessions: [], current: sessionId }
    },
  })
  const route = server.routes.get('exact:/cr-tree/storage')
  assert.notEqual(route, undefined)
  const res = fakeResponse()
  await route.handler(fakeRequest('/cr-tree/storage?session=s1'), res)
  assert.equal(res.status, 200)
  assert.deepEqual(JSON.parse(res.body()), { total_bytes: 2048, sessions: [], current: 's1' })
  assert.deepEqual(seen, ['s1'])

  const anonymous = fakeResponse()
  await route.handler(fakeRequest('/cr-tree/storage'), anonymous)
  assert.deepEqual(seen, ['s1', null], 'the session hint is optional')

  surface.dispose()
})

test('without a storage reader the route is not registered', () => {
  const { server, surface } = build()
  assert.equal(server.routes.has('exact:/cr-tree/storage'), false)
  surface.dispose()
})
