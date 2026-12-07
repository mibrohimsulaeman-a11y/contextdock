// Read-only document graph inferred only from explicit Obsidian wikilinks.
// It is separate from owner-reviewed fact relationships.
const normalize = value => String(value || '').normalize('NFKC').toLocaleLowerCase('und')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const phraseMatches = (value, phrase) => (' ' + normalize(value) + ' ').includes(' ' + phrase + ' ')
const withoutMarkdown = value => String(value).replace(/\.(?:md|markdown)$/i, '')
const key = value => withoutMarkdown(value).normalize('NFKC').toLocaleLowerCase('und')

export function createDocumentKnowledgeGraph(store) {
  if (!store?.db) throw new TypeError('document_graph_store_missing')

  return function documentGraph({ projectRef = '', limit = 150, scopeId = 'owner' } = {}) {
    if (typeof projectRef !== 'string' || projectRef.length > 256) throw new TypeError('invalid_project_ref')
    if (!Number.isInteger(limit) || limit < 1 || limit > 300) throw new TypeError('invalid_graph_limit')
    if (scopeId !== 'owner') throw new TypeError('unsupported_scope')
    const phrase = normalize(projectRef)
    const sources = store.db.prepare(
      "SELECT path,source_version FROM content_sources WHERE scope_id=? AND status='indexed' AND (lower(path) LIKE '%.md' OR lower(path) LIKE '%.markdown') ORDER BY path"
    ).all(scopeId)
    const fullPaths = new Map()
    const basenames = new Map()
    for (const source of sources) {
      fullPaths.set(key(source.path), source)
      const name = key(source.path.split('/').at(-1))
      const candidates = basenames.get(name) || []
      candidates.push(source)
      basenames.set(name, candidates)
    }
    const resolve = reference => {
      const normalized = key(reference.replaceAll('\\', '/').replace(/^\/+/, ''))
      const exact = fullPaths.get(normalized)
      if (exact) return { target: exact.path, resolution: 'exact' }
      if (normalized.includes('/')) return { target: reference, resolution: 'unresolved' }
      const candidates = basenames.get(normalized) || []
      if (candidates.length === 1) return { target: candidates[0].path, resolution: 'unique_basename' }
      return { target: reference, resolution: candidates.length > 1 ? 'ambiguous' : 'unresolved' }
    }
    const rows = store.db.prepare(
      'SELECT l.source_path,l.target_ref,l.link_type,s.source_version FROM content_links l JOIN content_sources s ON s.path=l.source_path WHERE s.scope_id=? ORDER BY l.source_path,l.target_ref'
    ).all(scopeId)
    const matched = []
    for (const row of rows) {
      const resolved = resolve(row.target_ref)
      if (phrase && ![row.source_path, row.target_ref, resolved.target].some(value => phraseMatches(value, phrase))) continue
      matched.push({
        from: row.source_path, to: resolved.target, targetRef: row.target_ref,
        relationType: row.link_type, resolved: resolved.resolution === 'exact' || resolved.resolution === 'unique_basename',
        resolution: resolved.resolution,
        evidence: { sourceRef: row.source_path, sourceVersion: row.source_version },
      })
    }
    const edges = matched.slice(0, limit)
    const nodesById = new Map()
    for (const edge of edges) {
      nodesById.set(edge.from, { id: edge.from, kind: 'document' })
      if (!nodesById.has(edge.to)) nodesById.set(edge.to, {
        id: edge.to, kind: edge.resolved ? 'document' : 'unresolved_reference',
      })
    }
    return {
      projectRef: projectRef.trim(), nodes: [...nodesById.values()], edges,
      totalIndexedLinks: rows.length, matchedLinks: matched.length,
      resolvedLinks: matched.filter(edge => edge.resolved).length,
      ambiguousLinks: matched.filter(edge => edge.resolution === 'ambiguous').length,
      truncated: matched.length > limit,
      provenance: 'Explicit Obsidian wikilinks only; these are document references, not reviewed factual claims.',
    }
  }
}
