CREATE TABLE IF NOT EXISTS document_chunks (
  path TEXT NOT NULL,
  chunk_index INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (path, chunk_index)
);
CREATE INDEX IF NOT EXISTS idx_document_chunks_path ON document_chunks(path);
