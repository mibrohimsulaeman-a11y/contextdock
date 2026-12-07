import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { loadConfig } from '../src/config.mjs'
import { createContext, createRuntime, callLocalTool } from '../src/runtime.mjs'

test('an existing folder over 64 MiB imports while every attachment stays within its limit', async () => {
  const work = path.resolve('.work'); fs.mkdirSync(work, { recursive: true })
  const directory = fs.mkdtempSync(path.join(work, 'large-context-'))
  const config = loadConfig({ dataDir: path.join(directory, 'data') })
  const folder = path.join(directory, 'notes'); fs.mkdirSync(folder)
  const attachment = Buffer.alloc(13 * 1024 * 1024, 97)
  for (let i = 0; i < 5; i++) fs.writeFileSync(path.join(folder, `attachment-${i}.zip`), attachment)
  let runtime
  try {
    const context = createContext(config, { name: 'Existing attachments', path: folder })
    runtime = createRuntime(config, context, { verify: () => false })
    assert.equal(runtime.summary().documents, 5)
    assert.equal(runtime.store.stats().sources.total, 5)
    assert.equal(runtime.store.stats().sources.metadata_only, 5)
    const repeat = await runtime.reindex()
    assert.equal(repeat.documents, 5); assert.equal(repeat.changes, 0)
  } finally {
    if (runtime) await runtime.close()
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

test('external file edits and deletions preserve full chunked revisions', async () => {
  const work = path.resolve('.work'); fs.mkdirSync(work, { recursive: true })
  const directory = fs.mkdtempSync(path.join(work, 'external-history-'))
  const config = loadConfig({ dataDir: directory })
  const context = createContext(config, { name: 'External edits' })
  const runtime = createRuntime(config, context, { verify: () => false })
  const content = 'a'.repeat(799_999) + '🌿' + 'b'.repeat(700_001)
  try {
    const first = await callLocalTool(runtime, 'vault_write', { path: 'large.md', content, baseVersion: 0 })
    assert.equal(first.ok, true)
    fs.writeFileSync(path.join(context.path, 'large.md'), 'Externally edited')
    await runtime.reindex()
    assert.equal(runtime.db.prepare('SELECT content FROM revisions WHERE path=? AND version=1').get('large.md').content, content)
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM document_chunks WHERE path=?').get('large.md').n, 0)
    const second = await callLocalTool(runtime, 'vault_write', { path: 'large.md', content, baseVersion: 2 })
    assert.equal(second.ok, true)
    fs.unlinkSync(path.join(context.path, 'large.md'))
    await runtime.reindex()
    assert.equal(runtime.db.prepare('SELECT content FROM revisions WHERE path=? AND version=3').get('large.md').content, content)
    assert.equal(runtime.db.prepare('SELECT COUNT(*) AS n FROM document_chunks WHERE path=?').get('large.md').n, 0)
    assert.equal(runtime.summary().documents, 0)
    fs.writeFileSync(path.join(context.path, 'large.md'), content)
    await runtime.reindex()
    assert.equal(runtime.summary().documents, 1)
    assert.equal(runtime.db.prepare('SELECT content FROM documents WHERE path=?').get('large.md').content, content)
  } finally { await runtime.close(); fs.rmSync(directory, { recursive: true, force: true }) }
})
