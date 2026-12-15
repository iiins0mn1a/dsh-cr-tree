/**
 * The read-only HTTP surface the sidebar uses.
 *
 * Why HTTP and not `@Remote`: a third-party bundle cannot produce the strict
 * typert codecs the Client Remote refuses to mount without (`dsh-typert-generator`
 * is not part of a packaged install), so the UI reads state over a local route
 * and performs every mutation through the `/cr` command instead.
 * See `docs/DETAIL.md` for the transport contract.
 *
 * Routes:
 *   GET /cr-tree/state?session=<id>   one JSON snapshot
 *   GET /cr-tree/diff?session=&node=&mode=&file=   change summary or one file diff
 *   GET /cr-tree/storage?session=<id> global inventory
 *   GET /cr-tree/events?session=<id>  Server-Sent Events, one `change` per commit
 */

import { assertSessionId } from './dirs.js'

const HEARTBEAT_MS = 25_000

/**
 * @param {import('node:http').ServerResponse} res
 * @param {Record<string, string>} [extraHeaders]
 */
function sendJson(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  // A HEAD request gets the exact GET headers (including content-length) and no
  // body, as the HTTP specification requires.
  res.end(res.req?.method === 'HEAD' ? undefined : payload)
}

/**
 * @param {object} options
 * @param {{ register: (route: object) => () => void }} options.server `ctx.webServer`
 * @param {(sessionId: string) => Promise<unknown>} options.readState
 * @param {((sessionId: string | null) => Promise<unknown>) | undefined} [options.readStorage]
 * @param {((query: object) => Promise<unknown>) | undefined} [options.readDiff]
 * @param {string} [options.prefix]
 */
