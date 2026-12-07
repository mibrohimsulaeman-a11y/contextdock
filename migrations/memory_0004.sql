-- Derived idempotency ledger for review-only extraction from canonical Vault decisions.
CREATE TABLE IF NOT EXISTS memory_consolidation_scans (
  source_path TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  source_version INTEGER NOT NULL,
  decision_hash TEXT,
  status TEXT NOT NULL CHECK(status IN ('proposed','skipped','error')),
  candidate_id TEXT,
  reason TEXT,
  processed_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_consolidation_processed ON memory_consolidation_scans(processed_at DESC);
