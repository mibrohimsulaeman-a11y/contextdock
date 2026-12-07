import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { NVIDIA_EMBEDDING_MODEL as DEFAULT_MODEL, NVIDIA_EMBEDDING_DIMS as DEFAULT_DIMS } from './nvidia.mjs'

const now = () => new Date().toISOString()
const makeId = () => crypto.randomUUID()
const safeLimit = (value, max) => Math.max(1, Math.min(max, Number(value) || 1))

export function createMemoryStore(databasePath, migrationsDir, embedding = {}) {
  const NVIDIA_EMBEDDING_MODEL = embedding.model || DEFAULT_MODEL
  const NVIDIA_EMBEDDING_DIMS = embedding.dimensions || DEFAULT_DIMS
  if (typeof NVIDIA_EMBEDDING_MODEL !== 'string' || !Number.isInteger(NVIDIA_EMBEDDING_DIMS) || NVIDIA_EMBEDDING_DIMS < 1 || NVIDIA_EMBEDDING_DIMS > 16384) throw new Error('invalid_embedding_configuration')
  fs.mkdirSync(path.dirname(databasePath), { recursive: true, mode: 0o700 })
  const db = new DatabaseSync(databasePath)
  fs.chmodSync(databasePath, 0o600)
  db.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA secure_delete=ON;')
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const value = fn(); db.exec('COMMIT'); return value }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  transaction(() => {
    db.exec(fs.readFileSync(path.join(migrationsDir, 'memory_0001.sql'), 'utf8'))
    db.exec(fs.readFileSync(path.join(migrationsDir, 'memory_0002.sql'), 'utf8'))
    db.exec(fs.readFileSync(path.join(migrationsDir, 'memory_0003.sql'), 'utf8'))
    db.exec(fs.readFileSync(path.join(migrationsDir, 'memory_0004.sql'), 'utf8'))
    db.prepare('INSERT OR REPLACE INTO memory_meta(key,value) VALUES(?,?)').run('schema_version', '4')
  })
  let ftsAvailable = false
  try {
    transaction(() => db.exec(fs.readFileSync(path.join(migrationsDir, 'memory_fts.sql'), 'utf8')))
    ftsAvailable = true
  } catch { /* Node 22 ships SQLite without FTS5. A bounded LIKE fallback remains available. */ }

  function audit(actor, operation, target, outcome) {
    db.prepare('INSERT INTO memory_audit(actor,operation,target_ref,outcome) VALUES(?,?,?,?)')
      .run(actor, operation, target, outcome)
  }
  function recordSource({ path: p, sha256, version, sourceType, status, contentType,
    byteSize, chunks, links = [], scopeId = 'owner' }) {
    if (!p || !sha256 || !Array.isArray(chunks)) throw new TypeError('invalid source')
    const current = db.prepare('SELECT sha256,source_version,status,content_type FROM content_sources WHERE path=?').get(p)
    if (current?.sha256 === sha256 && current?.source_version === version && current?.status === status
      && current?.content_type === contentType) return false
    transaction(() => {
      // Preserve vectors AND retry schedules for text-identical chunks.
      // An unrelated append must not re-embed stable text or erase backoff.
      const reusable = new Map()
      const previous = db.prepare(
        "SELECT content_hash,vector_state,vector_blob,vector_model,vector_dimensions,attempts,retry_at " +
        "FROM content_chunks WHERE source_path=? " +
        "ORDER BY CASE vector_state WHEN 'ready' THEN 0 WHEN 'retry' THEN 1 WHEN 'pending' THEN 2 ELSE 3 END"
      ).all(p)
      for (const row of previous) {
        if (!reusable.has(row.content_hash)) reusable.set(row.content_hash, row)
      }
      db.prepare('INSERT INTO content_sources (path,sha256,source_version,source_type,scope_id,byte_size,status,content_type,updated_at,indexed_at) VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(path) DO UPDATE SET sha256=excluded.sha256,source_version=excluded.source_version,source_type=excluded.source_type,scope_id=excluded.scope_id,byte_size=excluded.byte_size,status=excluded.status,content_type=excluded.content_type,updated_at=excluded.updated_at,indexed_at=excluded.indexed_at')
        .run(p, sha256, version, sourceType, scopeId, byteSize, status, contentType, now(), now())
      db.prepare('DELETE FROM content_chunks WHERE source_path=?').run(p)
      db.prepare('DELETE FROM content_links WHERE source_path=?').run(p)
      const insert = db.prepare('INSERT INTO content_chunks (source_path,source_version,ordinal,path,content,content_hash,line_start,line_end,vector_state,vector_model,vector_dimensions,vector_blob,attempts,retry_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      chunks.forEach((chunk, i) => {
        const hash = crypto.createHash('sha256').update(chunk.content).digest('hex')
        const old = reusable.get(hash)
        const verified = old?.vector_state === 'ready'
          && old.vector_model === NVIDIA_EMBEDDING_MODEL
          && old.vector_dimensions === NVIDIA_EMBEDDING_DIMS
          && old.vector_blob?.length === NVIDIA_EMBEDDING_DIMS * 4
        const state = verified ? 'ready'
          : ['retry', 'failed'].includes(old?.vector_state) ? old.vector_state : 'pending'
        insert.run(p, version, i, p, chunk.content, hash, chunk.lineStart || 1, chunk.lineEnd || 1,
          state, verified ? NVIDIA_EMBEDDING_MODEL : null,
          verified ? NVIDIA_EMBEDDING_DIMS : null, verified ? old.vector_blob : null,
          state === 'retry' || state === 'failed' ? old.attempts : 0,
          state === 'retry' ? old.retry_at : null)
      })
      const linkInsert = db.prepare('INSERT OR IGNORE INTO content_links(source_path,target_ref,link_type) VALUES(?,?,?)')
      for (const target of [...new Set(links)]) linkInsert.run(p, target, 'wikilink')
      audit('indexer', 'source_upsert', p, 'ok')
    })
    return true
  }
  function removeMissing(activePaths) {
    const old = db.prepare('SELECT path FROM content_sources').all().map(x => x.path)
      .filter(p => !activePaths.has(p))
    if (!old.length) return 0
    transaction(() => {
      const stmt = db.prepare('DELETE FROM content_sources WHERE path=?')
      for (const p of old) { stmt.run(p); audit('indexer', 'source_remove', p, 'ok') }
    })
    return old.length
  }
  function pendingChunks(limit = 8) {
    return db.prepare("SELECT id,source_path,source_version,content_hash,content,attempts FROM content_chunks WHERE vector_state='pending' OR (vector_state='retry' AND retry_at <= ?) ORDER BY id LIMIT ?")
      .all(now(), safeLimit(limit, 32))
  }
  function completeEmbeddings(rows, vectors) {
    if (rows.length !== vectors.length) throw new TypeError('vector count mismatch')
    return transaction(() => {
      const update = db.prepare("UPDATE content_chunks SET vector_blob=?,vector_model=?,vector_dimensions=?,vector_state='ready',attempts=0,retry_at=NULL,updated_at=? WHERE id=? AND content_hash=? AND source_version=?")
      let updated = 0
      rows.forEach((row, i) => {
        const v = vectors[i]
        if (!(v instanceof Float32Array) || v.length !== NVIDIA_EMBEDDING_DIMS
          || !v.every(Number.isFinite)) throw new TypeError('invalid embedding')
        updated += Number(update.run(Buffer.from(v.buffer, v.byteOffset, v.byteLength),
          NVIDIA_EMBEDDING_MODEL, NVIDIA_EMBEDDING_DIMS, now(), row.id,
          row.content_hash, row.source_version).changes)
      })
      return updated
    })
  }
  function job(kind, state, itemCount = 0, errorCode = null) {
    db.prepare('INSERT INTO memory_jobs(kind,state,item_count,error_code,finished_at) VALUES(?,?,?,?,?)')
      .run(kind, state, itemCount, errorCode, now())
    db.prepare('DELETE FROM memory_jobs WHERE id NOT IN (SELECT id FROM memory_jobs ORDER BY id DESC LIMIT 500)').run()
  }
  function reserveNvidiaRequest(maxPerMinute = 36) {
    // Shared SQLite transaction keeps retried HTTP requests within the same
    // rolling budget across the indexer and interactive semantic searches.
    const limit = Math.max(1, Math.min(40, Math.floor(Number(maxPerMinute) || 36)))
    return transaction(() => {
      const recent = db.prepare("SELECT COUNT(*) AS total, MIN(strftime('%s',started_at)) AS oldest FROM memory_jobs WHERE kind='nvidia_http_request' AND started_at > datetime('now','-60 seconds')").get()
      if (recent.total >= limit) {
        const waitMs = Math.max(1000, Math.min(60_000,
          (Number(recent.oldest) + 61) * 1000 - Date.now()))
        return { granted: false, waitMs }
      }
      job('nvidia_http_request', 'issued')
      return { granted: true, waitMs: 0 }
    })
  }
  function retryEmbeddings(rows, errorCode) {
    const code = String(errorCode || 'embedding_failure').slice(0, 80)
    // Temporary NVIDIA outages must never permanently strand an otherwise valid chunk.
    const transient = /^embedding_(?:upstream_(?:429|5[0-9][0-9])|network_error|timeout|unavailable)$/.test(code)
    transaction(() => {
      const update = db.prepare('UPDATE content_chunks SET vector_state=?,attempts=?,retry_at=?,updated_at=? WHERE id=? AND content_hash=?')
      for (const row of rows) {
        const attempts = row.attempts + 1
        const exhausted = !transient && attempts >= 6
        const retry = new Date(Date.now() + Math.min(3_600_000, 30_000 * 2 ** Math.min(attempts, 10))).toISOString()
        update.run(exhausted ? 'failed' : 'retry', attempts, exhausted ? null : retry,
          now(), row.id, row.content_hash)
      }
      job('embed_batch', 'failed', rows.length, code)
    })
  }
  function requeueFailedEmbeddings(limit = 100) {
    // Explicit, bounded legacy recovery; never touch valid vectors or source documents.
    return transaction(() => {
      const rows = db.prepare("SELECT id FROM content_chunks WHERE vector_state='failed' AND vector_blob IS NULL ORDER BY id LIMIT ?")
        .all(safeLimit(limit, 500))
      const reset = db.prepare("UPDATE content_chunks SET vector_state='pending',attempts=0,retry_at=NULL,updated_at=? WHERE id=? AND vector_state='failed' AND vector_blob IS NULL")
      let recovered = 0
      for (const row of rows) recovered += Number(reset.run(now(), row.id).changes)
      if (recovered) job('embed_recovery', 'ok', recovered)
      return recovered
    })
  }
  function lexicalSearch(query, scopeId = 'owner', limit = 60) {
    const bounded = safeLimit(limit, 100)
    const resultCap = Math.max(200, bounded * 2)
    const words = String(query).normalize('NFKC').toLowerCase()
      .match(/[\p{L}\p{N}][\p{L}\p{N}_-]{1,}/gu)?.slice(0, 10) || []
    const rankByCoverage = rows => {
      const terms = [...new Set(words)]
      return rows.map((row, index) => {
        const content = new Set((String(row.source_path || '') + ' ' + String(row.content || ''))
          .normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}_-]{1,}/gu) || [])
        return { row, index, coverage: terms.reduce((count, term) => count + Number(content.has(term)), 0) }
      }).sort((a, b) => b.coverage - a.coverage || a.index - b.index).map(({ row }) => row)
    }
    if (ftsAvailable && words.length) {
      const expression = words.map(w => '"' + w + '"*').join(' OR ')
      try {
        const matches = db.prepare('SELECT c.id,c.source_path,c.source_version,c.ordinal,c.content,c.line_start,c.line_end,bm25(content_fts) AS lexical_score FROM content_fts CROSS JOIN content_chunks c ON c.id=content_fts.rowid CROSS JOIN content_sources s ON s.path=c.source_path WHERE content_fts MATCH ? AND s.scope_id=? ORDER BY lexical_score ASC LIMIT ?')
          .all(expression, scopeId, resultCap)
        if (matches.length) {
          const seen = new Set(matches.map(row => row.id))
          const extras = []
          for (const word of [...new Set(words)].filter(value => value.length >= 3).slice(0, 8)) {
            const tokenMatches = db.prepare('SELECT c.id,c.source_path,c.source_version,c.ordinal,c.content,c.line_start,c.line_end,bm25(content_fts) AS lexical_score FROM content_fts CROSS JOIN content_chunks c ON c.id=content_fts.rowid CROSS JOIN content_sources s ON s.path=c.source_path WHERE content_fts MATCH ? AND s.scope_id=? ORDER BY lexical_score ASC LIMIT ?')
              .all('"' + word.replaceAll('"', '') + '"*', scopeId, resultCap)
            for (const row of tokenMatches) {
              if (!seen.has(row.id)) {
                seen.add(row.id)
                extras.push(row)
              }
            }
          }
          return rankByCoverage([...matches, ...extras]).slice(0, resultCap)
        }
      } catch { /* Malformed terms or unavailable FTS fall through to literal search. */ }
    }
    const escapeLike = value => String(value).replaceAll('\\', '\\\\')
      .replaceAll('%', '\\%').replaceAll('_', '\\_')
    const needle = '%' + escapeLike(String(query).slice(0, 120)) + '%'
    const select = 'SELECT c.id,c.source_path,c.source_version,c.ordinal,c.content,c.line_start,c.line_end,0 AS lexical_score FROM content_chunks c JOIN content_sources s ON s.path=c.source_path WHERE s.scope_id=? AND '
    const exact = db.prepare(select + "(c.path LIKE ? ESCAPE '\\' OR c.content LIKE ? ESCAPE '\\') ORDER BY c.id DESC LIMIT ?")
      .all(scopeId, needle, needle, resultCap * 4)
    if (!words.length) return exact
    // FTS builds vary across Node/SQLite releases. Fall back to bounded token
    // matches so multi-word requests still retrieve relevant Vault documents.
    const tokens = [...new Set(words.filter(word => word.length >= 3))].slice(0, 8)
    if (!tokens.length) return []
    const clauses = tokens.map(() => "(c.path LIKE ? ESCAPE '\\' OR c.content LIKE ? ESCAPE '\\')").join(' OR ')
    const args = tokens.flatMap(word => {
      const token = '%' + escapeLike(word) + '%'
      return [token, token]
    })
    const tokenMatches = db.prepare(select + '(' + clauses + ') ORDER BY c.id DESC LIMIT ?')
      .all(scopeId, ...args, resultCap * 4)
    const merged = new Map([...exact, ...tokenMatches].map(row => [row.id, row]))
    return rankByCoverage([...merged.values()]).slice(0, resultCap)
  }
  function semanticSearch(vector, scopeId = 'owner', limit = 60) {
    if (!(vector instanceof Float32Array) || vector.length !== NVIDIA_EMBEDDING_DIMS) return []
    const rows = db.prepare("SELECT c.id,c.source_path,c.source_version,c.ordinal,c.content,c.line_start,c.line_end,c.vector_blob FROM content_chunks c JOIN content_sources s ON s.path=c.source_path WHERE s.scope_id=? AND c.vector_state='ready' AND c.vector_model=? AND c.vector_dimensions=?")
      .all(scopeId, NVIDIA_EMBEDDING_MODEL, NVIDIA_EMBEDDING_DIMS)
    const top = [], cap = safeLimit(limit, 100)
    for (const row of rows) {
      const bytes = row.vector_blob
      if (!bytes || bytes.length !== NVIDIA_EMBEDDING_DIMS * 4) continue
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      let score = 0
      for (let i = 0; i < NVIDIA_EMBEDDING_DIMS; i++) score += vector[i] * view.getFloat32(i * 4, true)
      const candidate = { ...row, vector_blob: undefined, similarity: score }
      if (top.length < cap || score > top[top.length - 1].similarity) {
        let at = top.findIndex(x => score > x.similarity)
        if (at < 0) at = top.length
        top.splice(at, 0, candidate)
        if (top.length > cap) top.pop()
      }
    }
    return top
  }
  function sourceRankFactor(sourcePath) {
    const root = String(sourcePath || '').split('/')[0].toLowerCase().trim()
    // Historical copies must remain retrievable, but should not outrank an
    // equally relevant live note solely because of FTS/vector tie ordering.
    if (root.startsWith('_backup') || root.startsWith('90 archive')
      || root === 'archive' || root === 'backup' || root === 'backups') return 0.35
    if (root === '70 decisions') return 1.3
    if (root === '20 initiatives') return 1.2
    if (root === '00 command center') return 1.15
    if (root === 'agent memory') return 0.86
    if (/^session[-_]/i.test(String(sourcePath || ''))) return 0.75
    return 1
  }
  function fuse(lexical, semantic, limit = 12, query = '') {
    const normalize = value => String(value || '').normalize('NFKC').toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
    const queryPhrase = ' ' + normalize(query) + ' '
    const projects = String(query).trim() ? db.prepare(
      "SELECT DISTINCT project_ref AS name FROM memory_checkpoints WHERE scope_id='owner' AND project_ref IS NOT NULL AND project_ref!='' " +
      "UNION SELECT canonical_name AS name FROM memory_subjects WHERE scope_id='owner'"
    ).all().map(row => ({ name: row.name, phrase: ' ' + normalize(row.name) + ' ' }))
      .filter(row => row.phrase.trim() && queryPhrase.includes(row.phrase))
      .sort((a, b) => b.phrase.length - a.phrase.length) : []
    const activeProject = projects[0]?.phrase || ''
    const queryTerms = [...new Set(normalize(query).split(' ').filter(term => term.length >= 2))]
    const projectFactor = row => {
      if (!activeProject) return 1
      if ((' ' + normalize(row.source_path) + ' ').includes(activeProject)) return 1.8
      if ((' ' + normalize(row.content) + ' ').includes(activeProject)) return 1.35
      return 0.55
    }
    const merged = new Map()
    for (const [name, list] of [['lexical', lexical], ['semantic', semantic]]) {
      list.forEach((row, i) => {
        const match = merged.get(row.id) || { ...row, score: 0, signals: [] }
        match.score += 1 / (61 + i)
        match.signals.push(name)
        if (name === 'semantic') match.similarity = row.similarity
        merged.set(row.id, match)
      })
    }
    for (const row of merged.values()) {
      const contentTerms = new Set(normalize(row.source_path + ' ' + row.content).split(' '))
      const coverage = queryTerms.length
        ? queryTerms.reduce((count, term) => count + Number(contentTerms.has(term)), 0) / queryTerms.length
        : 0
      row.score *= sourceRankFactor(row.source_path) * projectFactor(row) * (1 + coverage * 1.5)
    }
    // Retrieval must not spend most of the answer budget on adjacent chunks
    // from the same long checkpoint. Preserve up to two per source first.
    const ordered = [...merged.values()].sort((a, b) => b.score - a.score)
    const selected = [], countBySource = new Map()
    for (const row of ordered) {
      const count = countBySource.get(row.source_path) || 0
      if (count >= 2) continue
      countBySource.set(row.source_path, count + 1)
      selected.push(row)
      if (selected.length >= safeLimit(limit, 30)) break
    }
    return selected.map(row => ({
        chunkId: row.id, sourcePath: row.source_path, sourceVersion: row.source_version,
        ordinal: row.ordinal, snippet: row.content.slice(0, 1600),
        lineStart: row.line_start, lineEnd: row.line_end,
        sourceRef: row.source_path + '#L' + row.line_start + '-L' + row.line_end,
        rankScore: Number(row.score.toFixed(6)), signals: row.signals,
        ...(row.similarity === undefined ? {} : { similarity: Number(row.similarity.toFixed(4)) }),
      }))
  }
  function stats() {
    const sources = db.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(status='indexed'),0) AS text_sources,COALESCE(SUM(status='metadata_only'),0) AS metadata_only,COALESCE(SUM(status='error'),0) AS errors FROM content_sources").get()
    const chunks = db.prepare("SELECT COUNT(*) AS total,COALESCE(SUM(vector_state='ready'),0) AS ready,COALESCE(SUM(vector_state='pending'),0) AS pending,COALESCE(SUM(vector_state='retry'),0) AS retry,COALESCE(SUM(vector_state='failed'),0) AS failed FROM content_chunks").get()
    return { model: NVIDIA_EMBEDDING_MODEL, dimensions: NVIDIA_EMBEDDING_DIMS, fts5: ftsAvailable, sources, chunks }
  }
  function listSources(limit = 100, offset = 0, scopeId = 'owner') {
    return db.prepare('SELECT path,sha256,source_version,source_type,byte_size,status,content_type,updated_at,indexed_at FROM content_sources WHERE scope_id=? ORDER BY path LIMIT ? OFFSET ?')
      .all(scopeId, safeLimit(limit, 500), Math.max(0, offset))
  }
  function findChunk(chunkId, scopeId = 'owner') {
    return db.prepare('SELECT c.id,c.source_path,c.source_version,c.ordinal,c.content,c.line_start,c.line_end FROM content_chunks c JOIN content_sources s ON s.path=c.source_path WHERE c.id=? AND s.scope_id=?')
      .get(chunkId, scopeId) || null
  }
  function relations(sourcePath, limit = 120, scopeId = 'owner') {
    if (typeof sourcePath !== 'string' || !sourcePath.trim() || sourcePath.length > 320) throw new TypeError('invalid_source_path')
    const normalized = sourcePath.replace(/\.md$/i, '')
    const rows = db.prepare("SELECT l.source_path,l.target_ref,l.link_type FROM content_links l JOIN content_sources s ON s.path=l.source_path WHERE s.scope_id=? AND (l.source_path=? OR l.target_ref=? OR l.target_ref=?) ORDER BY l.source_path LIMIT ?")
      .all(scopeId, sourcePath, sourcePath, normalized, safeLimit(limit, 300))
    return { sourcePath, links: rows.map(x => ({ ...x, direction: x.source_path === sourcePath ? 'outgoing' : 'incoming' })) }
  }
  function recentJobs(limit = 30) {
    return db.prepare('SELECT kind,state,attempts,item_count,error_code,started_at,finished_at FROM memory_jobs ORDER BY id DESC LIMIT ?')
      .all(safeLimit(limit, 100))
  }
  return { db, ftsAvailable, transaction, recordSource, removeMissing, pendingChunks,
    completeEmbeddings, reserveNvidiaRequest, retryEmbeddings, requeueFailedEmbeddings, lexicalSearch, semanticSearch, fuse,
    stats, listSources, findChunk, relations, job, audit, recentJobs, makeId, close: () => db.close() }
}