export function createHttpSurface({ server, readState, readStorage, readDiff, readConfig = null, writeConfig = null, branchRestore = null, parallel = null, prefix = '/cr-tree' }) {
  /** @type {Map<string, Set<import('node:http').ServerResponse>>} */
  const clients = new Map()
  /** @type {Array<() => void>} */
  const disposers = []

  /** @param {string} sessionId */
  function publish(sessionId) {
    return emit(sessionId, 'change', { at: Date.now() })
  }

  /**
   * Ask any connected panel to open itself.
   *
   * The panel body only exists once the tab is open, so the listener lives in the
   * always-mounted header button instead. When nobody is subscribed this returns
   * false and the caller can say so.
   * @param {string} sessionId
   */
  function open(sessionId) {
    return emit(sessionId, 'open', { at: Date.now() })
  }

  /**
   * Write one SSE frame and drop the subscriber if the socket is gone.
   *
   * A dead `res.write` must never leave the session's listener set holding a
   * broken response: every later publish would throw again.
   * @param {string} sessionId
   * @param {import('node:http').ServerResponse} res
   * @param {string} frame
   * @returns {boolean} whether the frame was written
   */
  function writeFrame(sessionId, res, frame) {
    try {
      res.write(frame)
      return true
    } catch {
      const listeners = clients.get(sessionId)
      listeners?.delete(res)
      if (listeners !== undefined && listeners.size === 0) clients.delete(sessionId)
      try {
        res.end()
      } catch {
        // the socket is already gone
      }
      return false
    }
  }

  /**
   * @param {string} sessionId
   * @param {'change'|'open'} event
   * @param {unknown} payload
   */
  function emit(sessionId, event, payload) {
    const listeners = clients.get(sessionId)
    if (listeners === undefined) return false
    const frame = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
    let delivered = false
    for (const res of [...listeners]) {
      if (writeFrame(sessionId, res, frame)) delivered = true
    }
    return delivered
  }

  /**
   * Read and validate the `?session=` coordinate.
   *
   * Returns `{ ok: false }` after answering 400 itself, so a handler never
   * confuses "no session" with "an invalid one" — a traversal attempt must be a
   * flat 400, never a 500 that echoes the path it tried.
   *
   * @param {import('node:http').IncomingMessage} req
   * @param {import('node:http').ServerResponse} res
   * @param {boolean} [optional]
   * @returns {{ ok: true, id: string | null } | { ok: false }}
   */
  function sessionOr(req, res, optional = false) {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1')
    const raw = url.searchParams.get('session')
    if (raw === null || raw.length === 0) {
      if (optional) return { ok: true, id: null }
      sendJson(res, 400, { error: 'missing ?session=<id>' })
      return { ok: false }
    }
    try {
      assertSessionId(raw)
    } catch {
      sendJson(res, 400, { error: 'invalid session id' })
      return { ok: false }
    }
    return { ok: true, id: raw }
  }

  disposers.push(
    server.register({
      kind: 'exact',
      path: `${prefix}/state`,
      // DSH 0.3+ defaults routes to authenticated access; state it explicitly.
      auth: 'required',
      handler: async (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { error: 'method not allowed' }, { allow: 'GET, HEAD' })
          return
        }
        const sessionId = sessionOr(req, res)
        if (sessionId.ok !== true) return
        if (sessionId.id === null) {
          sendJson(res, 400, { error: 'missing ?session=<id>' })
          return
        }
        try {
          const state = await readState(sessionId.id)
          sendJson(res, 200, { ...state, parallelRun: parallel?.readRun?.(sessionId.id) ?? null })
        } catch (error) {
          sendJson(res, 200, {
            session: sessionId.id,
            initialized: false,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      },
    }),
  )

  disposers.push(
    server.register({
      kind: 'exact',
      path: `${prefix}/events`,
      auth: 'required',
      handler: (req, res) => {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { error: 'method not allowed' }, { allow: 'GET, HEAD' })
          return
        }
        const sessionId = sessionOr(req, res)
        if (sessionId.ok !== true) return
        if (sessionId.id === null) {
          sendJson(res, 400, { error: 'missing ?session=<id>' })
          return
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        try {
          res.write(`retry: 3000\nevent: ready\ndata: ${JSON.stringify({ session: sessionId.id })}\n\n`)
        } catch {
          // The socket died before the handshake: nothing to register.
          return
        }

        const listeners = clients.get(sessionId.id) ?? new Set()
        listeners.add(res)
        clients.set(sessionId.id, listeners)

        const heartbeat = setInterval(() => {
          // A failed ping means the connection is dead: stop the timer and drop it.
          if (writeFrame(sessionId.id, res, `event: ping\ndata: ${Date.now()}\n\n`) !== true) {
            clearInterval(heartbeat)
          }
        }, HEARTBEAT_MS)
        // A closed stream must not keep the process awake.
        heartbeat.unref?.()

        const cleanup = () => {
          clearInterval(heartbeat)
          listeners.delete(res)
          if (listeners.size === 0) clients.delete(sessionId.id)
        }
        req.on('close', cleanup)
        res.on('close', cleanup)
      },
    }),
  )

  if (readDiff !== undefined) {
    disposers.push(
      server.register({
        kind: 'exact',
        path: `${prefix}/diff`,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendJson(res, 405, { error: 'method not allowed' }, { allow: 'GET, HEAD' })
            return
          }
          const url = new URL(req.url ?? '/', 'http://127.0.0.1')
          const nodeId = url.searchParams.get('node')
          const session = sessionOr(req, res)
          if (session.ok !== true) return
          if (session.id === null || nodeId === null) {
            sendJson(res, 400, { error: 'missing ?session=<id>&node=<id>' })
            return
          }
          try {
            sendJson(res, 200, await readDiff({
              sessionId: session.id,
              nodeId,
              mode: url.searchParams.get('mode') === 'vs_parent' ? 'vs_parent' : 'vs_workspace',
              file: url.searchParams.get('file'),
            }))
          } catch (error) {
            sendJson(res, 200, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      }),
    )
  }

  if (readStorage !== undefined) {
    disposers.push(
      server.register({
        kind: 'exact',
        path: `${prefix}/storage`,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'GET' && req.method !== 'HEAD') {
            sendJson(res, 405, { error: 'method not allowed' }, { allow: 'GET, HEAD' })
            return
          }
          // `?session=` is optional here; it only marks which row is current.
          const session = sessionOr(req, res, true)
          if (session.ok !== true) return
          try {
            sendJson(res, 200, await readStorage(session.id))
          } catch (error) {
            sendJson(res, 200, {
              total_bytes: 0,
              sessions: [],
              error: error instanceof Error ? error.message : String(error),
            })
          }
        },
      }),
    )
  }

  // JSON body plumbing is shared by every POST route (parallel + config), so it
  // lives outside the parallel-only block.
  const MAX_BODY = 1024 * 1024

    /** @param {import('node:http').IncomingMessage} req */
    const readBody = req => new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BODY) {
          reject(new Error('body exceeds 1MB'))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })

    /**
     * The CSRF gate every POST route shares.
     *
     * 1. A cross-site "simple request" can only send text/plain,
     *    application/x-www-form-urlencoded or multipart, so requiring JSON forces
     *    a preflight that our missing CORS headers will fail.
     * 2. A custom header can never be sent by a cross-site simple request.
     * 3. Same-origin only: the DSH desktop shell and the Web client both call this
     *    listener on its own 127.0.0.1 origin, so Origin's host equals Host.
     * @returns {boolean} true when the request may proceed
     */
    const postAllowed = (req, res) => {
      const contentType = String(req.headers['content-type'] ?? '').trim().toLowerCase()
      const jsonType = /^application\/json(?:;\s*charset\s*=\s*"?utf-?8"?)?$/u.test(contentType)
      if (!jsonType) {
        sendJson(res, 415, { error: 'content-type must be application/json' })
        return false
      }
      if (req.headers['x-cr-tree-client'] !== '1') {
        sendJson(res, 403, { error: 'missing X-CR-Tree-Client header' })
        return false
      }
      const origin = req.headers.origin
      if (typeof origin === 'string' && origin.length > 0) {
        let originHost = null
        try {
          originHost = new URL(origin).host
        } catch {
          originHost = null
        }
        const requestHost = typeof req.headers.host === 'string' ? req.headers.host : ''
        if (originHost === null || requestHost.length === 0 || originHost.toLowerCase() !== requestHost.toLowerCase()) {
          sendJson(res, 403, { error: 'cross-origin request refused' })
          return false
        }
      }
      return true
    }

    /**
     * @param {string} suffix
     * @param {(body: any) => Promise<{ status: number, body: unknown }>} handle
     */
    const registerPost = (suffix, handle) => {
      disposers.push(server.register({
        kind: 'exact',
        path: `${prefix}${suffix}`,
        auth: 'required',
        handler: async (req, res) => {
          if (req.method !== 'POST') {
            const payload = JSON.stringify({ error: 'method not allowed, use POST' })
            res.writeHead(405, {
              allow: 'POST',
              'content-type': 'application/json; charset=utf-8',
              'content-length': Buffer.byteLength(payload),
            })
            res.end(payload)
            return
          }
          if (postAllowed(req, res) !== true) return
          let body
          try {
            const text = await readBody(req)
            body = text.trim().length === 0 ? {} : JSON.parse(text)
          } catch (error) {
            sendJson(res, 400, { error: `invalid JSON body: ${error instanceof Error ? error.message : String(error)}` })
            return
          }
          try {
            const result = await handle(body ?? {})
            sendJson(res, result.status, result.body)
          } catch (error) {
            const code = error?.code
            if (code === 'CR_PARALLEL_BUSY') {
              sendJson(res, 409, { error: error.message, code })
              return
            }
            if (code === 'CR_NOT_INITIALIZED' || code === 'CR_NO_SESSION') {
              sendJson(res, 400, { error: error.message, code })
              return
            }
            if (code === 'CR_UNKNOWN_NODE') {
              sendJson(res, 404, { error: error.message, code })
              return
            }
            if (code === 'CR_TARGET_HAS_TREE' || code === 'CR_BRANCH_SAME_SESSION') {
              sendJson(res, 409, { error: error.message, code })
              return
            }
            if (code === 'CR_INVALID_SESSION_ID') {
              sendJson(res, 400, { error: 'invalid session id', code })
              return
            }
            sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
        },
      }))
    }

  if (parallel !== null && parallel !== undefined) {
    registerPost('/parallel', async (body) => {
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
      const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : ''
      if (sessionId.length === 0) return { status: 400, body: { error: 'missing sessionId' } }
      assertSessionId(sessionId)
      if (prompt.length === 0) return { status: 400, body: { error: 'missing prompt' } }
      const count = body.count === undefined ? 2 : Number(body.count)
      if (!Number.isInteger(count) || count < 2 || count > 4) {
        return { status: 400, body: { error: 'count must be an integer between 2 and 4' } }
      }
      const criteria = body.criteria === undefined || body.criteria === null ? null : String(body.criteria)
      const started = await parallel.launch({
        sessionId,
        prompt,
        count,
        autoVerify: body.autoVerify !== false,
        autoAdopt: body.autoAdopt === true,
        criteria,
      })
      return {
        status: 202,
        body: {
          ok: true,
          runId: started.runId,
          parallelRun: parallel.readRun(sessionId) ?? {
            runId: started.runId,
            sessionId,
            status: 'preparing',
            prompt,
            count,
            trials: [],
          },
        },
      }
    })

    registerPost('/parallel/cancel', async (body) => {
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
      if (sessionId.length === 0) return { status: 400, body: { error: 'missing sessionId' } }
      assertSessionId(sessionId)
      const cancelled = await parallel.cancel(sessionId)
      return { status: 200, body: { ok: true, cancelled } }
    })

    registerPost('/parallel/adopt', async (body) => {
      const sessionId = typeof body.sessionId === 'string' ? body.sessionId.trim() : ''
      const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : ''
      if (sessionId.length === 0) return { status: 400, body: { error: 'missing sessionId' } }
      assertSessionId(sessionId)
      if (nodeId.length === 0) return { status: 400, body: { error: 'missing nodeId' } }
      const adopted = await parallel.adoptTrial(sessionId, nodeId)
      const node = adopted?.node ?? adopted
      return { status: 200, body: { ok: true, node, noticeWritten: adopted?.noticeWritten !== false } }
    })
  }

  // One route serves both methods: `exact` registration is keyed by path, so a
  // separate GET and POST registration would overwrite each other.
  if (typeof readConfig === 'function' || typeof writeConfig === 'function') {
    disposers.push(server.register({
      kind: 'exact',
      path: `${prefix}/config`,
      auth: 'required',
      handler: async (req, res) => {
        const allow = typeof writeConfig === 'function' ? 'GET, HEAD, POST' : 'GET, HEAD'
        if (req.method === 'POST') {
          if (typeof writeConfig !== 'function') {
            sendJson(res, 405, { error: 'method not allowed' }, { allow })
            return
          }
          if (postAllowed(req, res) !== true) return
          let body
          try {
            const text = await readBody(req)
            body = text.trim().length === 0 ? {} : JSON.parse(text)
          } catch (error) {
            sendJson(res, 400, { error: `invalid JSON body: ${error instanceof Error ? error.message : String(error)}` })
            return
          }
          try {
            sendJson(res, 200, await writeConfig(body ?? {}))
          } catch (error) {
            if (error?.code === 'CR_INVALID_GIT_BINARY') {
              sendJson(res, 400, { error: error.message, code: error.code })
              return
            }
            sendJson(res, 500, { error: error instanceof Error ? error.message : String(error) })
          }
          return
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendJson(res, 405, { error: 'method not allowed' }, { allow })
          return
        }
        try {
          sendJson(res, 200, await readConfig())
        } catch (error) {
          // The panel must still render: a broken probe is a state, not a 500.
          sendJson(res, 200, {
            gitBinary: null,
            resolvedGit: null,
            gitVersion: null,
            gitError: error instanceof Error ? error.message : String(error),
          })
        }
      },
    }))
  }

  // Cross-compaction restore: clone the source tree into a forked session and
  // restore the workspace from it. Inherits the CSRF gate and `auth: 'required'`.
  if (typeof branchRestore === 'function') {
    registerPost('/branch-restore', async (body) => {
      const sourceSessionId = typeof body.sourceSessionId === 'string' ? body.sourceSessionId.trim() : ''
      const targetSessionId = typeof body.targetSessionId === 'string' ? body.targetSessionId.trim() : ''
      const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : ''
      if (sourceSessionId.length === 0 || targetSessionId.length === 0 || nodeId.length === 0) {
        return { status: 400, body: { error: 'missing sourceSessionId, targetSessionId or nodeId' } }
      }
      assertSessionId(sourceSessionId)
      assertSessionId(targetSessionId)
      if (sourceSessionId === targetSessionId) {
        return { status: 400, body: { error: 'sourceSessionId and targetSessionId must differ' } }
      }
      return { status: 200, body: await branchRestore({ sourceSessionId, targetSessionId, nodeId }) }
    })
  }

  return {
    publish,
    open,
    dispose() {
      for (const dispose of disposers.splice(0)) dispose()
      for (const listeners of clients.values()) {
        for (const res of listeners) res.end()
      }
      clients.clear()
    },
    /** Test seam: how many live subscribers a session has. */
    subscriberCount(sessionId) {
      return clients.get(sessionId)?.size ?? 0
    },
  }
}
