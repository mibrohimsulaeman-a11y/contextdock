import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { loadConfig } from '../src/config.mjs'
import { createContext, createRuntime, callLocalTool } from '../src/runtime.mjs'

function fixture() {
  const work = path.resolve('.work'); fs.mkdirSync(work, { recursive: true })
  const directory = fs.mkdtempSync(path.join(work, 'memory-provider-'))
  const config = loadConfig({ dataDir: directory })
  const context = createContext(config, { name: 'DemoProject' })
  return { directory, config, context }
}
const oauth = { verify: () => false }
test('reviewed memory, aliases, graph, checkpoints and captured notes retain provenance', async () => {
  const f = fixture()
  fs.writeFileSync(path.join(f.context.path, 'Project.md'), '# DemoProject\nBananas are the fixture topic. [[Support]]\nOwner decision: use plain language.\n')
  fs.writeFileSync(path.join(f.context.path, 'Support.md'), '# Support\nDemoProject reference material.\n')
  const runtime = createRuntime(f.config, f.context, oauth)
  const call = async (name, args = {}) => { const result = await callLocalTool(runtime, name, args); assert.equal(result.ok, true, name + ': ' + JSON.stringify(result)); return result }
  try {
    const search = (await call('knowledge_search', { query: 'Bananas', semantic: false })).search
    assert.ok(search.results.length)
    const first = search.results[0]
    const chunk = (await call('knowledge_fetch', { chunkId: first.chunkId })).chunk
    assert.match(chunk.content, /Bananas/); assert.equal(chunk.source_version, 1)
    assert.ok((await call('context_sources', {})).sources.some(x => x.path === 'Project.md'))
    const proposal = (await call('memory_propose', { subject: 'DemoProject', predicate: 'writing_style', value: 'plain language', sourceRef: 'Project.md#L3', attribution: 'user_explicit' })).proposal
    assert.equal((await call('memory_recall', { query: 'DemoProject' })).facts.length, 0)
    assert.ok((await call('memory_review_inbox', {})).candidates.some(x => x.id === proposal.candidateId))
    const accepted = (await call('memory_commit', { candidateId: proposal.candidateId })).result
    assert.equal((await call('memory_recall', { query: 'DemoProject' })).facts[0].value, 'plain language')
    const explained = (await call('memory_explain', { factId: accepted.factId })).fact
    assert.ok(explained.evidence?.some(x => x.source_ref === 'Project.md#L3'))
    await call('memory_subject_alias', { canonicalName: 'DemoProject', alias: 'Demo', kind: 'concept', sourceRef: 'Project.md#L1' })
    assert.equal((await call('memory_bootstrap', { message: 'Continue Demo', projectRef: 'DemoProject', semantic: false })).bootstrap.projectRef, 'DemoProject')
    const hydrated = (await call('memory_context', { projectRef: 'DemoProject', semantic: false })).context
    assert.ok(hydrated.facts.some(x => x.factId === accepted.factId))
    const relation = (await call('memory_link', { from: 'DemoProject', fromKind: 'concept', to: 'Support', toKind: 'concept', relationType: 'uses', sourceRef: 'Project.md#L2' })).relation
    assert.ok((await call('memory_graph', {})).relations.some(x => x.id === relation.relationId))
    assert.ok((await call('knowledge_graph', {})).graph.edges.some(x => x.to === 'Support.md'))
    assert.ok((await call('knowledge_relations', { path: 'Project.md' })).links.length)
    await call('memory_unlink', { relationId: relation.relationId, confirmRelationId: relation.relationId })
    await call('memory_checkpoint', { sessionRef: 'fixture-session', projectRef: 'DemoProject', summary: 'Reviewed the fixture context.', sourceRef: 'fixture:checkpoint:1' })
    assert.equal((await call('memory_checkpoints', { sessionRef: 'fixture-session' })).checkpoints[0].summary, 'Reviewed the fixture context.')
    assert.equal((await call('memory_bootstrap', { message: 'Continue DemoProject', semantic: false })).bootstrap.projectRef, 'DemoProject')
    const capture = { client: 'fixture', sessionRef: 'capture', messages: [{ id: 'fixture:message:1', role: 'user', text: 'A fixture capture.' }] }
    await call('agent_capture', capture)
    assert.equal((await call('agent_capture', capture)).document.deduplicated, true)
    await call('memory_observe', { client: 'fixture', sessionRef: 'observe', actorRole: 'assistant', message: 'An assistant fixture observation.', sourceRef: 'fixture:observe:1', projectRef: 'DemoProject', autoCommit: false })
    const correction = (await call('memory_correct', { factId: accepted.factId, value: 'clear Indonesian', sourceRef: 'Project.md#L3' })).correction
    const corrected = (await call('memory_commit', { candidateId: correction.proposal.candidateId })).result
    assert.equal((await call('memory_recall', { query: 'DemoProject' })).facts[0].value, 'clear Indonesian')
    await call('memory_forget', { factId: corrected.factId, confirmFactId: corrected.factId })
    assert.equal((await call('memory_recall', { query: 'DemoProject' })).facts.length, 0)
    const rejected = (await call('memory_propose', { subject: 'DemoProject', predicate: 'fixture', value: 'reject me', sourceRef: 'Project.md#L1' })).proposal
    await call('memory_reject', { candidateId: rejected.candidateId })
    assert.ok(!(await call('memory_review_inbox', {})).candidates.some(x => x.id === rejected.candidateId))
    assert.ok((await call('memory_timeline', {})).events.length)
  } finally { await runtime.close(); fs.rmSync(f.directory, { recursive: true, force: true }) }
})

