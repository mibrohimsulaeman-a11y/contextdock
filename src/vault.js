const enc = new TextEncoder()

export class VaultError extends Error {
  constructor(code, message, status = 400, extra = {}) {
    super(message)
    this.name = 'VaultError'
    this.code = code
    this.status = status
    this.extra = extra
  }
}

export const nowIso = () => new Date().toISOString()
export const b64url = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')

export const ALLOWED_EXTENSIONS = new Set([
  'md', 'markdown', 'canvas', 'txt',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'csv', 'tsv',
  'zip', 'tar', 'gz', 'tgz', '7z', 'rar',
  'png', 'jpg', 'jpeg', 'gif', 'svg', 'webp', 'bmp', 'ico',
  'mp3', 'mp4', 'wav', 'm4a', 'ogg', 'webm', 'mov', 'mkv',
  'json', 'xml', 'yaml', 'yml', 'html', 'css'
])

export const BINARY_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf',
  'zip', 'tar', 'gz', 'tgz', '7z', 'rar',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'ico',
  'mp3', 'mp4', 'wav', 'm4a', 'ogg', 'webm', 'mov', 'mkv'
])

export function getExtension(path) {
  const parts = String(path || '').split('/')
  const file = parts.pop() || ''
  const dot = file.lastIndexOf('.')
  return dot > 0 ? file.slice(dot + 1).toLowerCase() : ''
}

export function isBinaryPath(path) {
  return BINARY_EXTENSIONS.has(getExtension(path))
}

export function base64ToBytes(b64) {
  const clean = String(b64 || '').trim().replace(/^data:[^;]+;base64,/, '')
  const bin = atob(clean)
  const len = bin.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i)
  return bytes
}

export function bytesToBase64(bytes) {
  const CHUNK = 0x8000
  let bin = ''
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK))
  }
  return btoa(bin)
}

export const shaBytes = async bytes => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)))
export const shaText = async text => b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(String(text)))))
export const sha = async value => shaText(value)

export function cleanPath(value) {
  const path = String(value || '').replaceAll('\\', '/').replace(/^\/+/, '').replace(/\/+/g, '/').trim()
  if (!path || path.includes('..') || path.startsWith('.obsidian/') || path === '.obsidian' || path.startsWith('.git/')) {
    throw new VaultError('invalid_path', 'Invalid note or document path')
  }
  const parts = path.split('/')
  for (const part of parts) {
    if (part.startsWith('.')) throw new VaultError('invalid_path', 'Hidden files and folders are not allowed')
  }
  const ext = getExtension(path)
  if (!ext || !ALLOWED_EXTENSIONS.has(ext)) {
    throw new VaultError('unsupported_extension', 'File type not supported in vault')
  }
  if (path.length > 320) throw new VaultError('path_too_long', 'Path exceeds 320 characters')
  return path
}

export function cleanPrefix(value) {
  const prefix = String(value || '').replaceAll('\\', '/').replace(/^\/+/, '').replace(/\/+/g, '/').trim()
  if (!prefix) return ''
  if (prefix.includes('..') || prefix.startsWith('.obsidian/') || prefix === '.obsidian' || prefix.length > 320) throw new VaultError('invalid_prefix', 'Invalid vault path prefix')
  return prefix
}

const limitOf = (value, fallback, max) => Math.max(1, Math.min(max, Number(value) || fallback))
const escapeLike = value => String(value).replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')

export async function vaultStatus(env) {
  const docs = await env.DB.prepare('SELECT COUNT(*) AS note_count, MAX(updated_at) AS last_updated_at FROM documents WHERE deleted_at IS NULL').first()
  const sync = await env.DB.prepare('SELECT COUNT(*) AS sync_client_count, MAX(last_seen) AS last_sync_at FROM sync_clients').first()
  return {
    noteCount: Number(docs?.note_count || 0),
    lastUpdatedAt: docs?.last_updated_at || null,
    syncClientCount: Number(sync?.sync_client_count || 0),
    lastSyncAt: sync?.last_sync_at || null,
  }
}

