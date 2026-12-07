import { createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import * as z from 'zod/v4'
import {
  VaultError,
  cleanPath,
  deleteDocument,
  listDocuments,
  listRevisions,
  readDocument,
  renameDocument,
  saveDocument,
  searchDocuments,
  vaultStatus,
} from './vault.js'
import { verifyMcpAuth } from './oauth.js'
import { captureAgentMessages } from './memory/capture.js'

export const MCP_TOOL_NAMES = [
  'vault_status',
  'vault_list',
  'vault_search',
  'vault_read',
  'vault_history',
  'vault_write',
  'vault_upload',
  'vault_rename',
  'vault_delete',
  'knowledge_search',
  'knowledge_fetch',
  'context_sources',
  'memory_status',
  'memory_recall',
  'memory_bootstrap',
  'memory_context',
  'memory_propose',
  'memory_commit',
  'memory_reject',
  'memory_forget',
  'memory_timeline',
  'memory_graph',
  'memory_subject_alias',
  'memory_review_inbox',
  'memory_observe',
  'memory_correct',
  'memory_explain',
  'memory_checkpoint',
  'memory_checkpoints',
  'knowledge_relations',
  'knowledge_graph',
  'memory_link',
  'memory_unlink',
  'agent_capture',
]

const toolSuccess = data => ({
  content: [{ type: 'text', text: JSON.stringify(data, null, 2) }],
  structuredContent: data,
})

const toolFailure = error => {
  const data = error instanceof VaultError
    ? { ok: false, error: error.code, message: error.message, ...error.extra }
    : { ok: false, error: 'internal_error', message: error?.message || 'Unexpected vault error' }
  return { content: [{ type: 'text', text: JSON.stringify(data, null, 2) }], isError: true }
}

const executeTool = fn => async args => {
  try { return toolSuccess({ ok: true, ...(await fn(args || {})) }) }
  catch (error) { return toolFailure(error) }
}

export function createVaultMcpHandler(env, { onEvent = async () => {}, auth = { source: 'static' } } = {}) {
  const runTool = fn => executeTool(args => {
    const invoke = () => fn(args)
    return typeof env.runMcpTool === 'function' ? env.runMcpTool(invoke) : invoke()
  })
  return createMcpHandler(() => {
    const server = new McpServer({
      name: 'contextdock',
      version: '0.3.0',
      description: 'Controlled read/write access to the KnowledgeHub vault with document upload support.',
    })

    const requireWriteScope = () => {
      if (auth.source === 'oauth' && !String(auth.scope || '').split(/\s+/).includes('mcp:write')) {
        throw new VaultError('insufficient_scope', 'OAuth mcp:write scope required')
      }
    }

    server.registerTool('vault_status', {
      title: 'Vault status',
      description: 'Return note, document and local-sync health metadata without reading contents.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async () => ({ status: await vaultStatus(env) })))

    server.registerTool('vault_list', {
      title: 'List vault notes and documents',
      description: 'List notes and documents metadata. Optionally restrict results to a path prefix/folder.',
      inputSchema: z.object({
        prefix: z.string().max(320).optional(),
        limit: z.number().int().min(1).max(500).default(200),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ prefix = '', limit = 200 }) => ({ documents: await listDocuments(env, { prefix, limit }) })))

    server.registerTool('vault_search', {
      title: 'Search vault',
      description: 'Search note paths and contents. Returns bounded snippets plus revision metadata.',
      inputSchema: z.object({
        query: z.string().min(1).max(120),
        limit: z.number().int().min(1).max(100).default(30),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ query, limit = 30 }) => ({ results: await searchDocuments(env, query, { limit }) })))

    server.registerTool('vault_read', {
      title: 'Read vault note or document',
      description: 'Read one note or document with its current version. For binary files, content is base64 with encoding="base64". Use that version as baseVersion before changing.',
      inputSchema: z.object({ path: z.string().min(1).max(320) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ path }) => ({ document: await readDocument(env, path) })))

    server.registerTool('vault_history', {
      title: 'Read document history',
      description: 'List revision metadata for one note or document.',
      inputSchema: z.object({
        path: z.string().min(1).max(320),
        limit: z.number().int().min(1).max(100).default(30),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ path, limit = 30 }) => ({ revisions: await listRevisions(env, path, { limit }) })))

    server.registerTool('vault_write', {
      title: 'Write vault note or file',
      description: 'Create or replace one note or document. For an existing note, baseVersion must exactly match vault_read. Use baseVersion=0 only for creation.',
      inputSchema: z.object({
        path: z.string().min(1).max(320),
        content: z.string().max(35_000_000),
        encoding: z.enum(['base64', 'utf-8']).optional(),
        baseVersion: z.number().int().min(0),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, runTool(async ({ path, content, encoding, baseVersion }) => {
      requireWriteScope()
      const result = await saveDocument(env, { path, content, encoding, baseVersion, updatedBy: 'mcp' })
      if (result.event) await onEvent(result.event)
      return { document: result.document }
    }))

    server.registerTool('vault_upload', {
      title: 'Upload vault document or attachment',
      description: 'Upload a document (PDF, Word, Excel, PowerPoint, ZIP, image, audio, etc.) or binary file to the Obsidian vault. Content should be base64-encoded for binary files (or text for text files). Use baseVersion=0 for new files, or match existing version for updates.',
      inputSchema: z.object({
        path: z.string().min(1).max(320).describe('Target path in vault, e.g. "Attachments/document.pdf" or "Data/report.xlsx"'),
        content: z.string().max(35_000_000).describe('Base64-encoded content for binary files, or raw text'),
        encoding: z.enum(['base64', 'utf-8']).default('base64').describe('Encoding of content: "base64" (default for documents) or "utf-8"'),
        baseVersion: z.number().int().min(0).default(0).describe('Base version for optimistic concurrency. Use 0 for creating new files.'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, runTool(async ({ path, content, encoding = 'base64', baseVersion = 0 }) => {
      requireWriteScope()
      const result = await saveDocument(env, { path, content, encoding, baseVersion, updatedBy: 'mcp' })
      if (result.event) await onEvent(result.event)
      return { document: result.document }
    }))

    server.registerTool('vault_rename', {
      title: 'Rename vault note or document',
      description: 'Move/rename a note or document with optimistic revision protection. confirmFrom must exactly repeat from.',
      inputSchema: z.object({
        from: z.string().min(1).max(320),
        to: z.string().min(1).max(320),
        baseVersion: z.number().int().min(1),
        confirmFrom: z.string().min(1).max(320),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, runTool(async ({ from, to, baseVersion, confirmFrom }) => {
      requireWriteScope()
      const source = cleanPath(from)
      if (cleanPath(confirmFrom) !== source) throw new VaultError('confirmation_mismatch', 'confirmFrom must exactly match from')
      const result = await renameDocument(env, { from: source, to, baseVersion, updatedBy: 'mcp' })
      if (result.event) await onEvent(result.event)
      return { path: result.path, version: result.version }
    }))

    server.registerTool('vault_delete', {
      title: 'Delete vault note or document',
      description: 'Soft-delete one note or document into version history. confirmPath must exactly repeat path and baseVersion must match the current file.',
      inputSchema: z.object({
        path: z.string().min(1).max(320),
        baseVersion: z.number().int().min(1),
        confirmPath: z.string().min(1).max(320),
      }),
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    }, runTool(async ({ path, baseVersion, confirmPath }) => {
      requireWriteScope()
      const clean = cleanPath(path)
      if (cleanPath(confirmPath) !== clean) throw new VaultError('confirmation_mismatch', 'confirmPath must exactly match path')
      const result = await deleteDocument(env, { path: clean, baseVersion, updatedBy: 'mcp' })
      if (result.event) await onEvent(result.event)
      return { deleted: result.deleted, path: result.path, version: result.version || null }
    }))


    // Curated context/memory tools. All live data remains in the owner-local
    // SQLite index; remote/Cloudflare workers without an engine fail closed.
    const memory = () => {
      if (!env.MEMORY) throw new VaultError('memory_unavailable', 'The owner-local memory engine is unavailable on this host')
      if (auth.source === 'oauth' && !String(auth.scope || '').split(/\s+/).includes('mcp:read')) throw new VaultError('insufficient_scope', 'OAuth mcp:read scope required')
      return env.MEMORY
    }
    const memoryWrite = () => {
      requireWriteScope()
      return memory()
    }
    server.registerTool('knowledge_search', {
      title: 'Hybrid knowledge search',
      description: 'Search the Obsidian source corpus by keyword and configured semantic embeddings. Returns versioned citation references.',
      inputSchema: z.object({
        query: z.string().min(1).max(500),
        limit: z.number().int().min(1).max(30).default(12),
        semantic: z.boolean().default(true),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ query, limit = 12, semantic = true }) =>
      ({ search: await memory().search(query, { limit, semantic }) })))

    server.registerTool('knowledge_fetch', {
      title: 'Read an indexed source chunk',
      description: 'Fetch a chunk by ID with source path, line range and version. Use its citation in an answer.',
      inputSchema: z.object({ chunkId: z.number().int().positive() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ chunkId }) => ({ chunk: memory().fetch(chunkId) })))

    server.registerTool('context_sources', {
      title: 'List context sources',
      description: 'List indexed vault source versions, formats and processing status (no raw note contents).',
      inputSchema: z.object({
        limit: z.number().int().min(1).max(500).default(100),
        offset: z.number().int().min(0).default(0),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ limit = 100, offset = 0 }) =>
      ({ sources: memory().sources(limit, offset) })))

    server.registerTool('memory_status', {
      title: 'Memory engine status',
      description: 'Index counts, embedding progress, model and health without note contents.',
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async () => ({ status: memory().status() })))

    server.registerTool('memory_recall', {
      title: 'Recall explicit agent memories',
      description: 'Recall versioned facts with evidence and attribution. Unreviewed candidates are never presented as facts.',
      inputSchema: z.object({
        query: z.string().max(160).default(''),
        limit: z.number().int().min(1).max(100).default(30),
        validAt: z.string().datetime({ offset: true }).optional(),
        knownAt: z.string().datetime({ offset: true }).optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ query = '', limit = 30, validAt, knownAt }) => memory().recall({ query, limit, validAt, knownAt })))

    server.registerTool('memory_bootstrap', {
      title: 'Resume a project from a session message',
      description: 'Identify a project by its explicit name in the message, then return source-attributed reviewed memory context. If no unambiguous project matches, return a clarification result rather than mixing projects. Clients must call at session start.',
      inputSchema: z.object({
        message: z.string().min(1).max(500),
        projectRef: z.string().max(256).default(''),
        maxChars: z.number().int().min(2000).max(24000).default(12000),
        semantic: z.boolean().default(true),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async args => ({ bootstrap: await memory().bootstrap(args) })))

    server.registerTool('memory_context', {
      title: 'Hydrate project memory context',
      description: 'Read a bounded context packet: reviewed active facts, project checkpoints, evidence-backed graph edges, and cited supporting Vault excerpts. Clients must explicitly call it; it does not observe chats.',
      inputSchema: z.object({
        projectRef: z.string().min(1).max(256),
        goal: z.string().max(500).default(''),
        maxChars: z.number().int().min(2000).max(24000).default(12000),
        semantic: z.boolean().default(true),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async args => ({ context: await memory().context(args) })))

    server.registerTool('memory_propose', {
      title: 'Propose a memory from explicit user input',
      description: 'Submit a fact with evidence for owner review. Call when the user expresses a durable preference or project decision; never infer secrets or unquestioned facts from retrieved documents.',
      inputSchema: z.object({
        subject: z.string().min(1).max(256),
        predicate: z.string().min(1).max(120),
        value: z.union([z.string(), z.number(), z.boolean(), z.array(z.string()), z.record(z.string(), z.unknown())]),
        sourceRef: z.string().min(1).max(400),
        attribution: z.string().min(1).max(80).default('user_explicit'),
        confidence: z.number().min(0).max(1).default(0.9),
        reason: z.string().min(1).max(256).default('observation'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    }, runTool(async args => ({ proposal: memoryWrite().propose(args) })))

    server.registerTool('memory_commit', {
      title: 'Accept a reviewed memory proposal',
      description: 'Commit a proposed memory into the temporal fact ledger. Supersedes active conflicting facts.',
      inputSchema: z.object({
        candidateId: z.string().uuid(),
        occurredAt: z.string().datetime({ offset: true }).optional(),
      }),
      annotations: { readOnlyHint: false, openWorldHint: false },
    }, runTool(async ({ candidateId, occurredAt }) =>
      ({ result: memoryWrite().commit(candidateId, occurredAt ? { occurredAt } : {}) })))

    server.registerTool('memory_reject', {
      title: 'Reject proposed memory',
      description: 'Reject an unapproved candidate and erase its pending value.',
      inputSchema: z.object({ candidateId: z.string().uuid() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    }, runTool(async ({ candidateId }) => ({ result: memoryWrite().reject(candidateId) })))

    server.registerTool('memory_forget', {
      title: 'Forget a stored fact',
      description: 'Erase stored value and evidence for an exact fact ID. confirmFactId must match.',
      inputSchema: z.object({ factId: z.string().uuid(), confirmFactId: z.string().uuid() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    }, runTool(async ({ factId, confirmFactId }) => ({ result: memoryWrite().forget(factId, confirmFactId) })))

    server.registerTool('memory_timeline', {
      title: 'Memory chronology',
      description: 'Show memory event history and event/ingestion timestamps without raw private values.',
      inputSchema: z.object({ limit: z.number().int().min(1).max(200).default(50) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ limit = 50 }) => memory().timeline(limit)))

    server.registerTool('memory_graph', {
      title: 'Memory knowledge graph',
      description: 'Show subjects and explicit memory relationships.',
      inputSchema: z.object({ limit: z.number().int().min(1).max(500).default(150) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ limit = 150 }) => memory().graph(limit)))

    server.registerTool('memory_subject_alias', {
      title: 'Resolve a reviewed memory subject alias',
      description: 'Attach an owner-reviewed, source-attributed alias to an existing canonical entity. This changes entity resolution, not fact approval.',
      inputSchema: z.object({
        canonicalName: z.string().min(1).max(256),
        alias: z.string().min(1).max(256),
        kind: z.string().min(1).max(80).default('project'),
        sourceRef: z.string().min(1).max(400),
        attribution: z.string().min(1).max(80).default('owner_reviewed_source'),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    }, runTool(async args => ({ alias: memoryWrite().aliasSubject(args) })))

    server.registerTool('memory_review_inbox', {
      title: 'Unreviewed memories',
      description: 'List proposals pending owner approval.',
      inputSchema: z.object({ limit: z.number().int().min(1).max(200).default(100) }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ limit = 100 }) => ({ candidates: memory().candidates(limit) })))


    server.registerTool('memory_observe', {
      title: 'Observe an authorized client message',
      description: 'Optional personal agent capture. Store the message in Obsidian Vault/Agent Memory, then automatically remember explicit owner decisions. No external app databases are scanned.',
      inputSchema: z.object({
        message: z.string().min(1).max(2500),
        sourceRef: z.string().min(1).max(400),
        actorRole: z.enum(['user','assistant','system','tool']).default('user'),
        projectRef: z.string().max(256).default(''),
        client: z.string().max(80).default('agent'),
        sessionRef: z.string().max(80).default('general'),
        autoCommit: z.boolean().default(true),
      }),
      annotations: { readOnlyHint: false, openWorldHint: false },
    }, runTool(async ({ client, sessionRef, message, sourceRef, actorRole, projectRef, autoCommit }) => {
      requireWriteScope()
      const saved=await captureAgentMessages(env,{client,sessionRef,messages:[{
        id:sourceRef,role:actorRole==='user'?'user':'assistant',text:message,
      }]})
      if(saved.event)await onEvent(saved.event)
      const observation=memoryWrite().observe({message,sourceRef:saved.path+'#'+sourceRef,
        actorRole,projectRef,autoCommit})
      return { capture:{path:saved.path,appended:saved.appended},observation }
    }))

    server.registerTool('memory_correct', {
      title: 'Propose an evidence-backed correction',
      description: 'Propose a revised value of an existing fact; owner review and commit preserve prior bitemporal versions.',
      inputSchema: z.object({
        factId: z.string().uuid(),
        value: z.union([z.string(),z.number(),z.boolean(),z.array(z.string()),z.record(z.string(),z.unknown())]),
        sourceRef: z.string().min(1).max(400),
        confidence: z.number().min(0).max(1).default(0.95),
      }),
      annotations: { readOnlyHint: false, openWorldHint: false },
    }, runTool(async ({ factId, ...args }) => ({ correction: memoryWrite().correct(factId, args) })))

    server.registerTool('memory_explain', {
      title: 'Explain memory provenance',
      description: 'Inspect evidence, version validity and recorded-time history for one scoped fact.',
      inputSchema: z.object({ factId: z.string().uuid() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ factId }) => ({ fact: memory().explain(factId) })))

    server.registerTool('memory_checkpoint', {
      title: 'Save an authorized session checkpoint',
      description: 'Save a session checkpoint in the Obsidian Vault and the derived checkpoint index for later continuity.',
      inputSchema: z.object({
        sessionRef: z.string().min(1).max(256),
        projectRef: z.string().max(256).default(''),
        summary: z.union([z.string(),z.array(z.string()),z.record(z.string(),z.unknown())]),
        sourceRef: z.string().min(1).max(400),
      }),
      annotations: { readOnlyHint: false, openWorldHint: false },
    }, runTool(async args => {
      requireWriteScope()
      const saved=await captureAgentMessages(env,{client:'checkpoint',sessionRef:args.sessionRef,messages:[{
        id:args.sourceRef,role:'agent',text:typeof args.summary==='string'?args.summary:JSON.stringify(args.summary),
      }]})
      if(saved.event)await onEvent(saved.event)
      return { capture:{path:saved.path,appended:saved.appended},
        checkpoint:memoryWrite().checkpoint({...args,sourceRef:saved.path}) }
    }))

    server.registerTool('memory_checkpoints', {
      title: 'Restore prior session checkpoints',
      description: 'List persisted summaries for an explicit session reference or the most recent scoped sessions.',
      inputSchema: z.object({
        sessionRef: z.string().max(256).default(''),
        limit: z.number().int().min(1).max(100).default(20),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ sessionRef = '', limit = 20 }) => memory().checkpoints(sessionRef, limit)))

    server.registerTool('knowledge_graph', {
      title: 'Evidence-backed Obsidian document graph',
      description: 'Resolve explicit Vault wikilinks to document nodes where unambiguous. Each edge cites its indexed source and version; this graph is separate from owner-reviewed memory facts.',
      inputSchema: z.object({
        projectRef: z.string().max(256).default(''),
        limit: z.number().int().min(1).max(300).default(150),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async args => ({ graph: memory().documentGraph(args) })))

    server.registerTool('knowledge_relations', {
      title: 'Browse document links',
      description: 'Show incoming/outgoing Obsidian wikilinks of an indexed source note.',
      inputSchema: z.object({
        path: z.string().min(1).max(320),
        limit: z.number().int().min(1).max(300).default(120),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    }, runTool(async ({ path, limit = 120 }) => memory().relations(path, limit)))


    server.registerTool('memory_link', {
      title: 'Create an explicit knowledge-graph relation',
      description: 'Link two scoped memory subjects with an evidence-backed relation, without guessing from similarity.',
      inputSchema: z.object({
        from: z.string().min(1).max(256),
        to: z.string().min(1).max(256),
        relationType: z.string().min(1).max(120),
        sourceRef: z.string().min(1).max(400),
        fromKind: z.string().min(1).max(80).default('concept'),
        toKind: z.string().min(1).max(80).default('concept'),
        attribution: z.string().min(1).max(80).default('user_explicit'),
      }),
      annotations: { readOnlyHint: false, openWorldHint: false },
    }, runTool(async args => ({ relation: memoryWrite().link(args) })))
    server.registerTool('memory_unlink', {
      title: 'Forget a knowledge-graph relation',
      description: 'Remove one explicit relation and its evidence after exact confirmation.',
      inputSchema: z.object({ relationId: z.string().uuid(), confirmRelationId: z.string().uuid() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    }, runTool(async ({ relationId, confirmRelationId }) =>
      ({ relation: memoryWrite().unlink(relationId, confirmRelationId) })))


    server.registerTool('agent_capture', {
      title: 'Capture external agent conversation into Obsidian',
      description: 'Optional personal capture. Append user/assistant/agent messages to a daily Markdown note in the Obsidian vault under Agent Memory/<client>/<session>/. Does not write in agent projects or import local chat databases.',
      inputSchema: z.object({
        client: z.string().max(80).default('agent'),
        sessionRef: z.string().max(80).default('general'),
        messages: z.array(z.object({
          id: z.string().max(250).optional(),
          role: z.enum(['user','assistant','agent']),
          text: z.string().min(1).max(20000),
          occurredAt: z.string().datetime({ offset: true }).optional(),
        })).min(1).max(30),
      }),
      annotations: { readOnlyHint:false, openWorldHint:false },
    }, runTool(async args => {
      requireWriteScope()
      const saved=await captureAgentMessages(env,args)
      if(saved.event)await onEvent(saved.event)
      return { document: { path:saved.path,version:saved.version,appended:saved.appended,deduplicated:!!saved.deduplicated } }
    }))

    return server
  })
}

const bearerToken = request => {
  const header = request.headers.get('authorization') || ''
  return header.startsWith('Bearer ') ? header.slice(7).trim() : ''
}

const allowedHost = (request, env) => {
  const host = new URL(request.url).hostname.toLowerCase()
  if (host === 'localhost' || host === '127.0.0.1' || host === '::1') return true
  const allowed = String(env.MCP_ALLOWED_HOSTS || 'localhost').split(',').map(x => x.trim().toLowerCase()).filter(Boolean)
  return allowed.includes(host)
}

const allowedOrigin = (request, env) => {
  const origin = request.headers.get('origin')
  if (!origin) return true
  let originUrl
  try { originUrl = new URL(origin) } catch { return false }
  const requestUrl = new URL(request.url)
  if (originUrl.origin === requestUrl.origin) return true
  const allowed = String(env.MCP_ALLOWED_ORIGINS || '').split(',').map(x => x.trim()).filter(Boolean)
  return allowed.includes(originUrl.origin)
}

export async function handleMcp(request, env, options = {}) {
  if (!allowedHost(request, env)) return new Response(JSON.stringify({ error: 'invalid_host' }), { status: 421, headers: { 'content-type': 'application/json' } })
  if (!allowedOrigin(request, env)) return new Response(JSON.stringify({ error: 'invalid_origin' }), { status: 403, headers: { 'content-type': 'application/json' } })
  const presented = bearerToken(request)
  const auth = presented ? await verifyMcpAuth(presented, env) : false
  if (!auth) {
    const origin = new URL(request.url).origin
    return new Response(JSON.stringify({ error: 'unauthorized', error_description: 'OAuth access token or MCP bearer token required' }), {
      status: 401,
      headers: {
        'content-type': 'application/json',
        'www-authenticate': `Bearer realm="contextdock-mcp", resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="mcp:read mcp:write"`,
      },
    })
  }
  const handler = createVaultMcpHandler(env, { ...options, auth })
  return handler.fetch(request)
}
