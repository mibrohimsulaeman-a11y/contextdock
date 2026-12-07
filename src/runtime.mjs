import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { createVaultMcpHandler, MCP_TOOL_NAMES } from './mcp.js'
import { cleanPath, isBinaryPath, VaultError } from './vault.js'
import { createMemoryStore } from './memory/store.mjs'
import { createVaultMemoryIndexer } from './memory/indexer.mjs'
import { createFactMemory } from './memory/facts.mjs'
import { createMemoryHydrator } from './memory/hydrate.mjs'
import { createMemoryBootstrap } from './memory/bootstrap.mjs'
import { createDocumentKnowledgeGraph } from './memory/document-graph.mjs'
import { createVaultLedger, recoverVaultLedgerForNewDatabase } from './memory/vault-ledger.mjs'
import { embeddingTelemetry } from './memory/telemetry.mjs'
import { createEmbedder, embeddingFingerprint } from './embedding.mjs'
import { saveConfig, validateContextDirectory } from './config.mjs'

const MIGRATIONS = path.resolve(import.meta.dirname, '../migrations')
const MAX_DOCUMENT = 16 * 1024 * 1024
const MAX_TEXT = 2 * 1024 * 1024
const SKIP = new Set(['node_modules', 'dist', 'build', 'target', 'vendor', '__pycache__'])
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('base64url')
export { MCP_TOOL_NAMES }

export function createContext(config, { name, path: folder, description = '' } = {}) {
  name = String(name || '').trim()
  description = String(description || '').trim()
  if (!name || name.length > 100 || description.length > 2000) throw new Error('context_name_description_invalid')
  const id = 'ctx_' + crypto.randomBytes(8).toString('hex')
  const managed = !folder
  folder = validateContextDirectory(config, folder || path.join(config.vaultsDir, id), { managed })
  const context = { id, name, path: folder, description, createdAt: new Date().toISOString(), managed }
  config.contexts.push(context)
  try { saveConfig(config) } catch (error) { config.contexts.pop(); throw error }
  return context
}

export function createD1(db) {
  return {
    prepare(query) {
      const statement = params => ({
        bind: (...args) => statement(args),
        _run: () => db.prepare(query).run(...params),
        async first(column) { const row = db.prepare(query).get(...params) || null; return column ? row?.[column] ?? null : row },
        async all() { return { results: db.prepare(query).all(...params), success: true } },
        async run() { const result = this._run(); return { success: true, changes: Number(result.changes), meta: { changes: Number(result.changes), last_row_id: Number(result.lastInsertRowid) } } },
      })
      return statement([])
    },
    async batch(statements, diskMutation) {
      db.exec('BEGIN IMMEDIATE')
      let staged, result
      try {
        result = statements.map(s => { const r = s._run(); return { success: true, changes: Number(r.changes), meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } } })
        staged = diskMutation?.()
        if (staged?.then) throw new Error('disk_mutation_must_be_synchronous')
        db.exec('COMMIT')
      } catch (error) {
        let recoveryError = false
        try { db.exec('ROLLBACK') } catch { recoveryError = true }
        try { staged?.rollback?.() } catch { recoveryError = true }
        if (recoveryError) throw new Error('mutation_rollback_failed')
        throw error
      }
      try { staged?.finalize?.() } catch { console.warn('ContextDock: a committed file backup could not yet be cleaned up.') }
      return result
    },
  }
}

