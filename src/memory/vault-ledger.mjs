import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'

// Portable, source-attributed owner memory state. Embeddings, caches and scan
// cursors intentionally stay in SQLite; this file lives in the Obsidian Vault.
export const VAULT_LEDGER_PATH = 'Agent Memory/Memory Engine/structured-ledger.json'
export const LEDGER_TABLES = Object.freeze([
  'memory_scopes', 'memory_subjects', 'memory_events', 'memory_facts',
  'fact_versions', 'fact_evidence', 'memory_relations',
  'memory_relation_evidence', 'memory_candidates', 'memory_checkpoints',
])
const FORMAT = 'obsidian-kubantu-memory-ledger'
const VERSION = 1
const MAX_LEDGER_BYTES = 24 * 1024 * 1024
const sha256 = text => crypto.createHash('sha256').update(text).digest('hex')

function checkVaultPath(vaultDir, create = false) {
  const root = fs.realpathSync(vaultDir)
  const parent = path.join(root, 'Agent Memory', 'Memory Engine')
  if (create) fs.mkdirSync(parent, { recursive: true, mode: 0o700 })
  const resolved = fs.realpathSync(parent)
  if (!resolved.startsWith(root + path.sep)) throw new Error('ledger_path_outside_vault')
  const file = path.join(resolved, 'structured-ledger.json')
  if (fs.existsSync(file) && !fs.lstatSync(file).isFile()) throw new Error('invalid_ledger_file')
  if (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink()) throw new Error('symlinked_ledger')
  return { file, parent: resolved }
}

function verifyDocument(document) {
  if (!document || document.format !== FORMAT || document.version !== VERSION
    || !document.data || typeof document.checksum !== 'string') {
    throw new Error('invalid_vault_ledger_format')
  }
  const tables = document.data.tables
  if (!tables || Object.keys(tables).length !== LEDGER_TABLES.length
    || LEDGER_TABLES.some(table => !Array.isArray(tables[table]))) {
    throw new Error('invalid_vault_ledger_tables')
  }
  if (sha256(JSON.stringify(document.data)) !== document.checksum) {
    throw new Error('vault_ledger_checksum_mismatch')
  }
  return document
}

export function readVaultLedger(vaultDir) {
  const { file } = checkVaultPath(vaultDir)
  if (fs.statSync(file).size > MAX_LEDGER_BYTES) throw new Error('vault_ledger_too_large')
  return verifyDocument(JSON.parse(fs.readFileSync(file, 'utf8')))
}

export function createVaultLedger({ store, vaultDir }) {
  if (!store?.db || !store.transaction || !vaultDir) throw new TypeError('vault_ledger_dependencies_missing')
  const db = store.db
  function exportSnapshot() {
    // A write transaction serializes exporters across the server and worker,
    // so an old snapshot cannot overwrite a newer committed state.
    return store.transaction(() => {
      const tables = {}
      for (const table of LEDGER_TABLES) tables[table] = db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').all()
      const data = { tables }
      const checksum = sha256(JSON.stringify(data))
      const { file, parent } = checkVaultPath(vaultDir, true)
      if (fs.existsSync(file)) {
        const existing = readVaultLedger(vaultDir)
        const durableCount = ['memory_events', 'memory_facts', 'memory_candidates', 'memory_checkpoints', 'memory_relations']
          .reduce((n, table) => n + existing.data.tables[table].length, 0)
        const localCount = ['memory_events', 'memory_facts', 'memory_candidates', 'memory_checkpoints', 'memory_relations']
          .reduce((n, table) => n + tables[table].length, 0)
        // A newly recreated empty derived DB must never erase the last intact
        // Vault ledger. The start-up recovery path restores it first.
        if (durableCount > 0 && localCount === 0) throw new Error('vault_ledger_restore_required')
        if (existing.checksum === checksum) return { changed: false, checksum, path: VAULT_LEDGER_PATH }
      }
      const encoded = JSON.stringify({ format: FORMAT, version: VERSION, checksum, data }, null, 2) + '\n'
      if (Buffer.byteLength(encoded) > MAX_LEDGER_BYTES) throw new Error('vault_ledger_too_large')
      const temp = path.join(parent, '.structured-ledger-' + process.pid + '-' + crypto.randomUUID() + '.tmp')
      let fd
      try {
        fd = fs.openSync(temp, 'wx', 0o600)
        fs.writeFileSync(fd, encoded)
        fs.fsyncSync(fd)
        fs.closeSync(fd)
        fd = null
        fs.renameSync(temp, file)
        // Windows cannot fsync directory handles; the file itself is flushed
        // above before the atomic rename on every platform.
        if (process.platform !== 'win32') {
          const dirFd = fs.openSync(parent, 'r')
          try { fs.fsyncSync(dirFd) } finally { fs.closeSync(dirFd) }
        }
      } finally {
        if (fd !== null && fd !== undefined) fs.closeSync(fd)
        if (fs.existsSync(temp)) fs.unlinkSync(temp)
      }
      return { changed: true, checksum, path: VAULT_LEDGER_PATH,
        facts: tables.memory_facts.length, checkpoints: tables.memory_checkpoints.length }
    })
  }
  return { exportSnapshot }
}


