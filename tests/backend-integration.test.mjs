import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import { startServer } from '../src/server.mjs'

async function freePort() {
  const server = net.createServer()
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}
test('isolated context lifecycle, revision conflicts, remote boundary and 34-tool parity', async t => {
  const work = path.resolve('.work'); fs.mkdirSync(work, { recursive: true })
  const root = fs.mkdtempSync(path.join(work, 'integration-'))
  const dashboardPort = await freePort(), mcpPort = await freePort()
  const server = await startServer({ dataDir: root, dashboardPort, mcpPort })
  t.after(async () => { await server.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const local = `http://127.0.0.1:${dashboardPort}`, remote = `http://127.0.0.1:${mcpPort}`
  const api = async (route, body, method = 'POST') => {
    const response = await fetch(local + route, { method, headers: { origin: local, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { response, data: await response.json() }
  }
  const health = await (await fetch(local + '/health')).json()
  assert.equal(health.role, 'dashboard'); assert.equal(health.instanceId, server.config.instanceId)
  const first = (await api('/api/contexts', { name: 'Research' })).data.context
  const second = (await api('/api/contexts', { name: 'Writing' })).data.context
  assert.ok(first?.id); assert.ok(second?.id); assert.notEqual(first.path, second.path)
  const tool = (name, args, id = first.id) => api(`/api/contexts/${id}/tools/${name}`, args)
  const catalog = (await api('/api/tools', undefined, 'GET')).data
  assert.equal(catalog.tools.length, 34)
  for (const name of ['vault_upload', 'knowledge_search', 'memory_bootstrap', 'memory_context', 'memory_checkpoint', 'memory_commit', 'knowledge_graph', 'memory_forget']) assert.ok(catalog.tools.some(tool => tool.name === name))
  assert.equal((await tool('vault_write', { path: 'Project.md', content: '# Project\nOriginal note.', baseVersion: 0 })).data.ok, true)
  const note = (await tool('vault_read', { path: 'Project.md' })).data.document
  assert.ok(note?.version); assert.match(note.content, /Original/)
  assert.equal((await tool('vault_read', { path: 'Project.md' }, second.id)).data.ok, false)
  await tool('vault_write', { path: 'Project.md', content: '# Project\nUpdated note.', baseVersion: note.version })
  const stale = await tool('vault_write', { path: 'Project.md', content: 'stale overwrite', baseVersion: note.version })
  assert.equal(stale.response.status, 409)
  assert.match(fs.readFileSync(path.join(first.path, 'Project.md'), 'utf8'), /Updated/)
  assert.equal((await tool('vault_write', { path: '../escape.md', content: 'escape', baseVersion: 0 })).data.ok, false)
  assert.equal(fs.existsSync(path.join(path.dirname(first.path), 'escape.md')), false)
  fs.writeFileSync(path.join(first.path, 'Project.md'), '# Project\nExternal edit.')
  const externalConflict = await tool('vault_write', { path: 'Project.md', content: 'discard external', baseVersion: note.version + 1 })
  assert.equal(externalConflict.response.status, 409)
  assert.match(fs.readFileSync(path.join(first.path, 'Project.md'), 'utf8'), /External/)
  const remoteAdmin = await fetch(remote + '/api/status'); assert.equal(remoteAdmin.status, 404)
  const unauthorized = await fetch(remote + '/mcp/' + first.id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(unauthorized.status, 401); assert.match(unauthorized.headers.get('www-authenticate'), new RegExp(first.id))
  const crossSite = await fetch(local + '/api/status', { headers: { origin: 'https://attacker.example' } }); assert.equal(crossSite.status, 403)
  const proxiedAdmin = await fetch(local + '/api/status', { headers: { 'x-forwarded-for': '203.0.113.2' } }); assert.equal(proxiedAdmin.status, 403)
  const settings = (await api('/api/settings', undefined, 'GET')).data
  assert.equal(Object.hasOwn(settings.settings.embedding, 'apiKey'), false)
  const connections = (await api('/api/connections?contextId=' + first.id, undefined, 'GET')).data
  assert.equal(connections.clients.find(x => x.id === 'chatgpt').config, null)
})