export function createRuntime(config, context, oauth) {
  const vaultDir = path.resolve(context.path)
  if (!fs.existsSync(vaultDir) || !fs.statSync(vaultDir).isDirectory() || fs.realpathSync(vaultDir) !== vaultDir) throw new Error('context_folder_missing_or_symlink')
  const data = path.join(config.dataDir, 'contexts', context.id)
  fs.mkdirSync(data, { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(path.join(data, 'vault.sqlite'))
  db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;')
  for (const file of ['0001_init.sql', '0002_document_chunks.sql', '0003_sync_changes.sql', '0004_oauth.sql']) db.exec(fs.readFileSync(path.join(MIGRATIONS, file), 'utf8'))
  const memoryFile = path.join(data, 'memory.sqlite')
  const freshlyCreated = !fs.existsSync(memoryFile)
  const embedding = { ...config.embedding }
  const store = createMemoryStore(memoryFile, MIGRATIONS, { model: embedding.model || 'disabled', dimensions: embedding.dimensions || 4096 })
  const fingerprint = embeddingFingerprint(embedding)
  const old = store.db.prepare("SELECT value FROM memory_meta WHERE key='contextdock_embedding_fingerprint'").get()?.value
  if (old !== fingerprint) {
    store.transaction(() => {
      store.db.exec("UPDATE content_chunks SET vector_state='pending',vector_model=NULL,vector_dimensions=NULL,vector_blob=NULL,attempts=0,retry_at=NULL")
      store.db.prepare('INSERT OR REPLACE INTO memory_meta(key,value) VALUES(?,?)').run('contextdock_embedding_fingerprint', fingerprint)
    })
  }
  recoverVaultLedgerForNewDatabase({ store, vaultDir, freshlyCreated })
  const indexer = createVaultMemoryIndexer({ vaultDb: db, store, vaultDir, embedder: createEmbedder(embedding), maxRequestsPerMinute: 30, allowEmpty: true })
  const facts = createFactMemory(store)
  const hydrate = createMemoryHydrator({ facts, indexer, store })
  const bootstrap = createMemoryBootstrap({ store, hydrate })
  const documentGraph = createDocumentKnowledgeGraph(store)
  const ledger = createVaultLedger({ store, vaultDir })
  let stopped = false, background = null, timer = null, lastScan = 0
  let queue = Promise.resolve()
  const statCache = new Map()
  let scanWarnings = []
  const locked = callback => {
    const result = queue.then(callback, callback)
    queue = result.catch(() => {})
    return result
  }
  function resolveFile(relative, { existing = false } = {}) {
    relative = cleanPath(relative)
    const full = path.resolve(vaultDir, relative)
    if (!full.startsWith(vaultDir + path.sep)) throw new Error('invalid_path')
    let cursor = vaultDir
    for (const part of relative.split('/')) {
      cursor = path.join(cursor, part)
      if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) throw new Error('symlink_not_allowed')
    }
    if (existing && !fs.existsSync(full)) throw new Error('document_missing')
    return full
  }
  function diskWrite({ action, path: relative, content, isBin, from, to, expectedSha256, expectedExists }) {
    const source = resolveFile(action === 'rename' ? from : relative)
    const exists = fs.existsSync(source)
    if (expectedExists !== undefined && expectedExists !== exists) throw new VaultError('revision_conflict', 'The local file changed during this request.', 409)
    if (exists && expectedSha256) {
      const fd = fs.openSync(source, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
      const digest = crypto.createHash('sha256'), chunk = Buffer.alloc(65536)
      let read = 0
      try {
        const info = fs.fstatSync(fd)
        if (!info.isFile() || info.size > MAX_DOCUMENT) throw new VaultError('revision_conflict', 'The local file changed during this request.', 409)
        while (true) {
          const count = fs.readSync(fd, chunk, 0, chunk.length, null)
          if (!count) break
          read += count
          if (read > MAX_DOCUMENT) throw new VaultError('revision_conflict', 'The local file changed during this request.', 409)
          digest.update(chunk.subarray(0, count))
        }
      } finally { fs.closeSync(fd) }
      if (digest.digest('base64url') !== expectedSha256) throw new VaultError('revision_conflict', 'The local file changed during this request.', 409)
    }
    if (action === 'save') {
      const bytes = isBin ? Buffer.from(content, 'base64') : Buffer.from(content, 'utf8')
      if (bytes.length > (isBin ? MAX_DOCUMENT : MAX_TEXT)) throw new VaultError('too_large', isBin ? 'Attachment exceeds 16 MiB.' : 'Text exceeds 2 MiB.', 413)
      fs.mkdirSync(path.dirname(source), { recursive: true })
      const suffix = crypto.randomBytes(8).toString('hex')
      const temp = path.join(path.dirname(source), '.contextdock-write-' + suffix)
      const backup = path.join(path.dirname(source), '.contextdock-backup-' + suffix)
      let tempCreated = false, backupCreated = false, replaced = false
      try {
        const fd = fs.openSync(temp, 'wx', 0o600); tempCreated = true
        try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
        if (exists) { fs.copyFileSync(source, backup, fs.constants.COPYFILE_EXCL); backupCreated = true }
        fs.renameSync(temp, source); tempCreated = false; replaced = true
      } catch (error) {
        if (replaced) { if (backupCreated) fs.renameSync(backup, source); else fs.rmSync(source, { force: true }) }
        if (tempCreated) fs.rmSync(temp, { force: true })
        if (backupCreated) fs.rmSync(backup, { force: true })
        throw error
      }
      return {
        rollback() { if (backupCreated) fs.renameSync(backup, source); else fs.unlinkSync(source) },
        finalize() { if (backupCreated) fs.unlinkSync(backup) },
      }
    }
    if (action === 'delete') {
      if (!exists) throw new VaultError('revision_conflict', 'The local file no longer exists.', 409)
      const backup = path.join(path.dirname(source), '.contextdock-delete-' + crypto.randomBytes(8).toString('hex'))
      fs.renameSync(source, backup)
      return { rollback: () => fs.renameSync(backup, source), finalize: () => fs.unlinkSync(backup) }
    }
    if (action === 'rename') {
      const target = resolveFile(to)
      if (!exists || fs.existsSync(target)) throw new VaultError('revision_conflict', 'The source or destination changed during this request.', 409)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.renameSync(source, target)
      return { rollback: () => fs.renameSync(target, source), finalize() {} }
    }
    throw new Error('invalid_disk_action')
  }
  function scan({ force = false } = {}) {
    if (!force && Date.now() - lastScan < 1500) return { state: 'unchanged', documents: countDocuments(), warnings: scanWarnings }
    const files = new Map(), present = new Set(), warnings = []
    const existing = new Map(db.prepare('SELECT path,sha256,version,updated_at,updated_by,deleted_at FROM documents').all().map(x => [x.path, x]))
    const visit = (dir, depth = 0) => {
      if (depth > 32) throw new Error('context_depth_limit')
      for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
        if (item.name.startsWith('.') || SKIP.has(item.name) || item.isSymbolicLink()) continue
        const full = path.join(dir, item.name)
        if (item.isDirectory()) { visit(full, depth + 1); continue }
        if (!item.isFile()) continue
        const relative = path.relative(vaultDir, full).split(path.sep).join('/')
        try { cleanPath(relative) } catch { continue }
        present.add(relative)
        if (present.size > 10000) throw new Error('context_file_count_limit')
        const info = fs.statSync(full)
        if (info.size > (isBinaryPath(relative) ? MAX_DOCUMENT : MAX_TEXT)) {
          warnings.push({ path: relative, reason: 'file_too_large', bytes: info.size })
          // A known file that grows beyond the limit is not deleted and its old
          // version must not be silently presented as current content.
          if (existing.get(relative) && !existing.get(relative).deleted_at) {
            scanWarnings = warnings
            throw new Error('indexed_file_exceeds_size_limit: ' + relative)
          }
          continue
        }
        const signature = [info.mtimeMs, info.ctimeMs, info.size, info.ino].join(':')
        const cached = statCache.get(relative), old = existing.get(relative)
        const unchanged = cached?.signature === signature && old && !old.deleted_at && cached.hash === old.sha256
        files.set(relative, { hash: unchanged ? cached.hash : null, signature, full, binary: isBinaryPath(relative) })
      }
    }
    visit(vaultDir)
    let changes = 0
    db.exec('BEGIN IMMEDIATE')
    try {
      const insert = db.prepare('INSERT INTO documents(path,content,sha256,version,updated_at,updated_by) VALUES(?,?,?,?,?,?)')
      const update = db.prepare('UPDATE documents SET content=?,sha256=?,version=?,updated_at=?,updated_by=?,deleted_at=NULL WHERE path=?')
      const revision = db.prepare('INSERT INTO revisions(path,version,content,sha256,updated_at,updated_by) VALUES(?,?,?,?,?,?)')
      const archive = old => {
        let content = db.prepare('SELECT content FROM documents WHERE path=?').get(old.path).content
        const marker = /^__CHUNKED__:(\d+):(\d+)$/.exec(content)
        if (marker) {
          const rows = db.prepare('SELECT chunk_index,data FROM document_chunks WHERE path=? ORDER BY chunk_index').all(old.path)
          const literal = !rows.length && sha(Buffer.from(content, 'utf8')) === old.sha256
          if (!literal) {
            if (rows.length !== Number(marker[1]) || rows.some((row, i) => row.chunk_index !== i)) throw new Error('revision_content_unavailable')
            content = rows.map(row => row.data).join('')
            if (content.length !== Number(marker[2])) throw new Error('revision_content_unavailable')
          }
        }
        revision.run(old.path, old.version, content, old.sha256, old.updated_at, old.updated_by)
      }
      const now = new Date().toISOString()
      for (const [relative, file] of files) {
        const old = existing.get(relative)
        if (file.hash && old && !old.deleted_at && old.sha256 === file.hash) continue
        // The manifest holds metadata only. At most one bounded file payload
        // is read and bound to SQLite at a time, regardless of folder size.
        const limit = file.binary ? MAX_DOCUMENT : MAX_TEXT
        const fd = fs.openSync(file.full, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0))
        let bytes
        try {
          const before = fs.fstatSync(fd)
          const signature = value => [value.mtimeMs, value.ctimeMs, value.size, value.ino].join(':')
          if (!before.isFile() || before.size > limit || signature(before) !== file.signature) throw new Error('document_changed_during_scan')
          const buffer = Buffer.allocUnsafe(before.size + 1)
          let length = 0
          while (length < buffer.length) {
            const count = fs.readSync(fd, buffer, length, buffer.length - length, null)
            if (!count) break
            length += count
          }
          if (length !== before.size || signature(fs.fstatSync(fd)) !== file.signature) throw new Error('document_changed_during_scan')
          bytes = buffer.subarray(0, length)
        } finally { fs.closeSync(fd) }
        file.hash = sha(bytes)
        if (old && !old.deleted_at && old.sha256 === file.hash) continue
        const content = file.binary ? bytes.toString('base64') : bytes.toString('utf8')
        if (old) { if (!old.deleted_at) archive(old); update.run(content, file.hash, old.version + 1, now, 'local-file', relative); db.prepare('DELETE FROM document_chunks WHERE path=?').run(relative) }
        else insert.run(relative, content, file.hash, 1, now, 'local-file')
        changes++
      }
      for (const old of existing.values()) if (!old.deleted_at && !present.has(old.path)) {
        archive(old)
        db.prepare('UPDATE documents SET deleted_at=?,version=version+1,updated_at=?,updated_by=? WHERE path=?').run(now, now, 'local-file', old.path)
        db.prepare('DELETE FROM document_chunks WHERE path=?').run(old.path)
        changes++
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    for (const [relative, file] of files) statCache.set(relative, { signature: file.signature, hash: file.hash })
    for (const key of statCache.keys()) if (!present.has(key)) statCache.delete(key)
    scanWarnings = warnings
    lastScan = Date.now()
    indexer.syncStep()
    return { state: 'indexed', documents: files.size, changes, warnings }
  }
  function countDocuments() { return Number(db.prepare('SELECT COUNT(*) AS n FROM documents WHERE deleted_at IS NULL').get().n) }
  function persist(callback) {
    const result = callback()
    resolveFile('Agent Memory/Memory Engine/structured-ledger.json')
    ledger.exportSnapshot()
    return result
  }
  const memory = {
    ...facts,
    aliasSubject: args => persist(() => facts.aliasSubject(args)),
    bootstrap: args => bootstrap(args), context: args => hydrate(args), documentGraph: args => documentGraph(args),
    status: () => ({ ...indexer.status(), provider: embedding.provider, model: embedding.model, dimensions: embedding.dimensions, enabled: embedding.provider !== 'none', sourceExpected: countDocuments(), embeddingActivity: embeddingTelemetry(store) }),
    search: (query, options) => indexer.search(query, options), sources: (limit, offset) => store.listSources(limit, offset), fetch: id => store.findChunk(id), relations: (p, limit) => store.relations(p, limit), jobs: limit => store.recentJobs(limit),
    propose: args => persist(() => facts.propose(args)), commit: (id, options) => persist(() => facts.commit(id, options)), reject: id => persist(() => facts.reject(id)), forget: (id, confirm) => persist(() => facts.forget(id, confirm)),
    recall: options => facts.recall(options), candidates: limit => facts.candidates(limit), timeline: limit => facts.timeline(limit), graph: limit => facts.graph(limit),
    link: args => persist(() => facts.link(args)), unlink: (id, confirm) => persist(() => facts.unlink(id, confirm)), observe: args => persist(() => facts.observe(args)), correct: (id, args) => persist(() => facts.correct(id, args)), explain: id => facts.explain(id),
    checkpoint: args => persist(() => facts.checkpoint(args)), checkpoints: (sessionRef, limit) => facts.checkpoints(sessionRef, limit),
  }
  const env = {
    MEMORY: memory, DB: createD1(db), OAUTH: oauth, VAULT_DIR: vaultDir, APP_NAME: 'ContextDock',
    MCP_ACCESS_TOKEN: config.token, MCP_OAUTH_PASSWORD: config.oauthPassword,
    MCP_ALLOWED_HOSTS: ['localhost', '127.0.0.1', ...(config.publicUrl ? [new URL(config.publicUrl).hostname] : [])].join(','),
    onDiskWrite: diskWrite,
    verifyVaultCapture(relative, expected) {
      if (relative && typeof relative === 'object') { expected = relative.content; relative = relative.path }
      try { const actual = fs.readFileSync(resolveFile(relative, { existing: true }), 'utf8'); return expected === undefined ? true : actual === expected } catch { return false }
    },
    ROOM: { idFromName: () => context.id, get: () => ({ fetch: async () => new Response('ok') }) },
  }
  try { scan({ force: true }) } catch (error) { indexer.stop(); store.close(); db.close(); throw error }
  function schedule() {
    if (stopped || background) return
    background = locked(async () => {
      scan()
      if (embedding.provider !== 'none') await indexer.embedStep({ concurrency: 1 })
    }).catch(error => { runtime.lastError = error?.code || 'index_update_failed' }).finally(() => { background = null })
  }
  timer = setInterval(schedule, 15000)
  timer.unref()
  if (embedding.provider !== 'none') schedule()
  const runtime = {
    context, env, db, store, memory, lastError: null,
    summary: () => ({ ...context, documents: countDocuments(), embedding: { provider: embedding.provider, model: embedding.model, enabled: embedding.provider !== 'none' } }),
    status: () => ({ context: runtime.summary(), vault: { documents: countDocuments() }, memory: memory.status(), lastError: runtime.lastError, warnings: scanWarnings }),
    reindex: () => locked(() => scan({ force: true })),
    run: callback => {
      if (stopped) return Promise.reject(Object.assign(new Error('context_reloading'), { status: 503 }))
      return locked(async () => { if (stopped) throw Object.assign(new Error('context_reloading'), { status: 503 }); scan({ force: true }); return callback() })
    },
    handler: auth => createVaultMcpHandler(env, { auth, onEvent: async () => { lastScan = 0 } }),
    async close() { stopped = true; clearInterval(timer); await queue; indexer.stop(); store.close(); db.close() },
  }
  env.runMcpTool = callback => runtime.run(callback)
  return runtime
}

export async function decodeMcpResponse(response) {
  const text = await response.text()
  if (response.headers.get('content-type')?.includes('text/event-stream')) {
    const frames = text.split(/\r?\n\r?\n/).map(frame => frame.split(/\r?\n/).filter(line => line.startsWith('data:')).map(line => line.slice(5).trim()).join('\n')).filter(Boolean)
    const messages = frames.map(data => JSON.parse(data))
    return messages.find(message => Object.hasOwn(message, 'id')) || messages.at(-1)
  }
  return JSON.parse(text)
}
export async function callLocalTool(runtime, name, args = {}) {
  if (!MCP_TOOL_NAMES.includes(name)) throw new Error('tool_not_found')
  const response = await runtime.handler({ source: 'static', scope: 'mcp:read mcp:write' }).fetch(new Request('http://127.0.0.1/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) }))
  const rpc = await decodeMcpResponse(response)
  if (rpc.error) return { ok: false, error: 'tool_error', message: rpc.error.message }
  const result = rpc.result
  const preserveError = data => result?.isError ? { ...data, ok: false, error: data?.error || 'tool_error' } : data
  if (result?.structuredContent) return preserveError(result.structuredContent)
  const text = result?.content?.find(item => item.type === 'text')?.text
  try { return preserveError(JSON.parse(text)) } catch { return { ok: !result?.isError, ...(result?.isError ? { error: 'tool_error' } : {}), result } }
}
