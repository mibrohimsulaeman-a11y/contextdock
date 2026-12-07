import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { createNvidiaEmbedder, redactEmbeddingText } from './nvidia.mjs'

const TEXT_TYPES = new Set([
  '.md', '.markdown', '.txt', '.py', '.json', '.jsonl', '.sql', '.toml',
  '.yaml', '.yml', '.html', '.css', '.csv', '.tsv', '.xml', '.canvas', '.service',
])
const IMAGE_TYPES = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp'])
const MAX_DOCUMENT_BYTES = 32 * 1024 * 1024
const MAX_EXTRACTED_CHARS = 1_200_000
const CHUNK_CHARS = 2_400
const OVERLAP_CHARS = 180
const MAX_CHUNKS_PER_SOURCE = 500
const SENSITIVE_BASENAME = /(?:^|[._-])(?:secret|credential|token|password|private-key|auth)(?:[._-]|$)/i
const GENERATED_ARTIFACT = /\.(?:pyc|pyo|sqlite|sqlite3|db|log|stderr|tmp|lock|gz)(?:-(?:wal|shm))?$/i
function isGeneratedArtifact(relative) {
  const parts = relative.toLowerCase().split('/')
  return relative === 'Agent Memory/Memory Engine/structured-ledger.json'
    || parts.includes('__pycache__') || GENERATED_ARTIFACT.test(relative)
    || (parts.includes('logs') && /\.(?:jsonl|txt|gz)$/i.test(relative))
}
const datetime = () => new Date().toISOString()

function safeSourceFile(vaultRoot, relative) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative)
    || relative.includes('\0') || relative.split(/[\\/]/).some(p => !p || p === '..' || p.startsWith('.'))) {
    throw new Error('unsafe_source_path')
  }
  const root = fs.realpathSync(vaultRoot)
  const candidate = path.resolve(root, relative)
  if (!candidate.startsWith(root + path.sep)) throw new Error('outside_vault')
  const info = fs.lstatSync(candidate)
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('non_regular_vault_file')
  if (info.size > MAX_DOCUMENT_BYTES) return { file: candidate, size: info.size, tooLarge: true }
  if (fs.realpathSync(candidate) !== candidate) throw new Error('symlinked_source')
  return { file: candidate, size: info.size, tooLarge: false }
}

function extractPdf(file) {
  const result = spawnSync('pdftotext', ['-enc', 'UTF-8', '-nopgbrk', file, '-'], {
    encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, timeout: 20_000, windowsHide: true,
  })
  return result.status === 0 && !result.error ? result.stdout : ''
}

function extractImage(file) {
  const result = spawnSync('tesseract', [file, 'stdout', '-l', 'eng+ind'], {
    encoding: 'utf8', maxBuffer: 2 * 1024 * 1024, timeout: 12_000, windowsHide: true,
  })
  return result.status === 0 && !result.error ? result.stdout : ''
}

export function splitIntoChunks(text) {
  const safe = redactEmbeddingText(String(text || '').replace(/\0/g, ' '))
    .slice(0, MAX_EXTRACTED_CHARS)
  const chunks = []
  if (!safe.trim()) return chunks
  let offset = 0
  while (offset < safe.length && chunks.length < MAX_CHUNKS_PER_SOURCE) {
    let end = Math.min(safe.length, offset + CHUNK_CHARS)
    if (end < safe.length) {
      const candidate = safe.lastIndexOf('\n', end)
      if (candidate > offset + CHUNK_CHARS * 0.6) end = candidate + 1
    }
    const part = safe.slice(offset, end).trim()
    if (part) {
      const before = safe.slice(0, offset)
      const lineStart = 1 + (before.match(/\n/g)?.length || 0)
      const lineEnd = lineStart + (part.match(/\n/g)?.length || 0)
      chunks.push({ content: part, lineStart, lineEnd })
    }
    if (end >= safe.length) break
    offset = Math.max(offset + 1, end - OVERLAP_CHARS)
  }
  return chunks
}

function wikilinks(text) {
  const found = new Set()
  const pattern = /\[\[([^\]]{1,320})\]\]/g
  let match
  while ((match = pattern.exec(text)) !== null && found.size < 500) {
    const target = match[1].split('|')[0].split('#')[0].trim()
    if (target && !target.startsWith('.')) found.add(target)
  }
  return [...found]
}

