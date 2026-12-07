import crypto from 'node:crypto'

const hash = value => crypto.createHash('sha256').update(String(value)).digest('hex')
const random = () => crypto.randomBytes(32).toString('base64url')
const equal = (a, b) => crypto.timingSafeEqual(Buffer.from(hash(a)), Buffer.from(hash(b)))
const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*', ...headers } })
const failure = (error, status = 400) => json({ error }, status)
function allowedRedirect(value) {
  try {
    const url = new URL(value)
    if (url.username || url.password || url.hash) return false
    return url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) || (/^[a-z][a-z0-9+.-]*:$/.test(url.protocol) && !['http:', 'https:', 'javascript:', 'data:', 'file:', 'blob:', 'vbscript:', 'about:'].includes(url.protocol))
  } catch { return false }
}
function sameRedirect(a, b) {
  if (a === b) return true
  try {
    const x = new URL(a), y = new URL(b)
    const local = ['localhost', '127.0.0.1', '[::1]']
    return x.protocol === 'http:' && y.protocol === 'http:' && x.hostname === y.hostname && local.includes(x.hostname) && x.pathname === y.pathname && x.search === y.search && !x.hash && !y.hash
  } catch { return false }
}
const validScope = value => { const scopes = String(value || 'mcp:read').split(/\s+/).filter(Boolean); return scopes.includes('mcp:read') && scopes.every(x => ['mcp:read', 'mcp:write'].includes(x)) }
const canonicalScope = value => [...new Set(String(value || 'mcp:read').split(/\s+/).filter(Boolean))].sort().join(' ')

