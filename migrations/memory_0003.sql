CREATE TABLE IF NOT EXISTS memory_relation_evidence (
  relation_id TEXT NOT NULL REFERENCES memory_relations(id) ON DELETE CASCADE,
  source_ref TEXT NOT NULL,
  attribution TEXT NOT NULL,
  source_hash TEXT NOT NULL,
  PRIMARY KEY(relation_id,source_ref)
);
CREATE INDEX IF NOT EXISTS idx_relation_evidence_ref ON memory_relation_evidence(source_ref);
