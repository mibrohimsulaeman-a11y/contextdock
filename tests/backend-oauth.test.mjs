import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createOAuth } from '../src/oauth.js'

async function fixture(t, redirect = 'http://127.0.0.1:54321/callback', scope = 'mcp:read mcp:write') {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close())
  const config = { publicUrl: 'https://context.example', mcpPort: 43151, token: crypto.randomBytes(32).toString('hex'), oauthPassword: crypto.randomBytes(24).toString('hex') }
  const resource = config.publicUrl + '/mcp/ctx_1111111111111111'
  const oauth = createOAuth({ db, config, resourceExists: p => ['/mcp/ctx_1111111111111111', '/mcp/ctx_2222222222222222'].includes(p) })
  const request = (route, body) => new Request(config.publicUrl + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const registered = await oauth.register(request('/oauth/register', { client_name: 'Fixture client', redirect_uris: [redirect], token_endpoint_auth_method: 'none' }))
  assert.equal(registered.status, 201)
  const client = await registered.json(), verifier = crypto.randomBytes(48).toString('base64url'), challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
  const query = new URLSearchParams({ client_id: client.client_id, redirect_uri: redirect, response_type: 'code', scope, code_challenge: challenge, code_challenge_method: 'S256', resource, state: 'fixture-state' })
  const consent = await oauth.authorize(new Request(config.publicUrl + '/authorize?' + query))
  const html = await consent.text(), id = /name="request_id" value="([^"]+)"/.exec(html)?.[1]
  assert.ok(id)
  const form = (route, body) => new Request(config.publicUrl + route, { method: 'POST', body: new URLSearchParams(body) })
  const badPassword = await oauth.authorize(form('/authorize', { request_id: id, password: 'incorrect' }))
  assert.equal(badPassword.status, 401)
  const approved = await oauth.authorize(form('/authorize', { request_id: id, password: config.oauthPassword }))
  assert.equal(approved.status, 302)
  const callback = new URL(approved.headers.get('location'))
  assert.equal(callback.searchParams.get('state'), 'fixture-state'); assert.equal(callback.searchParams.get('iss'), config.publicUrl)
  const payload = { grant_type: 'authorization_code', client_id: client.client_id, redirect_uri: redirect, resource, code_verifier: verifier, code: callback.searchParams.get('code') }
  return { oauth, config, resource, client, payload, form, consent, request }
}
test('PKCE codes bind client, redirect, context resource and cannot replay', async t => {
  const f = await fixture(t)
  assert.equal((await f.oauth.token(f.form('/oauth/token', { ...f.payload, resource: f.config.publicUrl + '/mcp/ctx_2222222222222222' }))).status, 400)
  assert.equal((await f.oauth.token(f.form('/oauth/token', { ...f.payload, code_verifier: 'x'.repeat(64) }))).status, 400)
  const response = await f.oauth.token(f.form('/oauth/token', f.payload)); assert.equal(response.status, 200)
  const tokens = await response.json()
  assert.equal(f.oauth.verify(tokens.access_token, f.resource).scope, 'mcp:read mcp:write')
  assert.equal(f.oauth.verify(tokens.access_token, f.config.publicUrl + '/mcp/ctx_2222222222222222'), false)
  assert.equal((await f.oauth.token(f.form('/oauth/token', f.payload))).status, 400)
})
test('read-only grants remain read-only, refresh rotates, and revoke removes the whole grant', async t => {
  const f = await fixture(t, 'https://client.example/callback', 'mcp:read')
  const first = await (await f.oauth.token(f.form('/oauth/token', f.payload))).json()
  assert.equal(f.oauth.verify(first.access_token, f.resource).scope, 'mcp:read')
  const refresh = { grant_type: 'refresh_token', client_id: f.client.client_id, resource: f.resource, refresh_token: first.refresh_token }
  assert.equal((await f.oauth.token(f.form('/oauth/token', { ...refresh, scope: 'mcp:read mcp:write' }))).status, 400)
  const second = await (await f.oauth.token(f.form('/oauth/token', refresh))).json()
  assert.ok(second.access_token); assert.notEqual(second.refresh_token, first.refresh_token)
  assert.equal((await f.oauth.token(f.form('/oauth/token', refresh))).status, 400)
  await f.oauth.revoke(f.form('/oauth/revoke', { token: first.access_token }))
  assert.equal(f.oauth.verify(second.access_token, f.resource), false)
  assert.equal((await f.oauth.token(f.form('/oauth/token', { ...refresh, refresh_token: second.refresh_token }))).status, 400)
})
test('consent CSP follows only the validated callback and unregistered clients fail', async t => {
  const f = await fixture(t, 'vscode://contextdock/callback')
  assert.match(f.consent.headers.get('content-security-policy'), /form-action 'self' vscode:/)
  assert.equal((await f.oauth.authorize(new Request(f.config.publicUrl + '/authorize?client_id=https://private.example/metadata'))).status, 400)
  const bad = await f.oauth.register(f.request('/oauth/register', { redirect_uris: ['javascript:alert(1)'] }))
  assert.equal(bad.status, 400)
})
