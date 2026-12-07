// Compatibility adapter for the extracted memory engine. Credentials are only
// supplied explicitly by ContextDock configuration; no other app is scanned.
import { createEmbedder, redactEmbeddingText, EmbeddingError } from '../embedding.mjs'
export { redactEmbeddingText, EmbeddingError }
export const NVIDIA_EMBEDDING_MODEL = 'nvidia/nemotron-3.5-embed-8b'
export const NVIDIA_EMBEDDING_DIMS = 4096
export function createNvidiaEmbedder({ apiKey = '', keyProvider, fetchImpl, timeoutMs } = {}) {
  return async (texts, inputType = 'passage') => {
    const key = keyProvider ? await keyProvider() : apiKey
    return createEmbedder({ provider: 'nvidia', baseUrl: 'https://integrate.api.nvidia.com/v1', model: NVIDIA_EMBEDDING_MODEL, dimensions: NVIDIA_EMBEDDING_DIMS, apiKey: key || '' }, { fetchImpl, timeoutMs })(texts, inputType)
  }
}