export async function listDocuments(env, { prefix = '', limit = 200 } = {}) {
  const clean = cleanPrefix(prefix)
  const bounded = limitOf(limit, 200, 500)
  if (!clean) {
    const rows = await env.DB.prepare('SELECT path,sha256,version,updated_at,updated_by FROM documents WHERE deleted_at IS NULL ORDER BY path COLLATE NOCASE LIMIT ?').bind(bounded).all()
    return rows.results || []
  }
  const like = escapeLike(clean) + '%'
  const rows = await env.DB.prepare(`SELECT path,sha256,version,updated_at,updated_by FROM documents WHERE deleted_at IS NULL AND path LIKE ? ESCAPE '\\' ORDER BY path COLLATE NOCASE LIMIT ?`).bind(like, bounded).all()
  return rows.results || []
}

// Resolve local chunk storage before reading or archiving a revision. A
// revision owns its complete content even after current chunks are replaced.
async function storedContent(env, document) {
  const raw = document.content || ''
  const marker = /^__CHUNKED__:(\d+):(\d+)$/.exec(raw)
  if (!marker) return raw
  const rows = (await env.DB.prepare('SELECT chunk_index,data FROM document_chunks WHERE path=? ORDER BY chunk_index').bind(document.path).all()).results || []
  // A small note may literally contain the marker text; its own hash proves
  // that it was not a pointer to missing storage.
  if (!rows.length && await shaText(raw) === document.sha256) return raw
  if (rows.length !== Number(marker[1]) || rows.some((row, index) => row.chunk_index !== index)) {
    throw new VaultError('revision_content_unavailable', 'Stored document chunks are incomplete; the file was not changed', 409)
  }
  const content = rows.map(row => row.data).join('')
  if (content.length !== Number(marker[2])) {
    throw new VaultError('revision_content_unavailable', 'Stored document chunks are incomplete; the file was not changed', 409)
  }
  return content
}

function splitStoredContent(content) {
  const chunks = []
  for (let start = 0; start < content.length;) {
    let end = Math.min(content.length, start + CHUNK_SIZE)
    // Do not send half a Unicode surrogate pair through a SQLite UTF-8 bind.
    if (end < content.length && /[\uD800-\uDBFF]/.test(content[end - 1]) && /[\uDC00-\uDFFF]/.test(content[end])) end--
    chunks.push(content.slice(start, end))
    start = end
  }
  return chunks
}

export async function readDocument(env, path) {
  const clean = cleanPath(path)
  const doc = await env.DB.prepare('SELECT path,content,sha256,version,updated_at,updated_by FROM documents WHERE path=? AND deleted_at IS NULL').bind(clean).first()
  if (!doc) throw new VaultError('not_found', 'File not found', 404)
  doc.content = await storedContent(env, doc)
  const isBin = isBinaryPath(clean)
  doc.encoding = isBin ? 'base64' : 'utf-8'
  doc.size = isBin ? Math.floor((doc.content?.length || 0) * 3 / 4) : enc.encode(doc.content || '').length
  return doc
}

export async function searchDocuments(env, query, { limit = 50 } = {}) {
  const q = String(query || '').trim().slice(0, 120)
  if (!q) return []
  const bounded = limitOf(limit, 50, 100)
  const like = '%' + escapeLike(q) + '%'
  const rows = await env.DB.prepare(`SELECT path,substr(content,1,700) AS snippet,sha256,version,updated_at,updated_by FROM documents WHERE deleted_at IS NULL AND (path LIKE ? ESCAPE '\\' OR (content NOT LIKE '__CHUNKED__:%' AND content LIKE ? ESCAPE '\\')) ORDER BY updated_at DESC LIMIT ?`).bind(like, like, bounded).all()
  return (rows.results || []).map(r => ({
    ...r,
    snippet: isBinaryPath(r.path) ? `[Document attachment: ${r.path}]` : r.snippet
  }))
}

export async function listRevisions(env, path, { limit = 30 } = {}) {
  const clean = cleanPath(path)
  const bounded = limitOf(limit, 30, 100)
  const rows = await env.DB.prepare('SELECT id,path,version,sha256,updated_at,updated_by FROM revisions WHERE path=? ORDER BY version DESC LIMIT ?').bind(clean, bounded).all()
  return rows.results || []
}

const CHUNK_SIZE = 800_000

