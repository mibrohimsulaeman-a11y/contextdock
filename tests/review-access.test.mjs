import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import http from 'node:http'
import { startServer } from '../src/server.mjs'

async function freePort() {
  const socket = net.createServer()
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve) })
  const port = socket.address().port
  await new Promise(resolve => socket.close(resolve))
  return port
}
function request(base, route, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(new URL(route, base), { method, headers: { ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }), ...headers } }, res => {
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString('utf8') }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.setTimeout(15000, () => req.destroy(new Error('fixture_request_timeout')))
    req.end(body)
  })
}
function rpcData(response) {
  let rpc
  if (String(response.headers['content-type']).includes('text/event-stream')) {
    const frames = response.text.split(/\r?\n\r?\n/).map(frame => frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')).filter(Boolean)
    rpc = frames.map(frame => JSON.parse(frame)).find(message => message.id === 42)
  } else rpc = JSON.parse(response.text)
  const result = rpc?.result
  let data = result?.structuredContent
  if (!data) {
    const text = result?.content?.find(item => item.type === 'text')?.text
    if (text) data = JSON.parse(text)
  }
  return { rpc, result, data }
}

test('independent boundary: local admin, remote OAuth context/scope, changed public URL, and private status', async t => {
  const work = path.resolve(import.meta.dirname, '../.work')
  fs.mkdirSync(work, { recursive: true })
  const root = fs.mkdtempSync(path.join(work, 'review-access-'))
  let server
  t.after(async () => { await server?.close(); fs.rmSync(root, { recursive: true, force: true }) })
  const dashboardPort = await freePort()
  let mcpPort = await freePort()
  while (mcpPort === dashboardPort) mcpPort = await freePort()
  server = await startServer({ dataDir: root, dashboardPort, mcpPort })
  const local = `http://127.0.0.1:${dashboardPort}`
  const gateway = `http://127.0.0.1:${mcpPort}`
  const api = async (route, value, method = 'POST') => {
    const result = await request(local, route, { method, headers: { origin: local, 'content-type': 'application/json' }, ...(value === undefined ? {} : { body: JSON.stringify(value) }) })
    assert.ok(result.status < 400, `local fixture request failed: ${result.status}`)
    return JSON.parse(result.text)
  }
  const a = (await api('/api/contexts', { name: 'Fixture A' })).context
  const b = (await api('/api/contexts', { name: 'Fixture B' })).context
  assert.ok(a?.id && b?.id)
  await api(`/api/contexts/${a.id}/tools/vault_write`, { path: 'Shared.md', content: 'Context A only.', baseVersion: 0 })
  for (const headers of [
    { host: 'attacker.example' }, { origin: 'https://attacker.example' },
    { 'sec-fetch-site': 'cross-site' }, { 'x-forwarded-for': '203.0.113.2' },
    { 'x-forwarded-host': 'private.example' }, { forwarded: 'for=203.0.113.2' },
  ]) assert.equal((await request(local, '/api/status', { headers })).status, 403)
  for (const route of ['/', '/app.js', '/api/status', '/api/token', '/api/connection/secrets']) {
    assert.equal((await request(gateway, route)).status, 404)
  }
  for (const route of ['/api/status', '/api/settings']) {
    const status = (await request(local, route)).text
    assert.equal(status.includes(server.config.token), false)
    assert.equal(status.includes(server.config.oauthPassword), false)
    assert.equal(Object.hasOwn(JSON.parse(status), 'token'), false)
  }
  assert.equal((await request(local, '/api/connection/secrets')).status, 404)
  const publicUrl = 'https://fixture.example.ts.net:8443'
  await api('/api/settings', { publicUrl }, 'PUT')
  let publicHost = new URL(publicUrl).host
  const remote = (route, options = {}) => request(gateway, route, { ...options, headers: { host: publicHost, ...options.headers } })
  const tool = async (contextId, token, name, args) => {
    const response = await remote('/mcp/' + contextId, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 42, method: 'tools/call', params: { name, arguments: args } }) })
    return { response, ...(response.status === 200 ? rpcData(response) : {}) }
  }
  const ownerRead = await tool(a.id, server.config.token, 'vault_read', { path: 'Shared.md' })
  assert.equal(ownerRead.response.status, 200)
  assert.equal(ownerRead.data.document.content, 'Context A only.')
  const resource = publicUrl + '/mcp/' + a.id
  const discovery = await remote('/.well-known/oauth-protected-resource/mcp/' + a.id)
  assert.equal(JSON.parse(discovery.text).resource, resource)
  const unauthorized = await remote('/mcp/' + a.id, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  assert.equal(unauthorized.status, 401)
  assert.ok(unauthorized.headers['www-authenticate'].includes(resource.replace('/mcp/', '/.well-known/oauth-protected-resource/mcp/')))
  const registration = await remote('/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://client.example/callback'], client_name: 'Fixture reader', token_endpoint_auth_method: 'none' }) })
  assert.equal(registration.status, 201)
  const clientId = JSON.parse(registration.text).client_id
  const verifier = crypto.randomBytes(32).toString('base64url')
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  const query = new URLSearchParams({ client_id: clientId, redirect_uri: 'https://client.example/callback', response_type: 'code', resource, scope: 'mcp:read', state: 'fixture-state', code_challenge: challenge, code_challenge_method: 'S256' })
  const consent = await remote('/authorize?' + query)
  assert.equal(consent.status, 200)
  const requestId = consent.text.match(/name="request_id" value="([^"]+)"/)[1]
  const allowed = await remote('/authorize', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ request_id: requestId, password: server.config.oauthPassword }).toString() })
  assert.equal(allowed.status, 302)
  const callback = new URL(allowed.headers.location)
  assert.equal(callback.searchParams.get('state'), 'fixture-state')
  const grant = await remote('/oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: clientId, grant_type: 'authorization_code', code: callback.searchParams.get('code'), redirect_uri: 'https://client.example/callback', resource, code_verifier: verifier }).toString() })
  assert.equal(grant.status, 200)
  const token = JSON.parse(grant.text).access_token
  const read = await tool(a.id, token, 'vault_read', { path: 'Shared.md' })
  assert.equal(read.data.document.content, 'Context A only.')
  assert.equal((await tool(b.id, token, 'vault_list', {})).response.status, 401)
  const denied = await tool(a.id, token, 'vault_write', { path: 'Shared.md', content: 'Denied overwrite', baseVersion: read.data.document.version })
  assert.equal(denied.result.isError, true)
  assert.equal(denied.data.error, 'insufficient_scope')
  assert.equal(fs.readFileSync(path.join(a.path, 'Shared.md'), 'utf8'), 'Context A only.')
  const nextUrl = 'https://second.fixture.example:8443'
  await api('/api/settings', { publicUrl: nextUrl }, 'PUT')
  assert.equal((await remote('/health')).status, 421)
  publicHost = new URL(nextUrl).host
  assert.equal(JSON.parse((await remote('/.well-known/oauth-authorization-server')).text).issuer, nextUrl)
  assert.equal((await tool(a.id, token, 'vault_read', { path: 'Shared.md' })).response.status, 401)
  const continued = await tool(a.id, server.config.token, 'vault_read', { path: 'Shared.md' })
  assert.equal(continued.response.status, 200)
  assert.equal(continued.data.document.content, 'Context A only.')
})
