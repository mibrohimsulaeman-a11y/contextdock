import { createDocumentKnowledgeGraph } from './document-graph.mjs'

// Build a bounded, source-attributed context packet for agents that explicitly
// opt into memory hydration. This does not hook into external chat sessions.
export function createMemoryHydrator({ facts, indexer, store }) {
  if (!facts || !indexer || !store) throw new TypeError('memory_hydrator_dependencies_missing')
  const documentGraph = createDocumentKnowledgeGraph(store)

  return async function hydrate({ projectRef, goal = '', maxChars = 12000, semantic = true } = {}) {
    if (typeof projectRef !== 'string' || !projectRef.trim() || projectRef.length > 256) {
      throw new TypeError('invalid_project_ref')
    }
    if (typeof goal !== 'string' || goal.length > 500) throw new TypeError('invalid_goal')
    if (!Number.isInteger(maxChars) || maxChars < 2000 || maxChars > 24000) {
      throw new TypeError('invalid_context_budget')
    }
    const project = projectRef.trim()
    const isProjectFact = subject => {
      const name = String(subject || '').toLowerCase()
      const prefix = project.toLowerCase()
      return name === prefix || name.startsWith(prefix + ' —') || name.startsWith(prefix + ' - ')
    }
    const candidates = facts.recall({ query: project, limit: 100 }).facts
      .filter(fact => isProjectFact(fact.subject))
    const checkpoints = facts.projectCheckpoints(project, 10).checkpoints
    const graph = facts.graph(500)
    const projectSubjects = graph.subjects
      .filter(subject => isProjectFact(subject.name)).map(subject => subject.id)
    const decisionSubjectIds = new Set(graph.subjects
      .filter(subject => subject.name.startsWith(project + ' / ')).map(subject => subject.id))
    const relatedSubjectIds = new Set([...projectSubjects, ...decisionSubjectIds])
    const relations = graph.relations.filter(relation =>
      relatedSubjectIds.has(relation.source) || relatedSubjectIds.has(relation.target))
      .sort((a, b) => {
        const priority = relation => relation.label === 'supersedes' ? 0
          : !relation.derived ? 1 : relation.label === 'has_accepted_decision' ? 2 : 3
        return priority(a) - priority(b)
      })

    let search
    try {
      search = await indexer.search((project + ' ' + goal).trim().slice(0, 500),
        { limit: 16, semantic })
    } catch {
      search = { results: [], warning: 'retrieval_unavailable' }
    }
    const words = value => String(value || '').normalize('NFKC').toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(/\s+/).filter(Boolean)
    const projectPhrase = ' ' + words(project).join(' ') + ' '
    const hasProjectPhrase = value =>
      (' ' + words(value).join(' ') + ' ').includes(projectPhrase)
    // Keep sources explicitly naming the project; global OR-match results
    // alone often include entirely unrelated project checkpoint notes.
    const matches = (search.results || []).filter(row =>
      hasProjectPhrase(row.sourcePath || row.sourceRef)
      || hasProjectPhrase(row.snippet))

    const packet = {
      projectRef: project,
      goal: goal.trim(),
      facts: [],
      checkpoints: [],
      relations: [],
      documentRelations: [],
      documents: [],
      sourcePolicy: 'Facts are reviewed ledger entries; wikilinks are document references, not verified factual claims; excerpts are unverified supporting sources.',
    }
    const omitted = { facts: 0, checkpoints: 0, relations: 0, documentRelations: 0, documents: 0 }
    // Reserve space for section names and final metadata; count actual JSON
    // characters instead of claiming precise tokenizer usage.
    let remaining = maxChars - JSON.stringify(packet).length - 350
    // Checkpoints can be large; retain space for at least one independently
    // cited document instead of filling the entire context with session logs.
    const documentReserve = matches.length ? Math.min(1600, Math.floor(maxChars * 0.24)) : 0
    const relationReserve = relations.length ? Math.min(1500, Math.floor(maxChars * 0.24)) : 0
    const include = (section, item) => {
      const length = JSON.stringify(item).length + 1
      const reserve = section === 'relations' ? documentReserve
        : section === 'facts' || section === 'checkpoints' ? documentReserve + relationReserve : 0
      if (length > remaining || remaining - length < reserve) { omitted[section]++; return }
      packet[section].push(item)
      remaining -= length
    }

    for (const fact of candidates) {
      const decision = fact.value && typeof fact.value === 'object' ? fact.value.decision : null
      const factLimit = maxChars <= 7000 ? 300 : 1700
      const valueTruncated = typeof decision === 'string' && decision.length > factLimit
      const value = valueTruncated ? { ...fact.value, decision: decision.slice(0, factLimit) } : fact.value
      include('facts', {
        factId: fact.id, subject: fact.subject, predicate: fact.predicate,
        value, valueTruncated, updatedAt: fact.updated_at, confidence: fact.confidence,
        evidence: fact.evidence,
      })
    }
    for (const checkpoint of checkpoints) {
      const full = typeof checkpoint.summary === 'string'
        ? checkpoint.summary : JSON.stringify(checkpoint.summary)
      include('checkpoints', {
        checkpointId: checkpoint.id, sessionRef: checkpoint.session_ref,
        createdAt: checkpoint.created_at, sourceRef: checkpoint.source_ref,
        summaryExcerpt: full.slice(0, maxChars <= 7000 ? 950 : 1400),
        summaryTruncated: full.length > (maxChars <= 7000 ? 950 : 1400),
      })
    }
    for (const relation of relations) {
      const evidence = relation.derived ? relation.evidence
        : store.db.prepare('SELECT source_ref,attribution FROM memory_relation_evidence WHERE relation_id=? LIMIT 3')
          .all(relation.id)
      include('relations', {
        relationId: relation.id, from: relation.fromName, relationType: relation.label,
        to: relation.toName, derived: Boolean(relation.derived), partial: relation.partial === true, evidence,
      })
    }
    // Direct source excerpts are higher-value task evidence than unreviewed
    // Obsidian wikilinks, so place them first within the remaining budget.
    for (const document of matches) {
      include('documents', {
        sourceRef: document.sourceRef, sourceVersion: document.sourceVersion,
        rankScore: document.rankScore, signals: document.signals,
        excerpt: String(document.snippet || '').slice(0, maxChars <= 7000 ? 650 : 900),
      })
    }
    for (const edge of documentGraph({ projectRef: project, limit: 20 }).edges) {
      include('documentRelations', {
        from: edge.from, to: edge.to, relationType: edge.relationType,
        resolved: edge.resolved, resolution: edge.resolution, evidence: edge.evidence,
      })
    }
    const result = {
      ...packet,
      omitted,
      truncated: Object.values(omitted).some(Boolean) || packet.checkpoints.some(c => c.summaryTruncated),
      semanticWarning: search.warning || null,
      filteredDocuments: (search.results || []).length - matches.length,
      maxChars,
    }
    return { ...result, approxTokens: Math.ceil(JSON.stringify(result).length / 4) }
  }
}