export async function saveDocument(env, { path, content, encoding, baseVersion, updatedBy }) {
  const clean = cleanPath(path)
  const isBin = isBinaryPath(clean)
  if (encoding !== undefined && !['base64', 'utf-8'].includes(encoding)) {
    throw new VaultError('invalid_encoding', 'Use base64 or utf-8 encoding')
  }
  if (isBin && encoding === 'utf-8') {
    throw new VaultError('invalid_encoding', 'Binary documents require base64 encoding')
  }
  let nextContent = String(content ?? '')
  if ((isBin || encoding === 'base64') && nextContent.startsWith('data:')) {
    nextContent = nextContent.slice(nextContent.indexOf(',') + 1)
  }
  // Persist text in its canonical UTF-8 representation. Transport encoding
  // must not change how a later read interprets the file extension.
  if (!isBin && encoding === 'base64') {
    try { nextContent = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(base64ToBytes(nextContent)) }
    catch { throw new VaultError('invalid_encoding', 'Text documents require valid UTF-8 content') }
  }
  if (nextContent.length > 35_000_000) throw new VaultError('too_large', 'File exceeds 25 MB')
  const base = Number(baseVersion || 0)
  if (!Number.isInteger(base) || base < 0) throw new VaultError('invalid_base_version', 'baseVersion must be a non-negative integer')

  let hash
  if (isBin) {
    try {
      const bytes = base64ToBytes(nextContent)
      hash = await shaBytes(bytes)
    } catch {
      throw new VaultError('invalid_encoding', 'Binary document content must be valid base64')
    }
  } else {
    hash = await shaText(nextContent)
  }

  const current = await env.DB.prepare('SELECT path,content,sha256,version,updated_at,updated_by,deleted_at FROM documents WHERE path=?').bind(clean).first()
  if (current && !current.deleted_at && base !== current.version) {
    throw new VaultError('revision_conflict', 'Note or document changed since it was opened', 409, {
      current: { path: clean, sha256: current.sha256, version: current.version, updated_at: current.updated_at, updated_by: current.updated_by },
    })
  }

  const needsChunking = nextContent.length > 1_400_000
  const chunks = needsChunking ? splitStoredContent(nextContent) : []
  const marker = needsChunking ? `__CHUNKED__:${chunks.length}:${nextContent.length}` : nextContent

  const writeToDisk = env.onDiskWrite ? () => env.onDiskWrite({ action: 'save', path: clean, content: nextContent, isBin, expectedSha256: current && !current.deleted_at ? current.sha256 : null, expectedExists: Boolean(current && !current.deleted_at) }) : undefined
  const chunkStatements = []
  if (needsChunking) {
    chunkStatements.push(env.DB.prepare('DELETE FROM document_chunks WHERE path=?').bind(clean))
    for (const [index, chunk] of chunks.entries()) {
      chunkStatements.push(env.DB.prepare('INSERT INTO document_chunks(path,chunk_index,data) VALUES(?,?,?)').bind(clean, index, chunk))
    }
  } else if (current && current.content?.startsWith('__CHUNKED__:')) {
    chunkStatements.push(env.DB.prepare('DELETE FROM document_chunks WHERE path=?').bind(clean))
  }

  const revContent = current && !current.deleted_at ? await storedContent(env, current) : ''
  const revStatement = (current && !current.deleted_at)
    ? [env.DB.prepare('INSERT INTO revisions(path,version,content,sha256,updated_at,updated_by) VALUES(?,?,?,?,?,?)').bind(clean, current.version, revContent, current.sha256, current.updated_at, current.updated_by)]
    : []

  if (current) {
    const version = current.version + 1
    await env.DB.batch([
      ...chunkStatements,
      ...revStatement,
      env.DB.prepare('UPDATE documents SET content=?,sha256=?,version=?,updated_at=?,updated_by=?,deleted_at=NULL WHERE path=?').bind(marker, hash, version, nowIso(), updatedBy, clean),
      env.DB.prepare("INSERT INTO sync_changes(path,operation,version,sha256) VALUES(?,'upsert',?,?)").bind(clean, version, hash),
    ], writeToDisk)
  } else {
    if (base !== 0) throw new VaultError('revision_conflict', 'File does not exist on server', 409)
    await env.DB.batch([
      ...chunkStatements,
      env.DB.prepare('INSERT INTO documents(path,content,sha256,version,updated_at,updated_by) VALUES(?,?,?,?,?,?)').bind(clean, marker, hash, 1, nowIso(), updatedBy),
      env.DB.prepare("INSERT INTO sync_changes(path,operation,version,sha256) VALUES(?,'upsert',1,?)").bind(clean, hash),
    ], writeToDisk)
  }

  const document = await env.DB.prepare('SELECT path,sha256,version,updated_at,updated_by FROM documents WHERE path=?').bind(clean).first()
  return { document: { ...document, encoding: isBin ? 'base64' : 'utf-8' }, event: { type: 'note.updated', ...document } }
}

