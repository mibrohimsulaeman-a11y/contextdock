// Requires the real pinned @modelcontextprotocol/server@2.0.0 and Node >=22.13.
// This file is an unexecuted regression proposal until run on the authorized TUF.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../src/config.mjs'
import { createContext, createRuntime, callLocalTool, decodeMcpResponse } from '../src/runtime.mjs'

const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done }); return { promise, resolve } }
async function bounded(promise, label, milliseconds = 3000) {
  let timer
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + ' timed out')), milliseconds) })]) }
  finally { clearTimeout(timer) }
}
function watched(promise) { promise.catch(() => {}); return promise }
function pinnedSdk() {
  let directory = path.dirname(fileURLToPath(import.meta.resolve('@modelcontextprotocol/server')))
  while (true) {
    const manifest = path.join(directory, 'package.json')
    if (fs.existsSync(manifest)) {
      const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
      if (pkg.name === '@modelcontextprotocol/server') { assert.equal(pkg.version, '2.0.0'); return }
    }
    const parent = path.dirname(directory)
    if (parent === directory) throw new Error('Installed SDK package metadata not found')
    directory = parent
  }
}
function fixture() {
  pinnedSdk()
  const work = path.resolve('.work'); fs.mkdirSync(work, { recursive: true })
  const directory = fs.mkdtempSync(path.join(work, 'mcp-lifecycle-'))
  const config = loadConfig({ dataDir: directory })
  const context = createContext(config, { name: 'Lifecycle fixture' })
  return { directory, runtime: createRuntime(config, context, { verify: () => false }) }
}
const request = () => new Request('http://127.0.0.1/mcp', {
  method: 'POST',
  headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: 'fixture' } } }),
})

test('pinned legacy SDK returns its SSE Response while an async tool remains in flight', { timeout: 10000 }, async () => {
  const { directory, runtime } = fixture()
  const entered = deferred(), release = deferred()
  let finished = false, body
  runtime.memory.recall = async () => { entered.resolve(); await release.promise; finished = true; return { facts: [] } }
  try {
    const response = await bounded(runtime.handler({ source: 'static', scope: 'mcp:read mcp:write' }).fetch(request()), 'SDK Response')
    body = watched(decodeMcpResponse(response))
    await bounded(entered.promise, 'tool entry')
    assert.match(response.headers.get('content-type'), /text\/event-stream/)
    assert.equal(finished, false, 'fetch resolves before the tool has completed')
    release.resolve()
    const rpc = await bounded(body, 'SSE completion')
    assert.equal(finished, true)
    assert.equal(rpc.result.structuredContent.ok, true)
  } finally {
    release.resolve()
    if (body) await bounded(Promise.allSettled([body]), 'body cleanup')
    await bounded(runtime.close(), 'runtime cleanup')
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('two real SDK tool calls share the mutex until their callbacks complete', { timeout: 10000 }, async () => {
  const { directory, runtime } = fixture()
  const entered = deferred(), release = deferred()
  let active = 0, maximum = 0, calls = 0, completed = 0
  const pending = []
  runtime.memory.recall = async ({ query }) => {
    active++; maximum = Math.max(maximum, active); calls++
    try {
      if (calls === 1) { entered.resolve(); await release.promise }
      completed++
      return { facts: [{ value: query }] }
    } finally { active-- }
  }
  try {
    pending.push(watched(callLocalTool(runtime, 'memory_recall', { query: 'first' })))
    await bounded(entered.promise, 'first tool entry')
    pending.push(watched(callLocalTool(runtime, 'memory_recall', { query: 'second' })))
    await pause(100)
    assert.equal(maximum, 1, 'callbacks must not overlap while the first tool awaits')
    assert.equal(calls, 1, 'the second callback stays queued')
    release.resolve()
    const results = await bounded(Promise.all(pending), 'both tool completions')
    assert.equal(completed, 2, 'both callbacks actually finish; a blocked queue is not success')
    assert.equal(maximum, 1)
    assert.deepEqual(results.map(result => result.ok), [true, true])
    assert.deepEqual(results.map(result => result.facts[0].value), ['first', 'second'])
  } finally {
    release.resolve()
    await bounded(Promise.allSettled(pending), 'tool cleanup')
    await bounded(runtime.close(), 'runtime cleanup')
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('runtime.close used by embedding settings waits for a running real SDK tool', { timeout: 10000 }, async () => {
  const { directory, runtime } = fixture()
  const entered = deferred(), release = deferred()
  let finished = false, closed = false, call, closing
  runtime.memory.recall = async () => {
    entered.resolve(); await release.promise
    // This real database read must still be possible before close finishes.
    runtime.db.prepare('SELECT count(*) AS total FROM documents').get()
    finished = true
    return { facts: [] }
  }
  try {
    call = watched(callLocalTool(runtime, 'memory_recall', { query: 'closing' }))
    await bounded(entered.promise, 'tool entry')
    closing = watched(runtime.close().then(() => { closed = true }))
    await pause(100)
    assert.equal(closed, false, 'closing must wait for the active callback')
    release.resolve()
    const result = await bounded(call, 'tool completion before close')
    await bounded(closing, 'close completion')
    assert.equal(finished, true, 'callback completed its real database work')
    assert.equal(result.ok, true)
    assert.equal(closed, true)
  } finally {
    release.resolve()
    if (call) await bounded(Promise.allSettled([call]), 'tool cleanup')
    await bounded(closing || runtime.close(), 'runtime cleanup')
    fs.rmSync(directory, { recursive: true, force: true })
  }
})
