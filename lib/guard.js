/**
 * Who may talk to the panel's HTTP routes.
 *
 * The routes answer on a local port, and every web page the user opens can send
 * requests to that port. The browser keeps a foreign page from *reading* most
 * answers, but it still delivers simple requests, and one of them is enough to
 * empty the trash. A page can also point its own domain name at 127.0.0.1 (DNS
 * rebinding), after which the browser counts it as same-origin and lets it read
 * the answers too.
 *
 * So each request is checked for three things: it was addressed to this machine
 * and not to somebody's domain name, no other page sent it, and a write carries
 * a JSON body, which a foreign page cannot send without asking first.
 *
 * This is not a login. Another program running as the same user can send any
 * header it likes, and can edit the session files directly anyway.
 *
 * @module dsh-session-admin/guard
 */

import { isIP } from 'node:net'

/** Comma-separated host names, for a DSH reached through a name or a proxy. */
export const HOSTS_VARIABLE = 'DSH_SESSION_ADMIN_HOSTS'

/** Lower-cased host name of an authority such as `localhost:3000`, or undefined. */
function hostnameOf(authority) {
  try {
    return new URL(`http://${authority}`).hostname
  } catch {
    return undefined
  }
}

/** Host names the user listed in the environment. */
function listedHosts(env) {
  return new Set((env[HOSTS_VARIABLE] ?? '').split(',').map((name) => name.trim().toLowerCase()).filter((name) => name !== ''))
}

/**
 * Decide whether to serve one request.
 *
 * IP addresses are accepted because rebinding needs a domain name: a page
 * served from an address really does come from that address.
 *
 * @param req - incoming request.
 * @param options - `write` for the action route; `env` is injectable for tests.
 * @returns undefined when allowed, otherwise `{ status, message }`.
 */
export function refuse(req, { write = false, env = process.env } = {}) {
  const listed = listedHosts(env)
  const hostname = hostnameOf(req.headers.host ?? '')
  const local = hostname !== undefined && (
    hostname === 'localhost' || hostname.endsWith('.localhost') || isIP(hostname.replace(/^\[|\]$/g, '')) !== 0
  )
  if (!local && !listed.has(hostname)) {
    return { status: 403, message: `refused: this DSH was reached through a host name that is not allowed. If that name is yours, add it to ${HOSTS_VARIABLE} and restart DSH` }
  }

  const site = req.headers['sec-fetch-site']
  if (site !== undefined && site !== 'same-origin' && site !== 'none') {
    return { status: 403, message: 'refused: the request came from another web page' }
  }
  const origin = req.headers.origin
  if (origin !== undefined && !isOwnOrigin(origin, req.headers.host, listed)) {
    return { status: 403, message: 'refused: the request came from another web page' }
  }

  if (write && !/^application\/json\s*(;|$)/i.test(req.headers['content-type'] ?? '')) {
    return { status: 415, message: 'refused: commands must be sent as application/json' }
  }
  return undefined
}

/** Whether an Origin header names the host the request was sent to, or a listed one. */
function isOwnOrigin(origin, host, listed) {
  let url
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  return url.host === String(host).toLowerCase() || listed.has(url.hostname)
}
