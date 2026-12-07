import test from 'node:test'
import assert from 'node:assert/strict'
import { createEmbedder, embeddingFingerprint, redactEmbeddingText } from '../src/embedding.mjs'

const settings = { provider: 'openai', baseUrl: 'https://provider.example/v1', model: 'fixture-model', dimensions: 3, apiKey: 'fixture-key' }
test('embeddings send chosen dimensions, redact known tokens, and normalize vectors', async () => {
  let body
  const embed = createEmbedder(settings, { fetchImpl: async (url, request) => {
    assert.equal(url, 'https://provider.example/v1/embeddings'); assert.equal(request.redirect, 'error')
    body = JSON.parse(request.body)
    return Response.json({ model: 'fixture-model', data: [{ index: 0, embedding: [3, 4, 0] }] })
  } })
  const result = await embed(['api_key=sk-abcdefghijklmnopqrstuvwxyz'])
  assert.equal(body.dimensions, 3); assert.match(body.input[0], /REDACTED/)
  assert.ok(Math.abs(result.vectors[0][0] - 0.6) < 0.00001)
  assert.ok(Math.abs(result.vectors[0][1] - 0.8) < 0.00001)
})
test('disabled embedding performs no network request; corrupt output never becomes a vector', async () => {
  let called = false
  await assert.rejects(createEmbedder({ provider: 'none' }, { fetchImpl: async () => { called = true } })(['text']), /embedding_disabled/)
  assert.equal(called, false)
  for (const payload of [
    { model: 'wrong-model', data: [{ index: 0, embedding: [1, 0, 0] }] },
    { model: 'fixture-model', data: [{ index: 0, embedding: [1, 0] }] },
    { model: 'fixture-model', data: [{ index: 0, embedding: [1e308, 1e308, 1e308] }] },
    { model: 'fixture-model', data: [{ index: 0, embedding: [0, 0, 0] }] },
  ]) await assert.rejects(createEmbedder(settings, { fetchImpl: async () => Response.json(payload) })(['text']))
  assert.notEqual(embeddingFingerprint(settings), embeddingFingerprint({ ...settings, model: 'another' }))
  assert.notEqual(embeddingFingerprint(settings), embeddingFingerprint({ ...settings, dimensions: 4 }))
  assert.equal(embeddingFingerprint(settings), embeddingFingerprint({ ...settings, apiKey: 'rotated' }))
  assert.doesNotMatch(redactEmbeddingText('Bearer abcdefghijklmnopqrstuvwxyz012345'), /abcdefghijklmnopqrstuvwxyz/)
})

test('credential redaction retains inherited private-key, AWS and chat token protection', () => {
  const key = '-----BEGIN PRIVATE KEY-----\nfixture-not-a-real-key\n-----END PRIVATE KEY-----'
  assert.doesNotMatch(redactEmbeddingText(key), /fixture-not-a-real-key/)
  const aws = 'AKIA' + 'A'.repeat(16)
  const slack = 'xoxb-' + 'a'.repeat(20)
  assert.equal(redactEmbeddingText(aws).includes(aws), false)
  assert.equal(redactEmbeddingText(slack).includes(slack), false)
})
