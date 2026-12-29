import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { gather } from '../lib/gather.js'

test('a failed reference read blocks attachment GC; a complete read of the same store permits a plan', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'dsh-session-admin-gather-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const objectDir = join(home, 'attachments', 'v1', 'objects', 'aa')
  mkdirSync(objectDir, { recursive: true })
  mkdirSync(join(home, 'sessions'), { recursive: true })
  const object = join(objectDir, `${'aa'.padEnd(64, '0')}`)
  writeFileSync(object, 'old object')
  const old = new Date(Date.now() - 2 * 86_400_000)
  utimesSync(object, old, old)

  let fail = true
  let released = 0
  const sessionQuery = {
    async listSessions() { return [{ header: { id: 's1', cwd: 'C:\\fixtures\\project' }, live: false }] },
    async observeSession() {
      if (fail) throw new Error('private decoder detail')
      return { events: [], [Symbol.dispose]() { released += 1 } }
    },
  }
  const ctx = {
    get(name) { return name === 'sessionQuery' ? sessionQuery : undefined },
  }
  const incomplete = await gather(ctx, { home, deep: true, graceMinutes: 0 })
  assert.equal(incomplete.audit.referenceFailures.length, 1)
  assert.equal(incomplete.audit.referenceFailures[0].error, '读取会话事件失败')
  assert.doesNotMatch(JSON.stringify(incomplete.audit), /private decoder detail/u)
  assert.equal(incomplete.audit.attachments.verified, false)
  assert.equal(incomplete.audit.attachments.deep, true)
  assert.equal(incomplete.audit.attachments.candidates, 0)
  assert.deepEqual(incomplete.audit.attachments.candidatePaths, [])

  fail = false
  const complete = await gather(ctx, { home, deep: true, graceMinutes: 0 })
  assert.equal(complete.audit.referenceFailures.length, 0)
  assert.equal(complete.audit.attachments.verified, true)
  assert.equal(complete.audit.attachments.candidates, 1)
  assert.equal(complete.audit.attachments.candidatePaths[0], object)
  assert.equal(complete.audit.attachments.candidateStats[0].bytes, 10)
  assert.equal(released, 1)
})