export async function deleteDocument(env, { path, baseVersion, updatedBy }) {
  const clean = cleanPath(path)
  const current = await env.DB.prepare('SELECT * FROM documents WHERE path=?').bind(clean).first()
  if (!current || current.deleted_at) return { deleted: false, path: clean, event: null }
  const base = Number(baseVersion || 0)
  if (!Number.isInteger(base) || base !== current.version) throw new VaultError('revision_conflict', 'File changed since it was opened', 409, { current: { version: current.version, sha256: current.sha256 } })
  const ts = nowIso()
  const revContent = await storedContent(env, current)
  await env.DB.batch([
    env.DB.prepare('INSERT INTO revisions(path,version,content,sha256,updated_at,updated_by) VALUES(?,?,?,?,?,?)').bind(clean, current.version, revContent, current.sha256, current.updated_at, current.updated_by),
    env.DB.prepare('UPDATE documents SET version=version+1,deleted_at=?,updated_at=?,updated_by=? WHERE path=?').bind(ts, ts, updatedBy, clean),
    env.DB.prepare('DELETE FROM document_chunks WHERE path=?').bind(clean),
    env.DB.prepare("INSERT INTO sync_changes(path,operation,version,sha256) VALUES(?,'delete',?,?)").bind(clean, current.version + 1, current.sha256),
  ], env.onDiskWrite ? () => env.onDiskWrite({ action: 'delete', path: clean, expectedSha256: current.sha256, expectedExists: true }) : undefined)
  return { deleted: true, path: clean, version: current.version + 1, event: { type: 'note.deleted', path: clean, version: current.version + 1 } }
}

export async function renameDocument(env, { from, to, baseVersion, updatedBy }) {
  const source = cleanPath(from)
  const target = cleanPath(to)
  if (source === target) throw new VaultError('same_path', 'Source and target paths are identical')
  const current = await env.DB.prepare('SELECT * FROM documents WHERE path=? AND deleted_at IS NULL').bind(source).first()
  if (!current) throw new VaultError('not_found', 'File not found', 404)
  if (baseVersion !== undefined && Number(baseVersion) !== current.version) throw new VaultError('revision_conflict', 'File changed since it was opened', 409, { current: { version: current.version, sha256: current.sha256 } })
  // A deleted destination is still retained as a unique document row. Do not
  // let a rename collide with that row or mix two documents' revision histories.
  const exists = await env.DB.prepare('SELECT path FROM documents WHERE path=?').bind(target).first()
  if (exists) throw new VaultError('target_exists', 'Target file path is already reserved', 409)
  const revContent = await storedContent(env, current)
  await env.DB.batch([
    env.DB.prepare('INSERT INTO revisions(path,version,content,sha256,updated_at,updated_by) VALUES(?,?,?,?,?,?)').bind(source, current.version, revContent, current.sha256, current.updated_at, current.updated_by),
    // Move the entire document lineage in the same transaction as its path.
    env.DB.prepare('UPDATE revisions SET path=? WHERE path=?').bind(target, source),
    env.DB.prepare('UPDATE documents SET path=?,version=version+1,updated_at=?,updated_by=? WHERE path=?').bind(target, nowIso(), updatedBy, source),
    env.DB.prepare('UPDATE document_chunks SET path=? WHERE path=?').bind(target, source),
    env.DB.prepare("INSERT INTO sync_changes(path,operation,version,sha256) VALUES(?,'delete',?,?)").bind(source, current.version + 1, current.sha256),
    env.DB.prepare("INSERT INTO sync_changes(path,operation,version,sha256) VALUES(?,'upsert',?,?)").bind(target, current.version + 1, current.sha256),
  ], env.onDiskWrite ? () => env.onDiskWrite({ action: 'rename', from: source, to: target, expectedSha256: current.sha256, expectedExists: true }) : undefined)
  return { path: target, version: current.version + 1, event: { type: 'note.renamed', from: source, to: target } }
}
