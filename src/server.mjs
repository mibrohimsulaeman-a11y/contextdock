import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { DatabaseSync } from 'node:sqlite'
import { loadConfig, saveConfig, safeSettings, validateEmbedding, validatePublicUrl, VERSION } from './config.mjs'
import { createRuntime, createContext, callLocalTool, decodeMcpResponse, MCP_TOOL_NAMES } from './runtime.mjs'
import { createVaultMcpHandler } from './mcp.js'
import { createOAuth } from './oauth.js'
import { embeddingFingerprint } from './embedding.mjs'

const runFile = promisify(execFile)
const WEB = path.resolve(import.meta.dirname, '../web')
const BODY_LIMIT = 24 * 1024 * 1024
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } })
const fail = (error, status = 400, message = error) => json({ ok: false, error, message }, status)
const localHosts = port => new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`])
const expectedAuthority = (host, port) => localHosts(port).has(host)

async function nodeRequest(req, origin, maxBytes = BODY_LIMIT) {
  if (Number(req.headers['content-length'] || 0) > maxBytes) throw Object.assign(new Error('request_too_large'), { status: 413 })
  const controller = new AbortController()
  req.once('aborted', () => controller.abort())
  const chunks = []
  let size = 0
  if (!['GET', 'HEAD'].includes(req.method)) for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw Object.assign(new Error('request_too_large'), { status: 413 })
    chunks.push(chunk)
  }
  const headers = new Headers()
  for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(',') : value)
  return new Request(new URL(req.url, origin), { method: req.method, headers, signal: controller.signal, ...(!['GET', 'HEAD'].includes(req.method) ? { body: Buffer.concat(chunks), duplex: 'half' } : {}) })
}
async function send(res, response, head = false) {
  res.statusCode = response.status
  for (const [key, value] of response.headers) res.setHeader(key, value)
  res.setHeader('x-content-type-options', 'nosniff')
  res.setHeader('referrer-policy', 'no-referrer')
  if (head || !response.body) { res.end(); return }
  const reader = response.body.getReader()
  const cancel = () => reader.cancel().catch(() => {})
  res.once('close', cancel)
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done || res.destroyed) break
      if (!res.write(Buffer.from(value))) await new Promise((resolve, reject) => {
        const cleanup = () => { res.off('drain', ready); res.off('close', ready); res.off('error', failed) }
        const ready = () => { cleanup(); resolve() }
        const failed = error => { cleanup(); reject(error) }
        res.once('drain', ready); res.once('close', ready); res.once('error', failed)
      })
    }
    if (!res.destroyed) res.end()
  } finally { res.off('close', cancel); reader.releaseLock() }
}
async function bodyJson(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new Error('json_content_type_required')
  try { const value = await request.json(); if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(); return value } catch { throw new Error('invalid_json') }
}
function normalizeTool(name, data) {
  if (!data || typeof data !== 'object') return { ok: true, result: data }
  if (data.ok === false) return data
  if (name === 'vault_list') data.documents ??= data.items || data.notes || []
  if (name === 'vault_history') data.revisions ??= data.history || []
  if (name === 'memory_review_inbox') data.candidates ??= data.items || data.proposals || []
  if (name === 'memory_recall') data.facts ??= data.memories || data.items || []
  if (name === 'knowledge_search') {
    data.results ??= data.search?.results || data.matches || data.hits || []
    data.semanticUsed ??= Boolean(data.search?.semanticEnabled && !data.search?.warning)
    data.semanticWarning ??= data.search?.warning || null
    data.results = data.results.map(row => ({ ...row, chunkId: row.chunkId ?? row.id, path: row.path || row.sourcePath || row.source_path, sourcePath: row.sourcePath || row.source_path || row.path, sourceRef: row.sourceRef || row.citation, content: row.content || row.text || row.snippet, snippet: row.snippet || row.content || row.text, lineStart: row.lineStart ?? row.line_start, lineEnd: row.lineEnd ?? row.line_end, sourceVersion: row.sourceVersion ?? row.source_version }))
  }
  return { ok: true, ...data }
}
async function tailscaleState() {
  try {
    const { stdout } = await runFile('tailscale', ['status', '--json'], { timeout: 3000, maxBuffer: 2 * 1024 * 1024, windowsHide: true })
    const status = JSON.parse(stdout)
    return { installed: true, authenticated: status.BackendState === 'Running', dnsName: String(status.Self?.DNSName || '').replace(/\.$/, '') }
  } catch (error) { return { installed: error.code !== 'ENOENT', authenticated: false, dnsName: '' } }
}

export async function startServer({ dataDir, dashboardPort, mcpPort } = {}) {
  const config = loadConfig({ dataDir })
  if (dashboardPort !== undefined) config.dashboardPort = Number(dashboardPort)
  if (mcpPort !== undefined) config.mcpPort = Number(mcpPort)
  if (![config.dashboardPort, config.mcpPort].every(p => Number.isInteger(p) && p >= 1024 && p <= 65535) || config.dashboardPort === config.mcpPort) throw new Error('ports_invalid')
  const runtimes = new Map()
  const oauthDb = new DatabaseSync(path.join(config.dataDir, 'oauth.sqlite'))
  oauthDb.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;')
  const contextForPath = pathname => {
    const match = /^\/mcp\/(ctx_[a-f0-9]{16})\/?$/.exec(pathname)
    return match ? config.contexts.find(c => c.id === match[1]) : null
  }
  const oauth = createOAuth({ db: oauthDb, config, resourceExists: pathname => Boolean(contextForPath(pathname)) })
  const runtimeFor = id => {
    const context = config.contexts.find(c => c.id === id)
    if (!context) throw Object.assign(new Error('context_not_found'), { status: 404 })
    if (!runtimes.has(id)) runtimes.set(id, createRuntime(config, context, oauth))
    return runtimes.get(id)
  }
  let closing = false, reconfiguring = false, toolSchemas = null
  const summaries = () => config.contexts.map(context => {
    try { return runtimeFor(context.id).summary() } catch (error) { return { ...context, documents: 0, error: error.message, embedding: { provider: config.embedding.provider, model: config.embedding.model, enabled: config.embedding.provider !== 'none' } } }
  })
  const health = role => json({ ok: true, app: 'contextdock', role, version: VERSION, instanceId: config.instanceId })
  const authorizedLocal = req => {
    const host = String(req.headers.host || '').toLowerCase()
    if (!expectedAuthority(host, config.dashboardPort)) return false
    if (req.headers.forwarded || req.headers['x-forwarded-for'] || req.headers['x-forwarded-host']) return false
    if (req.headers['sec-fetch-site'] && !['same-origin', 'none'].includes(req.headers['sec-fetch-site'])) return false
    return !req.headers.origin || req.headers.origin === 'http://' + host
  }
  async function localRoutes(request) {
    const url = new URL(request.url), route = url.pathname
    if ((route === '/health' || route === '/api/health') && request.method === 'GET') return health('dashboard')
    if (reconfiguring) return fail('settings_updating', 503, 'Settings are being applied. Please try again in a moment.')
    if (request.method === 'GET' && route === '/api/status') return json({ ok: true, version: VERSION, setupRequired: config.contexts.length === 0, contexts: summaries(), settings: safeSettings(config), ports: { dashboard: config.dashboardPort, mcp: config.mcpPort } })
    if (route === '/api/contexts' && request.method === 'GET') return json({ ok: true, contexts: summaries() })
    if (route === '/api/contexts' && request.method === 'POST') {
      const context = createContext(config, await bodyJson(request))
      try { return json({ ok: true, context: runtimeFor(context.id).summary() }, 201) } catch (error) {
        config.contexts = config.contexts.filter(item => item.id !== context.id); saveConfig(config)
        throw error
      }
    }
    const scoped = /^\/api\/contexts\/(ctx_[a-f0-9]{16})(?:\/(.*))?$/.exec(route)
    if (scoped) {
      const [, id, suffix] = scoped
      const runtime = runtimeFor(id)
      if (!suffix && request.method === 'PATCH') {
        const data = await bodyJson(request)
        if (Object.hasOwn(data, 'name')) { const name = String(data.name).trim(); if (!name || name.length > 100) return fail('context_name_invalid'); runtime.context.name = name }
        if (Object.hasOwn(data, 'description')) { const description = String(data.description).trim(); if (description.length > 2000) return fail('description_too_long'); runtime.context.description = description }
        saveConfig(config); return json({ ok: true, context: runtime.summary() })
      }
      if (suffix === 'status' && request.method === 'GET') return json({ ok: true, ...runtime.status() })
      if (suffix === 'reindex' && request.method === 'POST') return json({ ok: true, status: await runtime.reindex() })
      if (suffix?.startsWith('tools/') && request.method === 'POST') {
        const tool = suffix.slice(6)
        if (!MCP_TOOL_NAMES.includes(tool)) return fail('tool_not_found', 404)
        const result = normalizeTool(tool, await callLocalTool(runtime, tool, await bodyJson(request)))
        const status = result.ok === false ? (/conflict|version/.test(result.error || '') ? 409 : 400) : 200
        return json(result, status)
      }
    }
    if (route === '/api/tools' && request.method === 'GET') {
      if (!toolSchemas) {
        const handler = createVaultMcpHandler({ MEMORY: {} }, { auth: { source: 'static', scope: 'mcp:read mcp:write' } })
        const result = await decodeMcpResponse(await handler.fetch(new Request('http://127.0.0.1/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) })))
        toolSchemas = result.result?.tools
        if (!Array.isArray(toolSchemas)) throw new Error('tool_catalog_unavailable')
      }
      return json({ ok: true, tools: toolSchemas })
    }
    if (route === '/api/settings' && request.method === 'GET') return json({ ok: true, settings: safeSettings(config) })
    if (route === '/api/settings' && ['PUT', 'POST'].includes(request.method)) {
      const data = await bodyJson(request)
      const next = { ...config, ...(Object.hasOwn(data, 'publicUrl') ? { publicUrl: validatePublicUrl(data.publicUrl) } : {}), ...(data.embedding ? { embedding: validateEmbedding(data.embedding, config.embedding) } : {}) }
      const modelChanged = embeddingFingerprint(next.embedding) !== embeddingFingerprint(config.embedding)
      reconfiguring = true
      try {
        if (modelChanged || next.embedding.apiKey !== config.embedding.apiKey) {
          const old = [...runtimes.values()]; runtimes.clear()
          for (const runtime of old) await runtime.close()
        }
        saveConfig(next); Object.assign(config, next)
        for (const runtime of runtimes.values()) {
          runtime.env.MCP_ALLOWED_HOSTS = ['localhost', '127.0.0.1', ...(config.publicUrl ? [new URL(config.publicUrl).hostname] : [])].join(',')
          runtime.env.MCP_RESOURCE = oauth.resourceFor('/mcp/' + runtime.context.id)
        }
      } finally { reconfiguring = false }
      return json({ ok: true, settings: safeSettings(config) })
    }
    if ((route === '/api/token' || route === '/api/connection/secrets') && request.method === 'POST') return json({ ok: true, token: config.token, ...(route.endsWith('secrets') ? { oauthPassword: config.oauthPassword } : {}) })
    if (route === '/api/connections' && request.method === 'GET') {
      const id = url.searchParams.get('contextId') || config.contexts[0]?.id
      if (id && !config.contexts.some(c => c.id === id)) return fail('context_not_found', 404)
      const suffix = id ? '/mcp/' + id : ''
      const localMcpUrl = suffix ? `http://127.0.0.1:${config.mcpPort}${suffix}` : ''
      const remoteMcpUrl = config.publicUrl && suffix ? config.publicUrl + suffix : ''
      const endpoint = remoteMcpUrl || localMcpUrl
      return json({ ok: true, contextId: id || null, localMcpUrl, remoteMcpUrl, publicUrl: config.publicUrl, tools: MCP_TOOL_NAMES.length, tailscale: await tailscaleState(), bearerConfigured: true, oauth: true, clients: [
        { id: 'chatgpt', name: 'ChatGPT', transport: 'Remote MCP · OAuth', instructions: 'Add the public MCP URL as a custom app in ChatGPT. Availability depends on your account and workspace. Use your local pairing password when asked.', config: remoteMcpUrl || null },
        { id: 'gemini-cli', name: 'Gemini CLI', transport: 'Streamable HTTP', instructions: 'Add this MCP server to your Gemini CLI settings. Gemini CLI is separate from the consumer Gemini web app.', config: { mcpServers: { contextdock: { httpUrl: endpoint } } } },
        { id: 'claude-code', name: 'Claude Code', transport: 'Streamable HTTP', instructions: 'Add the endpoint, then authenticate the MCP server in your client.', config: endpoint ? `claude mcp add --transport http contextdock ${endpoint}` : '' },
        { id: 'generic', name: 'Other MCP clients', transport: 'Streamable HTTP · OAuth or bearer', instructions: 'Use the context URL with OAuth, or copy the bearer token only into a trusted client. Every context has a separate endpoint.', config: { url: endpoint, headers: { Authorization: 'Bearer ${CONTEXTDOCK_TOKEN}' } } },
      ] })
    }
    if (route.startsWith('/api/')) return fail('not_found', 404)
    if (!['GET', 'HEAD'].includes(request.method)) return fail('method_not_allowed', 405)
    let decoded
    try { decoded = decodeURIComponent(route) } catch { return fail('invalid_path') }
    const file = path.resolve(WEB, '.' + (decoded === '/' ? '/index.html' : decoded))
    if (!file.startsWith(WEB + path.sep) || !/\.(html|css|js|svg|png|webp|woff2)$/.test(file)) return fail('not_found', 404)
    if (!fs.existsSync(file) || !fs.statSync(file).isFile() || !fs.realpathSync(file).startsWith(WEB + path.sep)) return fail('not_found', 404)
    const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.woff2': 'font/woff2' }
    return new Response(fs.readFileSync(file), { headers: { 'content-type': types[path.extname(file)], 'cache-control': 'no-cache', 'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'", 'x-frame-options': 'DENY' } })
  }
  const dashboard = http.createServer(async (req, res) => {
    try {
      if (closing) return await send(res, fail('shutting_down', 503))
      if (!authorizedLocal(req)) return await send(res, fail('local_origin_required', 403))
      const request = await nodeRequest(req, 'http://' + req.headers.host)
      await send(res, await localRoutes(request), req.method === 'HEAD')
    } catch (error) { if (!res.headersSent) await send(res, fail(error.code || error.message || 'request_failed', error.status || 400)); else res.destroy() }
  })
  const gateway = http.createServer(async (req, res) => {
    try {
      if (closing) return await send(res, fail('shutting_down', 503))
      if (reconfiguring) return await send(res, fail('settings_updating', 503))
      const host = String(req.headers.host || '').toLowerCase()
      const publicHost = config.publicUrl ? new URL(config.publicUrl).host.toLowerCase() : null
      if (!expectedAuthority(host, config.mcpPort) && host !== publicHost) return await send(res, fail('invalid_host', 421))
      const route = new URL(req.url, oauth.origin()).pathname
      if (route === '/health' && req.method === 'GET') return await send(res, health('mcp'))
      const context = contextForPath(route)
      const discovery = /^\/\.well-known\/oauth-protected-resource(\/mcp\/ctx_[a-f0-9]{16})$/.exec(route)
      const oauthPath = ['/.well-known/oauth-authorization-server', '/authorize', '/oauth/register', '/oauth/token', '/oauth/revoke'].includes(route)
      if (!context && !discovery && !oauthPath) return await send(res, fail('not_found', 404))
      if (req.method === 'OPTIONS') return await send(res, new Response(null, { status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS', 'access-control-allow-headers': 'Authorization, Content-Type, MCP-Protocol-Version, MCP-Session-Id' } }))
      let auth
      if (context) {
        const origin = req.headers.origin
        if (origin && origin !== oauth.origin() && origin !== 'http://' + host) return await send(res, fail('invalid_origin', 403))
        const token = String(req.headers.authorization || '').startsWith('Bearer ') ? req.headers.authorization.slice(7).trim() : ''
        auth = oauth.verify(token, oauth.resourceFor('/mcp/' + context.id))
        if (!auth) return await send(res, new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'www-authenticate': `Bearer resource_metadata="${oauth.origin()}/.well-known/oauth-protected-resource/mcp/${context.id}", scope="mcp:read mcp:write"` } }))
      }
      const request = await nodeRequest(req, oauth.origin(), context ? BODY_LIMIT : 32 * 1024)
      let response
      if (context) {
        const runtime = runtimeFor(context.id)
        runtime.env.MCP_RESOURCE = oauth.resourceFor('/mcp/' + context.id)
        const handlerRequest = new Request(new URL('/mcp', request.url), request)
        response = await runtime.handler(auth).fetch(handlerRequest)
      } else if (discovery) response = oauth.protectedResource(oauth.resourceFor(discovery[1]))
      else if (route === '/.well-known/oauth-authorization-server') response = oauth.metadata()
      else if (route === '/authorize') response = await oauth.authorize(request)
      else if (route === '/oauth/register') response = await oauth.register(request)
      else if (route === '/oauth/token') response = await oauth.token(request)
      else response = await oauth.revoke(request)
      await send(res, response)
    } catch (error) { if (!res.headersSent) await send(res, fail(error.status === 413 ? 'request_too_large' : 'request_failed', error.status || 400)); else res.destroy() }
  })
  for (const server of [dashboard, gateway]) { server.requestTimeout = 30000; server.headersTimeout = 10000; server.keepAliveTimeout = 5000 }
  const listen = (server, port) => new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve() }) })
  const closeListener = server => new Promise(resolve => {
    if (!server.listening) return resolve()
    const deadline = setTimeout(() => server.closeAllConnections(), 5000); deadline.unref()
    server.close(() => { clearTimeout(deadline); resolve() }); server.closeIdleConnections()
  })
  try { await listen(dashboard, config.dashboardPort); await listen(gateway, config.mcpPort) }
  catch (error) { await closeListener(dashboard); await closeListener(gateway); for (const runtime of runtimes.values()) await runtime.close(); oauthDb.close(); throw error }
  return {
    config, ports: { dashboard: config.dashboardPort, mcp: config.mcpPort },
    async close() { if (closing) return; closing = true; await Promise.all([closeListener(dashboard), closeListener(gateway)]); for (const runtime of runtimes.values()) await runtime.close(); oauthDb.close() },
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  startServer().then(server => {
    console.log(`ContextDock dashboard: http://127.0.0.1:${server.ports.dashboard}`)
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close().catch(() => { process.exitCode = 1 }))
  }).catch(error => { console.error('ContextDock:', error.message); process.exitCode = 1 })
}