export function prepareVaultSource(vaultRoot, row) {
  const extension = path.extname(row.path).toLowerCase()
  const { file, size, tooLarge } = safeSourceFile(vaultRoot, row.path)
  // Refuse oversize file reads. The source stays visible as metadata only.
  const bytes = tooLarge ? null : fs.readFileSync(file)
  if (bytes) {
    const actualHash = crypto.createHash('sha256').update(bytes).digest('base64url')
    if (actualHash !== row.sha256) throw new Error('source_revision_not_scanned')
  }
  if (isGeneratedArtifact(row.path)) {
    // Keep the Vault file in the source catalog, but never embed generated
    // cache/database/log content that churns and invalidates valid vectors.
    return {
      path: row.path, sha256: row.sha256, version: row.version,
      sourceType: extension || 'unknown', contentType: 'artifact',
      status: 'metadata_only', byteSize: size, chunks: [], links: [],
    }
  }
  let text = ''
  const dangerousName = SENSITIVE_BASENAME.test(path.basename(row.path))
  if (!tooLarge && !dangerousName) {
    if (TEXT_TYPES.has(extension)) text = bytes.toString('utf8')
    else if (extension === '.pdf') text = extractPdf(file)
    else if (IMAGE_TYPES.has(extension)) text = extractImage(file)
  }
  const status = text.trim() ? 'indexed' : 'metadata_only'
  // All source types enter the catalog; unsupported/sensitive binary bytes
  // never leave the device. Only the file metadata is embedded.
  const fallbackText = 'Vault file: ' + row.path + '. Format: ' + (extension || 'unknown')
    + '. Bytes: ' + size + '. Content unavailable for text retrieval.'
  const chunks = splitIntoChunks(status === 'indexed' ? text : fallbackText)
  return {
    path: row.path, sha256: row.sha256, version: row.version,
    sourceType: extension || 'unknown', contentType: status === 'indexed' ? 'text' : 'metadata',
    status, byteSize: size, chunks, links: status === 'indexed' && extension === '.md' ? wikilinks(text) : [],
  }
}

