// Shared, durable provider/worker telemetry for the main MCP process.
// Worker and web service run independently, so in-memory lastError is not
// sufficient to explain a retry queue.
export function embeddingTelemetry(store) {
  if (!store?.db) throw new TypeError('memory_telemetry_store_missing')
  const db = store.db
  const latest = db.prepare(
    "SELECT state,error_code,started_at,item_count FROM memory_jobs WHERE kind='embed_batch' ORDER BY id DESC LIMIT 1"
  ).get()
  const failed = db.prepare(
    "SELECT error_code,started_at FROM memory_jobs WHERE kind='embed_batch' AND state='failed' ORDER BY id DESC LIMIT 1"
  ).get()
  const hour = db.prepare(
    "SELECT COALESCE(SUM(CASE WHEN state='ok' THEN item_count ELSE 0 END),0) AS embedded, " +
    "COALESCE(SUM(CASE WHEN state='failed' THEN 1 ELSE 0 END),0) AS failedBatches, " +
    "COUNT(*) AS finishedBatches FROM memory_jobs " +
    "WHERE kind='embed_batch' AND started_at >= datetime('now','-1 hour')"
  ).get()
  const minute = db.prepare(
    "SELECT COUNT(*) AS requests FROM memory_jobs WHERE kind='nvidia_http_request' " +
    "AND started_at >= datetime('now','-60 seconds')"
  ).get()
  return {
    lastBatch: latest ? { state: latest.state, at: latest.started_at, chunks: latest.item_count } : null,
    lastProviderFailure: failed ? { code: failed.error_code, at: failed.started_at } : null,
    lastHour: { embedded: hour.embedded, failedBatches: hour.failedBatches, finishedBatches: hour.finishedBatches },
    nvidiaRequestsLastMinute: minute.requests,
  }
}
