/**
 * Route tests: who may talk to the panel's two HTTP routes.
 *
 * The routes can move, restore and permanently delete transcripts, and they
 * answer on a local port that every web page the user opens can also reach. So
 * these tests drive the registered handlers the way a browser would, including
 * the browser of someone who has just opened a hostile page.
 */

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { ACTION_PATH, STATE_PATH, apply } from '../lib/index.js'

let home
let server
let port
const previousHome = process.env.DSH_HOME
const previousHosts = process.env.DSH_SESSION_ADMIN_HOSTS

before(async () => {
  home = mkdtempSync(join(tmpdir(), 'dsh-session-admin-routes-'))
  mkdirSync(join(home, 'sessions'), { recursive: true })
  process.env.DSH_HOME = home

  const routes = new Map()
  apply({
    effect: (run) => run(),
    get: () => undefined,
    tools: { register: () => {} },
    webServer: { register: (route) => routes.set(route.path, route.handler) },
  })
  server = createServer((req, res) => routes.get(req.url.split('?')[0])(req, res))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  port = server.address().port
})

after(() => {
  server.close()
  rmSync(home, { recursive: true, force: true })
  if (previousHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = previousHome
  if (previousHosts === undefined) delete process.env.DSH_SESSION_ADMIN_HOSTS
  else process.env.DSH_SESSION_ADMIN_HOSTS = previousHosts
})

/** One quarantined session, so an accepted `emptyTrash` has something to destroy. */
const trashEntry = () => join(home, 'session-admin-trash', '1000-aa')

beforeEach(() => {
  delete process.env.DSH_SESSION_ADMIN_HOSTS
  mkdirSync(join(trashEntry(), 'sessions', '--proj--', 'sess-1'), { recursive: true })
  writeFileSync(join(trashEntry(), 'manifest.json'), JSON.stringify({ createdAt: 1000, sessions: [{ id: 'sess-1', projectKey: '--proj--' }] }))
})

/** Send one request with full control over Host, which `fetch` does not allow. */
function send(path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: { host: `localhost:${port}`, ...headers } }, (res) => {
      let text = ''
      res.setEncoding('utf8')
      res.on('data', (chunk) => { text += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body: JSON.parse(text) }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

const EMPTY_TRASH = JSON.stringify({ action: 'emptyTrash', confirm: true })
const emptyTrash = (headers) => send(ACTION_PATH, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: EMPTY_TRASH })
const panelHeaders = () => ({ origin: `http://localhost:${port}`, 'sec-fetch-site': 'same-origin' })

describe('action route', () => {
  it('serves the panel', async () => {
    const { status, body } = await emptyTrash(panelHeaders())
    assert.equal(status, 200)
    assert.equal(body.ok, true)
    assert.equal(existsSync(trashEntry()), false)
  })

  it('refuses a request sent by another web page, and destroys nothing', async () => {
    const hostile = [
      // A plain form or no-cors fetch: no preflight, so nothing else would stop it.
      { origin: 'https://evil.example', 'sec-fetch-site': 'cross-site', 'content-type': 'text/plain' },
      { origin: 'https://evil.example' },
      { origin: 'null' },
      // Another server on this machine is a different origin, though it is the same site.
      { origin: 'http://localhost:1', 'sec-fetch-site': 'same-site' },
      { 'sec-fetch-site': 'cross-site' },
    ]
    for (const headers of hostile) {
      const { status, body } = await emptyTrash(headers)
      assert.equal(status, 403, JSON.stringify(headers))
      assert.equal(body.ok, false)
      assert.equal(existsSync(trashEntry()), true)
    }
  })

  it('refuses a body that is not declared as JSON', async () => {
    for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'text/plain; application/json', '']) {
      const { status } = await emptyTrash({ ...panelHeaders(), 'content-type': type })
      assert.equal(status, 415, type)
    }
    assert.equal(existsSync(trashEntry()), true)
  })

  it('accepts a JSON content type with a charset', async () => {
    const { status } = await emptyTrash({ ...panelHeaders(), 'content-type': 'application/json; charset=utf-8' })
    assert.equal(status, 200)
  })
})

describe('state route', () => {
  it('serves the panel, by loopback name or by address', async () => {
    for (const host of [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`, `192.168.1.20:${port}`]) {
      const { status, body } = await send(STATE_PATH, { headers: { host } })
      assert.equal(status, 200, host)
      assert.equal(body.ok, true)
    }
  })

  it('refuses a rebound domain name, whose page would count as same-origin', async () => {
    for (const host of [`evil.example:${port}`, `localhost.evil.example:${port}`, `127.0.0.1.evil.example`]) {
      const headers = { host, origin: `http://${host}`, 'sec-fetch-site': 'same-origin' }
      const { status, body } = await send(STATE_PATH, { headers })
      assert.equal(status, 403, host)
      assert.equal(body.trash, undefined)
      assert.equal((await emptyTrash(headers)).status, 403, host)
    }
    assert.equal(existsSync(trashEntry()), true)
  })

  it('refuses a cross-origin read', async () => {
    assert.equal((await send(STATE_PATH, { headers: { origin: 'https://evil.example' } })).status, 403)
    assert.equal((await send(STATE_PATH, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
  })

  it('serves a host name the user listed, and names the setting when it refuses one', async () => {
    const headers = { host: 'dsh.home.example' }
    const refused = await send(STATE_PATH, { headers })
    assert.equal(refused.status, 403)
    assert.match(refused.body.error, /DSH_SESSION_ADMIN_HOSTS/)

    process.env.DSH_SESSION_ADMIN_HOSTS = 'other.example, DSH.home.example'
    assert.equal((await send(STATE_PATH, { headers })).status, 200)
    assert.equal((await emptyTrash({ ...headers, origin: 'https://dsh.home.example' })).status, 200)
  })
})
