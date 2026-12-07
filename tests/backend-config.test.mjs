import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { loadConfig, safeSettings, validateEmbedding, validateContextDirectory, validatePublicUrl } from '../src/config.mjs'

function fixture(t) {
  const work = path.resolve('.work'); fs.mkdirSync(work, { recursive: true })
  const root = fs.mkdtempSync(path.join(work, 'config-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  return root
}
test('fresh installations have independent private credentials and no embedding egress', t => {
  const root = fixture(t), a = loadConfig({ dataDir: path.join(root, 'a') }), b = loadConfig({ dataDir: path.join(root, 'b') })
  assert.notEqual(a.token, b.token); assert.notEqual(a.oauthPassword, b.oauthPassword); assert.notEqual(a.instanceId, b.instanceId)
  assert.equal(a.embedding.provider, 'none'); assert.equal(a.contexts.length, 0)
  assert.deepEqual(loadConfig({ dataDir: a.dataDir }), a)
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(a.dataDir, 'config.json')).mode & 0o777, 0o600)
  assert.equal(loadConfig({ dataDir: path.join(root, 'missing'), create: false }), null)
  assert.equal(fs.existsSync(path.join(root, 'missing')), false)
  assert.equal(Object.hasOwn(safeSettings(a).embedding, 'apiKey'), false)
})
test('provider credentials do not follow a different endpoint origin', () => {
  const prior = validateEmbedding({ provider: 'openai', apiKey: 'fixture-secret-value' })
  assert.equal(validateEmbedding({ model: 'new-model' }, prior).apiKey, prior.apiKey)
  assert.equal(validateEmbedding({ baseUrl: 'https://other.example/v1' }, prior).apiKey, '')
  assert.equal(validateEmbedding({ provider: 'nvidia' }, prior).apiKey, '')
  assert.equal(validateEmbedding({ baseUrl: 'https://other.example/v1', apiKey: 'replacement' }, prior).apiKey, 'replacement')
  assert.throws(() => validateEmbedding({ provider: 'openai', baseUrl: 'http://remote.example/v1' }))
  assert.throws(() => validateEmbedding({ provider: 'openai', dimensions: 100000 }))
  assert.equal(validateEmbedding({ provider: 'ollama' }).baseUrl, 'http://127.0.0.1:11434')
})
test('contexts cannot scan the whole home, runtime config, symlinks, or overlapping folders', t => {
  const root = fixture(t), config = loadConfig({ dataDir: path.join(root, 'data') })
  assert.throws(() => validateContextDirectory(config, os.homedir()))
  assert.throws(() => validateContextDirectory(config, config.dataDir))
  const folder = validateContextDirectory(config, path.join(root, 'notes'))
  config.contexts.push({ path: folder })
  assert.throws(() => validateContextDirectory(config, path.join(folder, 'child')))
  if (process.platform !== 'win32') {
    fs.symlinkSync(folder, path.join(root, 'linked'))
    assert.throws(() => validateContextDirectory(config, path.join(root, 'linked')))
  }
  assert.equal(validatePublicUrl('https://sample.ts.net:8443/'), 'https://sample.ts.net:8443')
  for (const url of ['http://public.example', 'https://name:password@example.com', 'https://example.com/mcp']) assert.throws(() => validatePublicUrl(url))
})
