import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createOAuth } from '../src/oauth.js'

test('independent review: context-scoped OAuth, negative exchange cases, replay and complete revocation', async () => {
  const base = 'https://fixture.example.ts.net:8443'
  const config = { publicUrl: base, mcpPort: 43151, token: crypto.randomBytes(32).toString('hex'), oauthPassword: crypto.randomBytes(24).toString('hex') }
  const db = new DatabaseSync(':memory:')
  try {
    const oauth = createOAuth({ db, config, resourceExists: pathname => ['/mcp/ctx_a', '/mcp/ctx_b'].includes(pathname) })
    const request = (route, body) => new Request(base + route, {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(body),
    })
    const registration = await oauth.register(new Request(base + '/oauth/register', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: ['vscode://contextdock/callback'], client_name: 'Fixture' }),
    }))
    assert.equal(registration.status, 201)
    const client = await registration.json()
    assert.equal(client.token_endpoint_auth_method, 'none')
    const verifier = crypto.randomBytes(32).toString('base64url')
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
    const query = new URLSearchParams({
      client_id: client.client_id, redirect_uri: 'vscode://contextdock/callback', response_type: 'code',
      resource: base + '/mcp/ctx_a', scope: 'mcp:read', state: 'fixture',
      code_challenge: challenge, code_challenge_method: 'S256',
    })
    const consent = await oauth.authorize(new Request(base + '/authorize?' + query))
    assert.equal(consent.status, 200)
    assert.match(consent.headers.get('content-security-policy'), /form-action 'self' vscode:/)
    const html = await consent.text()
    const requestId = html.match(/name="request_id" value="([^"]+)"/)[1]
    assert.equal((await oauth.authorize(request('/authorize', { request_id: requestId, password: 'wrong' }))).status, 401)
    const authorized = await oauth.authorize(request('/authorize', { request_id: requestId, password: config.oauthPassword }))
    assert.equal(authorized.status, 302)
    const callback = new URL(authorized.headers.get('location'))
    assert.equal(callback.searchParams.get('iss'), base)
    assert.equal(callback.searchParams.get('state'), 'fixture')
    const exchange = {
      client_id: client.client_id, grant_type: 'authorization_code', code: callback.searchParams.get('code'),
      resource: base + '/mcp/ctx_a', redirect_uri: 'vscode://contextdock/callback', code_verifier: verifier,
    }
    assert.equal((await oauth.token(request('/oauth/token', { ...exchange, resource: base + '/mcp/ctx_b' }))).status, 400)
    assert.equal((await oauth.token(request('/oauth/token', { ...exchange, code_verifier: 'x'.repeat(43) }))).status, 400)
    const response = await oauth.token(request('/oauth/token', exchange))
    assert.equal(response.status, 200)
    const tokens = await response.json()
    assert.equal(oauth.verify(tokens.access_token, base + '/mcp/ctx_a').scope, 'mcp:read')
    assert.equal(oauth.verify(tokens.access_token, base + '/mcp/ctx_b'), false)
    assert.equal((await oauth.token(request('/oauth/token', exchange))).status, 400)
    const refresh = { client_id: client.client_id, grant_type: 'refresh_token', refresh_token: tokens.refresh_token, resource: base + '/mcp/ctx_a' }
    const rotated = await (await oauth.token(request('/oauth/token', refresh))).json()
    assert.ok(rotated.access_token)
    assert.equal((await oauth.token(request('/oauth/token', refresh))).status, 400)
    await oauth.revoke(request('/oauth/revoke', { token: rotated.refresh_token }))
    assert.equal(oauth.verify(tokens.access_token, base + '/mcp/ctx_a'), false)
    assert.equal(oauth.verify(rotated.access_token, base + '/mcp/ctx_a'), false)
    assert.equal((await oauth.token(request('/oauth/token', { ...refresh, refresh_token: rotated.refresh_token }))).status, 400)
  } finally { db.close() }
})