export function createVaultMemoryIndexer({
  vaultDb, store, vaultDir, embedder = null,
  maxRequestsPerMinute = 36, syncIntervalMs = 12_000, allowEmpty = false,
} = {}) {
  if (!vaultDb || !store || !vaultDir) throw new TypeError('vault indexer requires source database, store and vault')
  let timer = null, running = false, closed = false
  let cursor = 0, cachedManifest = [], lastError = null, lastSync = null, sourcePending = 0
  const queryCache = new Map(), retrySourcesAfter = new Map()
  const resolvedEmbedder = embedder || createNvidiaEmbedder({
    beforeRequest: async () => {
      // Reserve every actual HTTP attempt, including retries, in the same SQLite
      // ledger used by the standalone worker and interactive search process.
      while (!closed) {
        const reservation = store.reserveNvidiaRequest(maxRequestsPerMinute)
        if (reservation.granted) return
        await new Promise(resolve => setTimeout(resolve, reservation.waitMs))
      }
      throw new Error('indexer_stopped')
    },
  })

  function loadManifest() {
    if (!fs.existsSync(vaultDir) || !fs.statSync(vaultDir).isDirectory()) throw new Error('vault_unavailable')
    const rows = vaultDb.prepare('SELECT path,sha256,version FROM documents WHERE deleted_at IS NULL ORDER BY path').all()
    if (rows.length === 0 && !allowEmpty) throw new Error('empty_vault_requires_manual_confirmation')
    return rows
  }
  function syncStep(maxFiles = 15) {
    const manifest = loadManifest()
    cachedManifest = manifest
    const activePaths = new Set(manifest.map(row => row.path))
    // Only a successful, nonempty manifest may trigger deletions.
    const removed = store.removeMissing(activePaths)
    const known = new Map(store.db.prepare('SELECT path,sha256,source_version,content_type FROM content_sources').all()
      .map(row => [row.path, row]))
    const toUpdate = manifest.filter(row => {
      const old = known.get(row.path)
      return old?.sha256 !== row.sha256 || old?.source_version !== row.version
        || (isGeneratedArtifact(row.path) && old?.content_type !== 'artifact')
    })
    sourcePending = toUpdate.length
    const eligible = toUpdate.filter(row => (retrySourcesAfter.get(row.path) || 0) <= Date.now())
    let changed = 0, errors = 0
    for (const row of eligible.slice(0, maxFiles)) {
      try {
        const prepared = prepareVaultSource(vaultDir, row)
        if (store.recordSource(prepared)) changed++
        retrySourcesAfter.delete(row.path)
      } catch (error) {
        errors++
        // Do not let a permanently invalid file starve all later source changes.
        retrySourcesAfter.set(row.path, Date.now() + (error?.message === 'source_revision_not_scanned' ? 4_000 : 60_000))
        lastError = error?.message === 'source_revision_not_scanned' ? 'source_revision_race' : 'source_read_error'
      }
    }
    cursor = manifest.length ? (cursor + Math.min(maxFiles, eligible.length)) % manifest.length : 0
    lastSync = datetime()
    if (changed || removed || errors) store.job('source_sync', errors ? 'partial' : 'ok', changed + removed,
      errors ? lastError : null)
    return { changed, removed, errors, total: manifest.length, nextCursor: cursor }
  }

  let consecutiveOutages = 0, embeddingCooldownUntil = 0
  async function embedStep({ concurrency = 1 } = {}) {
    if (Date.now() < embeddingCooldownUntil) return { state: 'cooldown', count: 0, requests: 0 }
    const parallel = Math.max(1, Math.min(4, Math.floor(Number(concurrency) || 1)))
    // Leave some of the account's reported 40 RPM for interactive queries.
    // Completed batch jobs persist the rolling window across worker restarts.
    const minute = store.db.prepare("SELECT COUNT(*) AS total FROM memory_jobs WHERE kind='embed_batch' AND started_at >= datetime('now','-1 minute')").get()
    const rpmLimit = Math.max(1, Math.min(40, Math.floor(Number(maxRequestsPerMinute) || 36)))
    const available = Math.max(0, rpmLimit - minute.total)
    if (available === 0) return { state: 'rate_budget', count: 0, requests: 0 }
    const maxRequests = Math.min(parallel, available)
    const candidates = store.pendingChunks(8 * maxRequests)
    if (candidates.length === 0) {
      return { state: 'idle', count: 0, requests: 0 }
    }
    // Isolate repeatedly failing chunks, so a single pathological passage
    // cannot cause seven otherwise valid embeddings to retry forever.
    // Keep the same global RPM budget and bounded request concurrency.
    const batches = []
    for (const row of candidates) {
      const fragile = row.attempts >= 3
      const last = batches.at(-1)
      if (!fragile && last && last.length < 8 && last[0].attempts < 3) {
        last.push(row)
      } else if (batches.length < maxRequests) {
        batches.push([row])
      } else {
        break
      }
    }
    const selectedCount = batches.reduce((total, batch) => total + batch.length, 0)
    const results = await Promise.all(batches.map(async batch => {
      try {
        const result = await resolvedEmbedder(batch.map(row => row.content), 'passage')
        const inserted = store.completeEmbeddings(batch, result.vectors)
        store.job('embed_batch', 'ok', inserted)
        return { count: inserted }
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : 'embedding_failure'
        store.retryEmbeddings(batch, code)
        return { count: 0, error: code }
      }
    }))
    const count = results.reduce((total, result) => total + result.count, 0)
    const failures = results.filter(result => result.error)
    if (failures.length) {
      lastError = failures[0].error
      // When *all* requests fail, let an unstable provider recover before
      // taking the next fresh batch. Source sync still continues meanwhile.
      if (failures.length === batches.length) {
        consecutiveOutages++
        embeddingCooldownUntil = Date.now() + Math.min(120_000, 15_000 * 2 ** Math.min(consecutiveOutages - 1, 3))
      } else {
        consecutiveOutages = 0
        embeddingCooldownUntil = 0
      }
    } else {
      consecutiveOutages = 0
      embeddingCooldownUntil = 0
    }
    return {
      state: failures.length ? (count ? 'partial' : 'retry') : 'ok',
      count, attempted: selectedCount, requests: batches.length,
      ...(failures.length ? { error: failures[0].error } : {}),
    }
  }

  async function search(query, { limit = 12, scopeId = 'owner', semantic = true } = {}) {
    const input = String(query || '').trim()
    if (!input || input.length > 500) throw new Error('invalid_search_query')
    const lexical = store.lexicalSearch(input, scopeId, 200)
    let semanticRows = [], semanticError = null
    const hasVectors = store.stats().chunks.ready > 0
    if (semantic && hasVectors) {
      try {
        const cacheKey = scopeId + ':' + input
        let cached = queryCache.get(cacheKey)
        if (!cached || cached.expires < Date.now()) {
          const out = await resolvedEmbedder([input], 'query')
          cached = { vector: out.vectors[0], expires: Date.now() + 15 * 60_000 }
          queryCache.set(cacheKey, cached)
          if (queryCache.size > 96) queryCache.delete(queryCache.keys().next().value)
        }
        semanticRows = store.semanticSearch(cached.vector, scopeId)
      } catch { semanticError = 'semantic_unavailable' }
    }
    const results = store.fuse(lexical, semanticRows, limit, input)
    return { query: input, results, semanticEnabled: semantic && hasVectors,
      ...(semanticError ? { warning: semanticError } : {}) }
  }

  function status() {
    // The server-side indexer is not scheduled when a separate systemd worker
    // performs scans; show the worker's durable heartbeat in MCP status.
    const workerScan = store.db.prepare("SELECT MAX(started_at) AS at FROM memory_jobs WHERE kind='source_scan' AND state='ok'").get()?.at
    const persistedScan = workerScan ? workerScan.replace(' ', 'T') + 'Z' : null
    return { ...store.stats(), lastSync: lastSync || persistedScan, lastError,
      ingestionMode: 'background_resumable', sourceCursor: cursor, sourcePending, sourceTotal: cachedManifest.length }
  }

  async function tick() {
    if (closed || running) return
    running = true
    try { syncStep(); await embedStep() }
    catch (error) {
      lastError = ['vault_unavailable', 'empty_vault_requires_manual_confirmation'].includes(error?.message)
        ? error.message : 'memory_sync_failure'
      store.job('source_sync', 'failed', 0, lastError)
    } finally { running = false }
  }
  function schedule() {
    if (timer || closed) return
    void tick()
    timer = setInterval(() => { void tick() }, syncIntervalMs)
    // Keep a standalone indexer process alive until explicitly stopped.
  }
  function stop() { closed = true; if (timer) clearInterval(timer); timer = null }
  return { syncStep, embedStep, search, status, schedule, stop, get lastError() { return lastError } }
}
