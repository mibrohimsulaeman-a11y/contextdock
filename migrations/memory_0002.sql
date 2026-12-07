CREATE TABLE IF NOT EXISTS memory_checkpoints (
  id TEXT PRIMARY KEY,
  session_ref TEXT NOT NULL,
  project_ref TEXT,
  summary_json TEXT NOT NULL,
  source_ref TEXT NOT NULL,
  summary_hash TEXT NOT NULL,
  scope_id TEXT NOT NULL DEFAULT 'owner' REFERENCES memory_scopes(id),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(session_ref,summary_hash)
);
CREATE INDEX IF NOT EXISTS idx_memory_checkpoints_session ON memory_checkpoints(scope_id,session_ref,created_at DESC);
