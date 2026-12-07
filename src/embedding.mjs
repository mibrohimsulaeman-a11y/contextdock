import crypto from 'node:crypto'

export class EmbeddingError extends Error {
  constructor(code, status = 0) { super(code); this.code = code; this.status = status }
}
export function embeddingFingerprint(settings) {
  return crypto.createHash('sha256').update(JSON.stringify([settings.provider, settings.baseUrl, settings.model, settings.dimensions])).digest('hex')
}
export function redactEmbeddingText(input) {
  let text = String(input || '')
  text = text.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED PRIVATE KEY]')
  text = text.replace(/\b(?:nvapi-|sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}\b/g, '[REDACTED TOKEN]')
  text = text.replace(/\bAKIA[0-9A-Z]{16}\b/g, '[REDACTED AWS KEY]')
  text = text.replace(/(\b(?:api[_-]?key|access[_-]?token|client[_-]?secret|token|password|passwd|authorization)\b\s*[:=]\s*["']?)([^\s"'<>;,]{8,})/gi, '$1[REDACTED]')
  text = text.replace(/(\bBearer\s+)[A-Za-z0-9._~+/-]{12,}/gi, '$1[REDACTED]')
  return text
}

export function createEmbedder(settings, { fetchImpl = fetch, timeoutMs = 15000 } = {}) {
  let lastRequest = 0
  let chain = Promise.resolve()
  return async (texts, inputType = 'passage') => {
    if (settings.provider === 'none') throw new EmbeddingError('embedding_disabled')
    if (!Array.isArray(texts) || !texts.length || texts.length > 16 || texts.some(t => typeof t !== 'string' || !t || t.length > 50000)) throw new EmbeddingError('invalid_embedding_batch')
    if (settings.provider !== 'ollama' && !settings.apiKey) throw new EmbeddingError('embedding_key_required')
    const task = async () => {
      const wait = Math.max(0, 1700 - (Date.now() - lastRequest))
      if (wait) await new Promise(resolve => setTimeout(resolve, wait))
      lastRequest = Date.now()
      const input = texts.map(redactEmbeddingText)
      const url = settings.baseUrl.replace(/\/$/, '') + (settings.provider === 'ollama' ? '/api/embed' : '/embeddings')
      const body = settings.provider === 'ollama'
        ? { model: settings.model, input, truncate: false }
        : { model: settings.model, input, dimensions: settings.dimensions, encoding_format: 'float', ...(settings.provider === 'nvidia' ? { input_type: inputType === 'query' ? 'query' : 'passage', truncate: 'NONE' } : {}) }
      let response
      try {
        response = await fetchImpl(url, { method: 'POST', headers: { 'content-type': 'application/json', ...(settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}) }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'error' })
      } catch (error) { throw new EmbeddingError(error.name === 'TimeoutError' ? 'embedding_timeout' : 'embedding_network_error') }
      if (!response.ok) throw new EmbeddingError('embedding_upstream_' + response.status, response.status)
      if (Number(response.headers.get('content-length') || 0) > 32 * 1024 * 1024) throw new EmbeddingError('embedding_response_too_large')
      let result
      const chunks = []; let received = 0
      if (!response.body) throw new EmbeddingError('embedding_empty_response')
      const reader = response.body.getReader()
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        received += value.byteLength
        if (received > 32 * 1024 * 1024) { await reader.cancel(); throw new EmbeddingError('embedding_response_too_large') }
        chunks.push(Buffer.from(value))
      }
      try { result = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new EmbeddingError('embedding_invalid_json') }
      if (settings.provider !== 'ollama' && result.model && result.model !== settings.model) throw new EmbeddingError('embedding_model_mismatch')
      const vectors = settings.provider === 'ollama' ? result.embeddings : result.data?.sort((a, b) => a.index - b.index).map(x => x.embedding)
      if (!Array.isArray(vectors) || vectors.length !== input.length) throw new EmbeddingError('embedding_count_mismatch')
      const normalized = vectors.map(vector => {
        if (!Array.isArray(vector) || vector.length !== settings.dimensions || !vector.every(x => typeof x === 'number' && Number.isFinite(x))) throw new EmbeddingError('embedding_invalid_vector')
        const magnitude = Math.sqrt(vector.reduce((sum, x) => sum + x * x, 0))
        if (!Number.isFinite(magnitude) || !magnitude) throw new EmbeddingError('embedding_invalid_norm')
        return Float32Array.from(vector, x => x / magnitude)
      })
      return { model: settings.model, dimensions: settings.dimensions, vectors: normalized, usage: result.usage || null }
    }
    const result = chain.then(task, task)
    chain = result.catch(() => {})
    return result
  }
}
