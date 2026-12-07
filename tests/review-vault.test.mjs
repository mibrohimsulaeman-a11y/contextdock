import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createD1 } from '../src/runtime.mjs'
import { saveDocument, deleteDocument, renameDocument, readDocument, shaText, shaBytes } from '../src/vault.js'

const projectRoot = path.resolve(import.meta.dirname, '..')
const workRoot = path.join(projectRoot, '.work')

async function fixture() {
  fs.mkdirSync(workRoot, { recursive: true })
  const directory = fs.mkdtempSync(path.join(workRoot, 'review-vault-'))
  const db = new DatabaseSync(':memory:')
  for (const file of ['0001_init.sql', '0002_document_chunks.sql', '0003_sync_changes.sql']) {
    db.exec(fs.readFileSync(path.join(projectRoot, 'migrations', file), 'utf8'))
  }
  const content = 'Original fixture content.\n'
  fs.writeFileSync(path.join(directory, 'note.md'), content)
  db.prepare('INSERT INTO documents(path,content,sha256,version,updated_at,updated_by) VALUES(?,?,?,?,?,?)')
    .run('note.md', content, await shaText(content), 1, '2026-01-01T00:00:00.000Z', 'fixture')
  return {
    db, directory, env: { DB: createD1(db) },
    close() { db.close(); fs.rmSync(directory, { recursive: true, force: true }) },
  }
}

for (const operation of ['save', 'delete', 'rename']) {
  test(`vault ${operation}: disk failure preserves file, document version, revisions and sync log`, async () => {
    const f = await fixture()
    try {
      const before = f.db.prepare('SELECT * FROM documents ORDER BY path').all()
      const bytes = fs.readFileSync(path.join(f.directory, 'note.md'))
      let diskCalls = 0
      f.env.onDiskWrite = change => {
        assert.equal(change.action, operation)
        assert.equal(change.expectedExists, true)
        assert.equal(change.expectedSha256, before[0].sha256)
        diskCalls++
        throw new Error('fixture_disk_write_failed')
      }
      const action = operation === 'save'
        ? () => saveDocument(f.env, { path: 'note.md', content: 'New content', baseVersion: 1, updatedBy: 'fixture' })
        : operation === 'delete'
          ? () => deleteDocument(f.env, { path: 'note.md', baseVersion: 1, updatedBy: 'fixture' })
          : () => renameDocument(f.env, { from: 'note.md', to: 'renamed.md', baseVersion: 1, updatedBy: 'fixture' })
      await assert.rejects(action, /fixture_disk_write_failed/)
      assert.equal(diskCalls, 1)
      assert.deepEqual(f.db.prepare('SELECT * FROM documents ORDER BY path').all(), before)
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM revisions').get().n, 0)
      assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sync_changes').get().n, 0)
      assert.deepEqual(fs.readFileSync(path.join(f.directory, 'note.md')), bytes)
      assert.equal(fs.existsSync(path.join(f.directory, 'renamed.md')), false)
    } finally { f.close() }
  })
}

test('vault create: disk failure leaves no phantom document', async () => {
  const f = await fixture()
  try {
    f.env.onDiskWrite = () => { throw new Error('fixture_disk_write_failed') }
    await assert.rejects(() => saveDocument(f.env, { path: 'new.md', content: 'New content', baseVersion: 0, updatedBy: 'fixture' }), /fixture_disk_write_failed/)
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM documents').get().n, 1)
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM sync_changes').get().n, 0)
    assert.equal(fs.existsSync(path.join(f.directory, 'new.md')), false)
  } finally { f.close() }
})

test('base64 text upload reads as UTF-8 and retains its byte hash', async () => {
  const f = await fixture()
  try {
    const content = '\uFEFF# Catatan\nHalo, dunia. مرحبا 🌿\n'
    let diskChange
    f.env.onDiskWrite = change => { diskChange = change; return { rollback() {}, finalize() {} } }
    await saveDocument(f.env, { path: 'uploaded.md', content: Buffer.from(content).toString('base64'), encoding: 'base64', baseVersion: 0, updatedBy: 'fixture' })
    const document = await readDocument(f.env, 'uploaded.md')
    assert.equal(document.content, content)
    assert.equal(document.encoding, 'utf-8')
    assert.equal(document.sha256, await shaText(content))
    assert.equal(diskChange.content, content)
    assert.equal(diskChange.isBin, false)
    assert.equal(diskChange.expectedExists, false)
    assert.equal(diskChange.expectedSha256, null)
  } finally { f.close() }
})

test('invalid UTF-8 text transport rejects before any database or disk mutation', async () => {
  const f = await fixture()
  try {
    let called = false
    f.env.onDiskWrite = () => { called = true }
    await assert.rejects(() => saveDocument(f.env, { path: 'invalid.md', content: Buffer.from([0xff, 0xfe, 0xff]).toString('base64'), encoding: 'base64', baseVersion: 0, updatedBy: 'fixture' }), error => error.code === 'invalid_encoding')
    assert.equal(called, false)
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM documents').get().n, 1)
  } finally { f.close() }
})

