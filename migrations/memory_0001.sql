-- Dedicated derived memory database. The original Obsidian vault.sqlite is untouched.
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS memory_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memory_scopes (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  project_id TEXT,
  visibility TEXT NOT NULL CHECK(visibility IN ('private','project','shared')),
  policy_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT OR IGNORE INTO memory_scopes(id,owner_id,visibility) VALUES('owner','local-user','private');
CREATE TABLE IF NOT EXISTS content_sources (
  path TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  source_version INTEGER NOT NULL,
  source_type TEXT NOT NULL,
  scope_id TEXT NOT NULL DEFAULT 'owner' REFERENCES memory_scopes(id),
  byte_size INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL CHECK(status IN ('indexed','metadata_only','error')),
  content_type TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  indexed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_memory_sources_scope ON content_sources(scope_id,status);
CREATE TABLE IF NOT EXISTS content_chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source_path TEXT NOT NULL REFERENCES content_sources(path) ON DELETE CASCADE,
  source_version INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  path TEXT NOT NULL,
  content TEXT NOT NULL,
  content_hash TEXT NOT NULL,
  line_start INTEGER NOT NULL,
  line_end INTEGER NOT NULL,
  vector_state TEXT NOT NULL DEFAULT 'pending' CHECK(vector_state IN ('pending','retry','ready','failed')),
  vector_model TEXT,
  vector_dimensions INTEGER,
  vector_blob BLOB,
  attempts INTEGER NOT NULL DEFAULT 0,
  retry_at TEXT,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(source_path,ordinal)
);
CREATE INDEX IF NOT EXISTS idx_chunks_queue ON content_chunks(vector_state,retry_at,id);
CREATE INDEX IF NOT EXISTS idx_chunks_source ON content_chunks(source_path,ordinal);
CREATE TABLE IF NOT EXISTS content_links (
  source_path TEXT NOT NULL REFERENCES content_sources(path) ON DELETE CASCADE,
  target_ref TEXT NOT NULL,
  link_type TEXT NOT NULL DEFAULT 'wikilink',
  PRIMARY KEY(source_path,target_ref,link_type)
);
CREATE TABLE IF NOT EXISTS memory_subjects (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  canonical_name TEXT NOT NULL,
  aliases_json TEXT NOT NULL DEFAULT '[]',
  scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_subject_identity ON memory_subjects(scope_id,kind,canonical_name);
CREATE TABLE IF NOT EXISTS memory_events (
  id TEXT PRIMARY KEY,
  source_type TEXT NOT NULL,
  source_ref TEXT,
  actor_id TEXT,
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  occurred_at TEXT NOT NULL,
  ingested_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  idempotency_key TEXT NOT NULL UNIQUE,
  scope_id TEXT NOT NULL REFERENCES memory_scopes(id)
);
CREATE INDEX IF NOT EXISTS idx_events_scope_time ON memory_events(scope_id,occurred_at DESC);
CREATE TABLE IF NOT EXISTS memory_facts (
  id TEXT PRIMARY KEY,
  subject_id TEXT NOT NULL REFERENCES memory_subjects(id),
  predicate TEXT NOT NULL,
  value_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('active','superseded','expired','disputed','forgotten')),
  confidence REAL NOT NULL CHECK(confidence BETWEEN 0 AND 1),
  scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
  latest_event_id TEXT REFERENCES memory_events(id),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_facts_subject ON memory_facts(subject_id,predicate,status);
CREATE TABLE IF NOT EXISTS fact_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fact_id TEXT NOT NULL REFERENCES memory_facts(id) ON DELETE CASCADE,
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  recorded_from TEXT NOT NULL,
  recorded_to TEXT,
  event_id TEXT REFERENCES memory_events(id)
);
CREATE INDEX IF NOT EXISTS idx_fact_versions_temporal ON fact_versions(fact_id,valid_from,recorded_from);
CREATE TABLE IF NOT EXISTS fact_evidence (
  fact_id TEXT NOT NULL REFERENCES memory_facts(id) ON DELETE CASCADE,
  source_ref TEXT NOT NULL,
  attribution TEXT NOT NULL,
  quote_hash TEXT NOT NULL,
  PRIMARY KEY(fact_id,source_ref)
);
CREATE TABLE IF NOT EXISTS memory_relations (
  id TEXT PRIMARY KEY,
  from_subject_id TEXT NOT NULL REFERENCES memory_subjects(id),
  relation_type TEXT NOT NULL,
  to_subject_id TEXT NOT NULL REFERENCES memory_subjects(id),
  status TEXT NOT NULL DEFAULT 'active',
  scope_id TEXT NOT NULL REFERENCES memory_scopes(id)
);
CREATE TABLE IF NOT EXISTS memory_candidates (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  predicate TEXT NOT NULL,
  value_json TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  attribution TEXT NOT NULL,
  confidence REAL NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('proposed','committed','rejected')),
  reason TEXT,
  scope_id TEXT NOT NULL REFERENCES memory_scopes(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  resolved_at TEXT
);
CREATE TABLE IF NOT EXISTS memory_jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  item_count INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  started_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_memory_jobs_started ON memory_jobs(started_at DESC);
CREATE TABLE IF NOT EXISTS memory_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor TEXT NOT NULL,
  operation TEXT NOT NULL,
  target_ref TEXT NOT NULL,
  outcome TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