test('local embedding adapter stores dimensions and invalidates vectors when model changes', async () => {
  const f = fixture()
  let dimensions = 3, calls = 0
  const mock = http.createServer(async (req, res) => {
    let body = ''; for await (const chunk of req) body += chunk
    const data = JSON.parse(body); calls++
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ embeddings: data.input.map(() => Array.from({ length: dimensions }, (_, i) => i === 0 ? 1 : 0)) }))
  })
  await new Promise(resolve => mock.listen(0, '127.0.0.1', resolve))
  f.config.embedding = { provider: 'ollama', baseUrl: `http://127.0.0.1:${mock.address().port}`, model: 'fixture-model-3', dimensions: 3, apiKey: '' }
  fs.writeFileSync(path.join(f.context.path, 'Project.md'), '# DemoProject\nFixture semantic content.')
  let runtime
  const ready = async () => {
    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      if (runtime.store.stats().chunks.ready > 0) return
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    throw new Error('mock_embedding_timeout')
  }
  try {
    runtime = createRuntime(f.config, f.context, oauth)
    await ready()
    assert.ok(calls > 0)
    let row = runtime.store.db.prepare('SELECT vector_model,vector_dimensions,length(vector_blob) AS bytes FROM content_chunks WHERE vector_state=\'ready\'').get()
    assert.equal(row.vector_model, 'fixture-model-3'); assert.equal(row.vector_dimensions, 3); assert.equal(row.bytes, 12)
    await runtime.close(); runtime = null
    dimensions = 4; f.config.embedding.model = 'fixture-model-4'; f.config.embedding.dimensions = 4
    runtime = createRuntime(f.config, f.context, oauth)
    assert.equal(runtime.store.stats().chunks.ready, 0)
    await ready()
    row = runtime.store.db.prepare('SELECT vector_model,vector_dimensions,length(vector_blob) AS bytes FROM content_chunks WHERE vector_state=\'ready\'').get()
    assert.equal(row.vector_model, 'fixture-model-4'); assert.equal(row.vector_dimensions, 4); assert.equal(row.bytes, 16)
    const second = createContext(f.config, { name: 'Separate context' })
    const empty = createRuntime({ ...f.config, embedding: { provider: 'none', model: '', dimensions: 0, apiKey: '', baseUrl: '' } }, second, oauth)
    try { assert.equal(empty.store.stats().chunks.total, 0) } finally { await empty.close() }
  } finally {
    if (runtime) await runtime.close()
    await new Promise(resolve => { mock.close(resolve); mock.closeAllConnections() })
    fs.rmSync(f.directory, { recursive: true, force: true })
  }
})