test('binary transport preserves original bytes and base64 read encoding', async () => {
  const f = await fixture()
  try {
    const bytes = Buffer.from([0, 255, 7, 128, 3])
    let diskChange
    f.env.onDiskWrite = change => { diskChange = change; return { rollback() {}, finalize() {} } }
    await saveDocument(f.env, { path: 'attachment.pdf', content: bytes.toString('base64'), encoding: 'base64', baseVersion: 0, updatedBy: 'fixture' })
    const document = await readDocument(f.env, 'attachment.pdf')
    assert.equal(document.encoding, 'base64')
    assert.deepEqual(Buffer.from(document.content, 'base64'), bytes)
    assert.equal(document.sha256, await shaBytes(bytes))
    assert.equal(diskChange.isBin, true)
  } finally { f.close() }
})

for (const binary of [false, true]) {
  test(`large ${binary ? 'binary' : 'Unicode text'} revisions retain complete content after update, deletion and rename`, async () => {
    // The emoji spans the old chunk boundary. Binary transport exceeds the
    // chunk threshold while staying within the product's attachment cap.
    const content = binary ? Buffer.alloc(1_100_000, 173).toString('base64') : 'a'.repeat(799_999) + '🌿' + 'b'.repeat(700_001)
    const encoding = binary ? 'base64' : 'utf-8'
    const contentHash = await shaText(content)
    for (const operation of ['save', 'delete', 'rename']) {
      const f = await fixture()
      try {
        const name = binary ? 'large.pdf' : 'large.md'
        const target = binary ? 'renamed.pdf' : 'renamed.md'
        await saveDocument(f.env, { path: name, content, encoding, baseVersion: 0, updatedBy: 'fixture' })
        assert.ok(f.db.prepare('SELECT COUNT(*) AS n FROM document_chunks WHERE path=?').get(name).n > 1)
        assert.equal(await shaText((await readDocument(f.env, name)).content), contentHash)
        if (operation === 'save') await saveDocument(f.env, { path: name, content: binary ? Buffer.from('replacement').toString('base64') : 'replacement', encoding, baseVersion: 1, updatedBy: 'fixture' })
        if (operation === 'delete') await deleteDocument(f.env, { path: name, baseVersion: 1, updatedBy: 'fixture' })
        if (operation === 'rename') await renameDocument(f.env, { from: name, to: target, baseVersion: 1, updatedBy: 'fixture' })
        const revision = f.db.prepare('SELECT content,sha256 FROM revisions WHERE path=? AND version=1').get(operation === 'rename' ? target : name)
        assert.equal(revision.content.length, content.length)
        assert.equal(await shaText(revision.content), contentHash)
        assert.equal(revision.sha256, binary ? await shaBytes(Buffer.from(content, 'base64')) : await shaText(content))
        if (operation !== 'rename') assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM document_chunks WHERE path=?').get(name).n, 0)
        else assert.equal(await shaText((await readDocument(f.env, target)).content), contentHash)
      } finally { f.close() }
    }
  })
}

test('incomplete current chunks block mutation instead of recording an incomplete revision', async () => {
  const f = await fixture()
  try {
    await saveDocument(f.env, { path: 'large.md', content: 'a'.repeat(1_500_000), baseVersion: 0, updatedBy: 'fixture' })
    f.db.prepare('DELETE FROM document_chunks WHERE path=? AND chunk_index=0').run('large.md')
    let called = false
    f.env.onDiskWrite = () => { called = true }
    await assert.rejects(() => deleteDocument(f.env, { path: 'large.md', baseVersion: 1, updatedBy: 'fixture' }), error => error.code === 'revision_content_unavailable')
    assert.equal(called, false)
    assert.equal(f.db.prepare('SELECT version FROM documents WHERE path=?').get('large.md').version, 1)
    assert.equal(f.db.prepare('SELECT COUNT(*) AS n FROM revisions WHERE path=?').get('large.md').n, 0)
  } finally { f.close() }
})

test('a literal storage marker remains ordinary note content', async () => {
  const f = await fixture()
  try {
    const content = '__CHUNKED__:2:1500000'
    await saveDocument(f.env, { path: 'literal.md', content, baseVersion: 0, updatedBy: 'fixture' })
    assert.equal((await readDocument(f.env, 'literal.md')).content, content)
    await deleteDocument(f.env, { path: 'literal.md', baseVersion: 1, updatedBy: 'fixture' })
    assert.equal(f.db.prepare('SELECT content FROM revisions WHERE path=?').get('literal.md').content, content)
  } finally { f.close() }
})