// Called only when the derived memory.sqlite did not exist before startup.
// The Vault remains the authority for structured facts/checkpoints, so rebuild
// that portion before any server or worker attempts a new snapshot.
export function recoverVaultLedgerForNewDatabase({ store, vaultDir, freshlyCreated }) {
  if (!freshlyCreated) return { restored: false, reason: 'existing_database' }
  const source = path.join(vaultDir, VAULT_LEDGER_PATH)
  if (!fs.existsSync(source)) return { restored: false, reason: 'no_vault_ledger' }
  return restoreVaultLedger({ store, vaultDir })
}

// Restore only into an empty, newly initialized derived DB. Never overwrite
// live indexes, and validate checksums before executing any inserts.
export function restoreVaultLedger({ store, vaultDir, dryRun = false }) {
  if (!dryRun && (!store?.db || !store.transaction)) throw new TypeError('vault_ledger_store_missing')
  const snapshot = readVaultLedger(vaultDir)
  const tables = snapshot.data.tables
  const counts = Object.fromEntries(LEDGER_TABLES.map(name => [name, tables[name].length]))
  if (dryRun) return { verified: true, restored: false, checksum: snapshot.checksum, counts }
  const db = store.db
  store.transaction(() => {
    for (const table of LEDGER_TABLES.filter(name => name !== 'memory_scopes')) {
      if (db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n !== 0) {
        throw new Error('restore_target_not_empty')
      }
    }
    const existingScopes = db.prepare('SELECT id FROM memory_scopes').all()
    if (existingScopes.some(row => row.id !== 'owner')) throw new Error('restore_target_not_empty')
    for (const table of LEDGER_TABLES) {
      const allowed = new Set(db.prepare('PRAGMA table_info(' + table + ')').all().map(c => c.name))
      for (const row of tables[table]) {
        const columns = Object.keys(row)
        if (!columns.length || columns.some(name => !allowed.has(name))) throw new Error('invalid_ledger_columns')
        if (columns.some(name => {
          const value = row[name]
          return value !== null && typeof value !== 'string' && typeof value !== 'number'
        })) throw new Error('invalid_ledger_value')
        const sql = 'INSERT INTO ' + table + ' (' + columns.join(',') + ') VALUES (' + columns.map(() => '?').join(',') + ')' +
          (table === 'memory_scopes' ? ' ON CONFLICT(id) DO UPDATE SET ' + columns.filter(c => c !== 'id').map(c => c + '=excluded.' + c).join(',') : '')
        db.prepare(sql).run(...columns.map(name => row[name]))
      }
    }
  })
  return { verified: true, restored: true, checksum: snapshot.checksum, counts }
}