export function createOAuth({ db, config, resourceExists }) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS clients (id TEXT PRIMARY KEY,name TEXT NOT NULL,redirects TEXT NOT NULL,created_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS requests (id TEXT PRIMARY KEY,client_id TEXT NOT NULL,redirect_uri TEXT NOT NULL,scope TEXT NOT NULL,resource TEXT NOT NULL,challenge TEXT NOT NULL,state TEXT NOT NULL,expires_at INTEGER NOT NULL,attempts INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS codes (hash TEXT PRIMARY KEY,client_id TEXT NOT NULL,redirect_uri TEXT NOT NULL,scope TEXT NOT NULL,resource TEXT NOT NULL,challenge TEXT NOT NULL,expires_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tokens (hash TEXT PRIMARY KEY,client_id TEXT NOT NULL,scope TEXT NOT NULL,resource TEXT NOT NULL,expires_at INTEGER NOT NULL,grant_id TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS refresh_tokens (hash TEXT PRIMARY KEY,client_id TEXT NOT NULL,scope TEXT NOT NULL,resource TEXT NOT NULL,expires_at INTEGER NOT NULL,grant_id TEXT NOT NULL);
  `)
  let attempts = [], registrations = []
  const origin = () => config.publicUrl || `http://127.0.0.1:${config.mcpPort}`
  const validResource = value => {
    try { const u = new URL(value); return u.origin === origin() && !u.search && !u.hash && resourceExists(u.pathname) } catch { return false }
  }
  const cleanup = () => {
    const now = Date.now()
    for (const table of ['requests', 'codes', 'tokens', 'refresh_tokens']) db.prepare(`DELETE FROM ${table} WHERE expires_at < ?`).run(now)
    db.prepare(`DELETE FROM clients WHERE created_at < ? AND NOT EXISTS(SELECT 1 FROM requests WHERE client_id=clients.id) AND NOT EXISTS(SELECT 1 FROM codes WHERE client_id=clients.id) AND NOT EXISTS(SELECT 1 FROM tokens WHERE client_id=clients.id) AND NOT EXISTS(SELECT 1 FROM refresh_tokens WHERE client_id=clients.id)`).run(now - 900000)
  }
  const issueToken = (clientId, scope, resource, grantId = random()) => {
    const access = random(), refresh = random(), ttl = 86400
    db.prepare('INSERT INTO tokens VALUES(?,?,?,?,?,?)').run(hash(access), clientId, scope, resource, Date.now() + ttl * 1000, grantId)
    db.prepare('INSERT INTO refresh_tokens VALUES(?,?,?,?,?,?)').run(hash(refresh), clientId, scope, resource, Date.now() + 30 * 86400000, grantId)
    return json({ access_token: access, token_type: 'Bearer', expires_in: ttl, scope, refresh_token: refresh })
  }
  return {
    origin,
    resourceFor: pathname => origin() + pathname,
    verify(token, resource) {
      if (token && equal(token, config.token)) return { source: 'static', scope: 'mcp:read mcp:write' }
      if (!validResource(resource)) return false
      const row = db.prepare('SELECT scope,resource,expires_at FROM tokens WHERE hash=?').get(hash(token))
      return row && row.expires_at > Date.now() && row.resource === resource ? { source: 'oauth', scope: row.scope, resource: row.resource } : false
    },
    metadata() {
      const base = origin()
      return json({ issuer: base, authorization_endpoint: base + '/authorize', token_endpoint: base + '/oauth/token', registration_endpoint: base + '/oauth/register', revocation_endpoint: base + '/oauth/revoke', response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'], token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'], scopes_supported: ['mcp:read', 'mcp:write'], authorization_response_iss_parameter_supported: true, client_id_metadata_document_supported: false })
    },
    protectedResource(resource) {
      if (!validResource(resource)) return failure('invalid_resource')
      return json({ resource, authorization_servers: [origin()], scopes_supported: ['mcp:read', 'mcp:write'], bearer_methods_supported: ['header'], resource_name: 'ContextDock' })
    },
    async register(request) {
      if (request.method !== 'POST') return failure('method_not_allowed', 405)
      let body
      try { body = await request.json() } catch { return failure('invalid_client_metadata') }
      if (!Array.isArray(body.redirect_uris) || !body.redirect_uris.length || body.redirect_uris.length > 10 || body.redirect_uris.some(x => typeof x !== 'string' || x.length > 2048 || !allowedRedirect(x))) return failure('invalid_redirect_uri')
      if (body.token_endpoint_auth_method && body.token_endpoint_auth_method !== 'none') return failure('invalid_client_metadata')
      if (body.grant_types && (!Array.isArray(body.grant_types) || body.grant_types.some(x => !['authorization_code', 'refresh_token'].includes(x)))) return failure('invalid_client_metadata')
      cleanup()
      registrations = registrations.filter(t => t > Date.now() - 60000)
      if (registrations.length >= 20) return failure('registration_rate_limited', 429)
      registrations.push(Date.now())
      if (db.prepare('SELECT COUNT(*) AS n FROM clients').get().n >= 1000) return failure('registration_limit', 429)
      const id = random(), name = String(body.client_name || 'MCP client').slice(0, 100)
      db.prepare('INSERT INTO clients VALUES(?,?,?,?)').run(id, name, JSON.stringify(body.redirect_uris), Date.now())
      return json({ client_id: id, client_id_issued_at: Math.floor(Date.now() / 1000), client_name: name, redirect_uris: body.redirect_uris, token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] }, 201)
    },
    async authorize(request) {
      cleanup()
      if (request.method === 'GET') {
        const q = new URL(request.url).searchParams
        const client = db.prepare('SELECT * FROM clients WHERE id=?').get(q.get('client_id') || '')
        if (!client) return failure('invalid_client')
        const redirect = q.get('redirect_uri') || ''
        if (!allowedRedirect(redirect) || !JSON.parse(client.redirects).some(x => sameRedirect(x, redirect))) return failure('invalid_redirect_uri')
        if (q.get('response_type') !== 'code') return failure('unsupported_response_type')
        const resource = q.get('resource') || ''
        if (!validResource(resource)) return failure('invalid_resource')
        const challenge = q.get('code_challenge') || ''
        if (q.get('code_challenge_method') !== 'S256' || !/^[A-Za-z0-9_-]{43}$/.test(challenge)) return failure('invalid_code_challenge')
        if (!validScope(q.get('scope'))) return failure('invalid_scope')
        const state = q.get('state') || ''
        if (state.length > 2048) return failure('invalid_request')
        if (db.prepare('SELECT COUNT(*) AS n FROM requests').get().n >= 200) return failure('authorization_busy', 429)
        const id = random(), scope = canonicalScope(q.get('scope'))
        db.prepare('INSERT INTO requests VALUES(?,?,?,?,?,?,?,?,0)').run(hash(id), client.id, redirect, scope, resource, challenge, state, Date.now() + 600000)
        const canWrite = scope.split(' ').includes('mcp:write')
        const callbackUrl = new URL(redirect)
        const formAction = ['https:', 'http:'].includes(callbackUrl.protocol) ? callbackUrl.origin : callbackUrl.protocol
        const html = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect to ContextDock</title><style>body{font:16px/1.6 system-ui;background:#f5f5ef;color:#182321;margin:0;padding:24px}main{max-width:480px;margin:8vh auto;background:white;border:1px solid #d9e1da;border-radius:24px;padding:32px}h1{font-size:28px;line-height:1.15}code{overflow-wrap:anywhere;font-size:13px}label{display:block;margin-top:24px;font-weight:600}input{box-sizing:border-box;width:100%;padding:12px;border:1px solid #8b9f96;border-radius:8px;margin:8px 0}button{width:100%;background:#174b3e;color:white;border:0;border-radius:8px;padding:13px;font:inherit;font-weight:600;margin-top:8px}.muted{color:#586a64;font-size:14px}</style><main><div>ContextDock · connection request</div><h1>Share this context with ${esc(client.name)}</h1><p>This connection can <strong>${canWrite ? 'read and change' : 'read'}</strong> the notes and memory in the context below.</p><code>${esc(resource)}</code><p class="muted">Only continue if you started this connection. Copy the pairing password from Connections in your local dashboard.</p><form method="post" action="/authorize"><input type="hidden" name="request_id" value="${esc(id)}"><label for="password">Pairing password</label><input id="password" name="password" type="password" autocomplete="off" required autofocus><button type="submit">Allow connection</button></form><p class="muted">Return address: <code>${esc(redirect)}</code></p></main></html>`
        return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${formAction}; base-uri 'none'; frame-ancestors 'none'`, 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer' } })
      }
      if (request.method !== 'POST') return failure('method_not_allowed', 405)
      const form = await request.formData()
      const id = hash(form.get('request_id') || '')
      const pending = db.prepare('SELECT * FROM requests WHERE id=?').get(id)
      if (!pending || pending.expires_at < Date.now() || pending.attempts >= 5 || !validResource(pending.resource)) return failure('authorization_expired')
      attempts = attempts.filter(t => t > Date.now() - 60000)
      if (attempts.length >= 20) return failure('too_many_attempts', 429)
      attempts.push(Date.now())
      db.prepare('UPDATE requests SET attempts=attempts+1 WHERE id=?').run(id)
      if (!equal(form.get('password') || '', config.oauthPassword)) return failure('pairing_password_invalid', 401)
      const code = random()
      db.exec('BEGIN IMMEDIATE')
      try {
        if (db.prepare('DELETE FROM requests WHERE id=?').run(id).changes !== 1) { db.exec('ROLLBACK'); return failure('authorization_expired') }
        db.prepare('INSERT INTO codes VALUES(?,?,?,?,?,?,?)').run(hash(code), pending.client_id, pending.redirect_uri, pending.scope, pending.resource, pending.challenge, Date.now() + 300000)
        db.exec('COMMIT')
      } catch (error) { db.exec('ROLLBACK'); throw error }
      const callback = new URL(pending.redirect_uri)
      callback.searchParams.set('code', code)
      if (pending.state) callback.searchParams.set('state', pending.state)
      callback.searchParams.set('iss', origin())
      return new Response(null, { status: 302, headers: { location: callback.href, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } })
    },
    async token(request) {
      if (request.method !== 'POST') return failure('method_not_allowed', 405)
      cleanup()
      const body = await request.formData()
      const clientId = String(body.get('client_id') || '')
      const resource = String(body.get('resource') || '')
      if (!validResource(resource)) return failure('invalid_resource')
      if (!db.prepare('SELECT id FROM clients WHERE id=?').get(clientId)) return failure('invalid_client')
      if (body.get('grant_type') === 'authorization_code') {
        const digest = hash(body.get('code') || '')
        const code = db.prepare('SELECT * FROM codes WHERE hash=?').get(digest)
        const verifier = String(body.get('code_verifier') || '')
        const challenge = crypto.createHash('sha256').update(verifier).digest('base64url')
        if (!code || code.expires_at < Date.now() || code.client_id !== clientId || code.resource !== resource || code.redirect_uri !== body.get('redirect_uri') || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier) || !equal(challenge, code.challenge)) return failure('invalid_grant')
        if (db.prepare('DELETE FROM codes WHERE hash=?').run(digest).changes !== 1) return failure('invalid_grant')
        return issueToken(clientId, code.scope, resource)
      }
      if (body.get('grant_type') === 'refresh_token') {
        const digest = hash(body.get('refresh_token') || '')
        const old = db.prepare('SELECT * FROM refresh_tokens WHERE hash=?').get(digest)
        if (!old || old.expires_at < Date.now() || old.client_id !== clientId || old.resource !== resource) return failure('invalid_grant')
        const requested = body.get('scope')
        if (requested && (!validScope(requested) || canonicalScope(requested).split(' ').some(s => !old.scope.split(' ').includes(s)))) return failure('invalid_scope')
        if (db.prepare('DELETE FROM refresh_tokens WHERE hash=?').run(digest).changes !== 1) return failure('invalid_grant')
        return issueToken(clientId, requested ? canonicalScope(requested) : old.scope, resource, old.grant_id)
      }
      return failure('unsupported_grant_type')
    },
    async revoke(request) {
      if (request.method !== 'POST') return failure('method_not_allowed', 405)
      const body = await request.formData()
      const digest = hash(body.get('token') || '')
      const grant = db.prepare('SELECT grant_id FROM tokens WHERE hash=? UNION SELECT grant_id FROM refresh_tokens WHERE hash=?').get(digest, digest)
      if (grant) {
        db.prepare('DELETE FROM tokens WHERE grant_id=?').run(grant.grant_id)
        db.prepare('DELETE FROM refresh_tokens WHERE grant_id=?').run(grant.grant_id)
      }
      return json({})
    },
  }
}

export async function verifyMcpAuth(presented, env) { return env.OAUTH.verify(presented, env.MCP_RESOURCE) }
export async function handleOAuthAuthorizationServer(request, env) { return env.OAUTH.metadata() }
export async function handleOAuthProtectedResource(request, env) { return env.OAUTH.protectedResource(env.MCP_RESOURCE) }
export async function handleRegister(request, env) { return env.OAUTH.register(request) }
export async function handleAuthorize(request, env) { return env.OAUTH.authorize(request) }
export async function handleToken(request, env) { return env.OAUTH.token(request) }
