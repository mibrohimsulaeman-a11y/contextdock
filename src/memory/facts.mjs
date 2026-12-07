import crypto from 'node:crypto'
import { redactEmbeddingText } from './nvidia.mjs'

const now = () => new Date().toISOString()
const id = () => crypto.randomUUID()
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
const bounded = (value, name, max = 256) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new TypeError('invalid_' + name)
  return value.trim()
}
const jsonValue = value => {
  const encoded = JSON.stringify(value)
  if (!encoded || encoded.length > 4000) throw new TypeError('invalid_memory_value')
  return encoded
}

const secretField = /(?:api[_-]?key|access[_-]?token|client[_-]?secret|password|passwd|private[_-]?key|secret|authorization|cookie|session[_-]?token)/i
function containsCredentials(value, depth = 0) {
  if (depth > 12) return true
  if (typeof value === 'string') return redactEmbeddingText(value) !== value
  if (Array.isArray(value)) return value.some(v => containsCredentials(v, depth + 1))
  if (value && typeof value === 'object') return Object.entries(value)
    .some(([key, nested]) => secretField.test(key) || containsCredentials(nested, depth + 1))
  return false
}

export function createFactMemory(store) {
  const db = store.db
  const { transaction } = store
  const indexedCitation = (reference, missingCode) => {
    const match = reference.match(/^(.+)#L(\d+)(?:-L(\d+))?$/)
    if (!match) return null
    const start = Number(match[2]), end = Number(match[3] || match[2])
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 1 || end < start || end - start > 500) {
      throw new TypeError('invalid_evidence_line_range')
    }
    const source = db.prepare("SELECT sha256,source_version FROM content_sources WHERE path=? AND scope_id='owner' AND status='indexed'")
      .get(match[1])
    if (!source) throw new Error(missingCode)
    for (const line of new Set([start, end])) {
      if (!db.prepare('SELECT 1 FROM content_chunks WHERE source_path=? AND line_start<=? AND line_end>=? LIMIT 1')
        .get(match[1], line, line)) throw new Error('evidence_lines_not_indexed')
    }
    return source
  }
  function propose({ subject, predicate, value, sourceRef, attribution = 'user_explicit',
    confidence = 0.9, scopeId = 'owner', reason = 'observation' } = {}) {
    subject = bounded(subject, 'subject')
    predicate = bounded(predicate, 'predicate', 120)
    sourceRef = bounded(sourceRef, 'source_ref', 400)
    attribution = bounded(attribution, 'attribution', 80)
    const encoded = jsonValue(value)
    if (secretField.test(predicate) || containsCredentials(value)
      || redactEmbeddingText(encoded) !== encoded) throw new TypeError('credential_memory_prohibited')
    if (!Number.isFinite(confidence) || confidence < 0 || confidence > 1) throw new TypeError('invalid_confidence')
    if (scopeId !== 'owner') throw new TypeError('unsupported_scope')
    const aliases = db.prepare("SELECT id,canonical_name,kind FROM memory_subjects WHERE scope_id=? AND EXISTS (SELECT 1 FROM json_each(aliases_json) a WHERE lower(a.value)=lower(?))")
      .all(scopeId, subject)
    if (aliases.length > 1) throw new Error('ambiguous_subject_alias')
    if (aliases.length === 1) subject = aliases[0].canonical_name
    const already = db.prepare("SELECT id,status FROM memory_candidates WHERE subject=? AND predicate=? AND value_json=? AND source_ref=? AND scope_id=? AND status='proposed'").get(subject, predicate, encoded, sourceRef, scopeId)
    if (already) return { candidateId: already.id, status: 'proposed', deduplicated: true }
    const candidateId = id()
    transaction(() => {
      db.prepare("INSERT INTO memory_candidates(id,subject,predicate,value_json,source_ref,attribution,confidence,status,reason,scope_id) VALUES(?,?,?,?,?,?,?,'proposed',?,?)")
        .run(candidateId, subject, predicate, encoded, sourceRef, attribution, confidence, bounded(reason, 'reason'), scopeId)
      store.audit('mcp', 'memory_propose', candidateId, 'ok')
    })
    return { candidateId, status: 'proposed', deduplicated: false }
  }
  function commit(candidateId, { actorId = 'owner', occurredAt = now(), kind = 'concept' } = {}) {
    candidateId = bounded(candidateId, 'candidate_id', 80)
    actorId = bounded(actorId, 'actor', 120)
    kind = bounded(kind, 'kind', 80)
    if (!Number.isFinite(Date.parse(occurredAt))) throw new TypeError('invalid_time')
    return transaction(() => {
      const candidate = db.prepare('SELECT * FROM memory_candidates WHERE id=?').get(candidateId)
      if (!candidate) throw new Error('candidate_not_found')
      if (candidate.status === 'committed') {
        const prior = db.prepare('SELECT id FROM memory_facts WHERE latest_event_id IN (SELECT id FROM memory_events WHERE idempotency_key=?)').get('commit:' + candidateId)
        return { candidateId, factId: prior?.id || null, status: 'committed', deduplicated: true }
      }
      if (candidate.status !== 'proposed') throw new Error('candidate_already_resolved')
      const subject = db.prepare('SELECT id FROM memory_subjects WHERE scope_id=? AND kind=? AND canonical_name=?')
        .get(candidate.scope_id, kind, candidate.subject)
      const subjectId = subject?.id || id()
      if (!subject) db.prepare('INSERT INTO memory_subjects(id,kind,canonical_name,scope_id) VALUES(?,?,?,?)')
        .run(subjectId, kind, candidate.subject, candidate.scope_id)
      const timestamp = now()
      const previous = db.prepare("SELECT id FROM memory_facts WHERE subject_id=? AND predicate=? AND status='active'")
        .all(subjectId, candidate.predicate)
      for (const prior of previous) {
        const known = db.prepare('SELECT valid_from,event_id FROM fact_versions WHERE fact_id=? AND recorded_to IS NULL ORDER BY id DESC LIMIT 1').get(prior.id)
        if (known && Date.parse(occurredAt) < Date.parse(known.valid_from)) throw new Error('backdated_correction_requires_review')
        db.prepare("UPDATE memory_facts SET status='superseded',updated_at=? WHERE id=?").run(timestamp, prior.id)
        // Bitemporal: preserve what the system believed before this correction,
        // then publish a revised validity interval at the new recorded time.
        db.prepare('UPDATE fact_versions SET recorded_to=? WHERE fact_id=? AND recorded_to IS NULL').run(timestamp, prior.id)
        if (known) db.prepare('INSERT INTO fact_versions(fact_id,valid_from,valid_to,recorded_from,event_id) VALUES(?,?,?,?,?)')
          .run(prior.id, known.valid_from, occurredAt, timestamp, known.event_id)
      }
      const eventId = id(), factId = id(), hash = digest(candidate.value_json)
      db.prepare("INSERT INTO memory_events(id,source_type,source_ref,actor_id,event_type,payload_json,occurred_at,idempotency_key,scope_id) VALUES(?,?,?,?,?,?,?,?,?)")
        .run(eventId, candidate.attribution, candidate.source_ref, actorId, 'commit', JSON.stringify({ candidateId, valueHash: hash }), occurredAt, 'commit:' + candidateId, candidate.scope_id)
      db.prepare("INSERT INTO memory_facts(id,subject_id,predicate,value_json,status,confidence,scope_id,latest_event_id,updated_at) VALUES(?,?,?,?,'active',?,?,?,?)")
        .run(factId, subjectId, candidate.predicate, candidate.value_json, candidate.confidence, candidate.scope_id, eventId, timestamp)
      db.prepare('INSERT INTO fact_versions(fact_id,valid_from,recorded_from,event_id) VALUES(?,?,?,?)')
        .run(factId, occurredAt, timestamp, eventId)
      db.prepare('INSERT INTO fact_evidence(fact_id,source_ref,attribution,quote_hash) VALUES(?,?,?,?)')
        .run(factId, candidate.source_ref, candidate.attribution, hash)
      db.prepare("UPDATE memory_candidates SET status='committed',value_json='null',resolved_at=? WHERE id=?")
        .run(timestamp, candidateId)
      store.audit(actorId, 'memory_commit', factId, 'ok')
      return { candidateId, factId, previousFactIds: previous.map(x => x.id), status: 'committed', deduplicated: false }
    })
  }
  function reject(candidateId) {
    return transaction(() => {
      const row = db.prepare("UPDATE memory_candidates SET status='rejected',value_json='null',resolved_at=? WHERE id=? AND status='proposed'").run(now(), bounded(candidateId, 'candidate_id', 80))
      if (row.changes) store.audit('owner', 'memory_reject', candidateId, 'ok')
      return { rejected: Boolean(row.changes) }
    })
  }
  function forget(factId, confirmFactId) {
    factId = bounded(factId, 'fact_id', 80)
    if (confirmFactId !== factId) throw new Error('confirmation_mismatch')
    return transaction(() => {
      const fact = db.prepare('SELECT id,status FROM memory_facts WHERE id=? AND scope_id=?').get(factId, 'owner')
      if (!fact) throw new Error('fact_not_found')
      if (fact.status === 'forgotten') return { factId, forgotten: true, alreadyForgotten: true }
      const timestamp = now(), eventId = id()
      db.prepare("INSERT INTO memory_events(id,source_type,actor_id,event_type,payload_json,occurred_at,idempotency_key,scope_id) VALUES(?,?,?,?,?,?,?,?)")
        .run(eventId, 'owner', 'owner', 'forget', JSON.stringify({ factId }), timestamp, 'forget:' + factId, 'owner')
      db.prepare("UPDATE memory_facts SET status='forgotten',value_json='null',latest_event_id=?,updated_at=? WHERE id=?")
        .run(eventId, timestamp, factId)
      db.prepare('DELETE FROM fact_evidence WHERE fact_id=?').run(factId)
      db.prepare('UPDATE fact_versions SET valid_to=COALESCE(valid_to,?),recorded_to=COALESCE(recorded_to,?) WHERE fact_id=?')
        .run(timestamp, timestamp, factId)
      store.audit('owner', 'memory_forget', factId, 'ok')
      return { factId, forgotten: true, alreadyForgotten: false }
    })
  }
  function recall({ query = '', limit = 30, scopeId = 'owner', includeInactive = false, validAt, knownAt } = {}) {
    if (validAt || knownAt) return recallAt({ query, limit, scopeId, validAt, knownAt })
    if (scopeId !== 'owner') return { facts: [] }
    const q = String(query).trim().slice(0, 160)
    const needle = '%' + q.replaceAll('%', '\\%').replaceAll('_', '\\_') + '%'
    const aliasNeedle = '%' + q.replaceAll('%', '\\%').replaceAll('_', '\\_') + '%'
    const facts = db.prepare("SELECT f.id,s.canonical_name AS subject,s.kind,f.predicate,f.value_json,f.status,f.confidence,f.updated_at,f.latest_event_id FROM memory_facts f JOIN memory_subjects s ON s.id=f.subject_id WHERE f.scope_id=? AND (? OR f.status='active') AND (s.canonical_name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM json_each(s.aliases_json) a WHERE a.value LIKE ? ESCAPE '\\') OR f.predicate LIKE ? ESCAPE '\\' OR f.value_json LIKE ? ESCAPE '\\') ORDER BY f.updated_at DESC LIMIT ?")
      .all(scopeId, includeInactive ? 1 : 0, needle, aliasNeedle, needle, needle, Math.min(100, Math.max(1, Number(limit) || 30)))
    return { facts: facts.map(f => ({ ...f, value: JSON.parse(f.value_json), value_json: undefined,
      evidence: db.prepare('SELECT source_ref,attribution,quote_hash FROM fact_evidence WHERE fact_id=?').all(f.id) })) }
  }
  function recallAt({ query = '', limit = 30, scopeId = 'owner', validAt = now(), knownAt = now() } = {}) {
    if (scopeId !== 'owner') return { facts: [] }
    if (![validAt,knownAt].every(t => typeof t === 'string' && Number.isFinite(Date.parse(t)))) {
      throw new TypeError('invalid_temporal_query')
    }
    const needle = '%' + String(query).trim().slice(0, 160).replaceAll('%', '\\%').replaceAll('_', '\\_') + '%'
    const facts = db.prepare("SELECT f.id,s.canonical_name AS subject,s.kind,f.predicate,f.value_json,f.status,f.confidence,f.updated_at,v.valid_from,v.valid_to,v.recorded_from,v.recorded_to FROM memory_facts f JOIN memory_subjects s ON s.id=f.subject_id JOIN fact_versions v ON v.fact_id=f.id WHERE f.scope_id=? AND f.status!='forgotten' AND v.valid_from<=? AND (v.valid_to IS NULL OR v.valid_to>?) AND v.recorded_from<=? AND (v.recorded_to IS NULL OR v.recorded_to>?) AND (s.canonical_name LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM json_each(s.aliases_json) a WHERE a.value LIKE ? ESCAPE '\\') OR f.predicate LIKE ? ESCAPE '\\' OR f.value_json LIKE ? ESCAPE '\\') ORDER BY v.valid_from DESC LIMIT ?")
      .all(scopeId, validAt, validAt, knownAt, knownAt, needle, needle, needle, needle, Math.min(100, Math.max(1, Number(limit) || 30)))
    return { validAt, knownAt, facts: facts.map(f => ({
      ...f, value: JSON.parse(f.value_json), value_json: undefined,
      evidence: db.prepare('SELECT source_ref,attribution,quote_hash FROM fact_evidence WHERE fact_id=?').all(f.id),
    })) }
  }
  function candidates(limit = 100) {
    return db.prepare("SELECT id,subject,predicate,value_json,source_ref,attribution,confidence,status,reason,created_at FROM memory_candidates WHERE scope_id='owner' AND status='proposed' ORDER BY created_at DESC LIMIT ?")
      .all(Math.min(200, Math.max(1, Number(limit) || 100)))
      .map(c => ({ ...c, value: JSON.parse(c.value_json), value_json: undefined }))
  }
  function timeline(limit = 50) {
    return { events: db.prepare("SELECT id,source_type,source_ref,actor_id,event_type,occurred_at,ingested_at,scope_id FROM memory_events WHERE scope_id='owner' ORDER BY ingested_at DESC LIMIT ?")
      .all(Math.min(200, Math.max(1, Number(limit) || 50))) }
  }
  function graph(limit = 150) {
    const subjects = db.prepare("SELECT s.id,s.kind,s.canonical_name AS name,s.aliases_json,COUNT(f.id) AS activeFacts FROM memory_subjects s LEFT JOIN memory_facts f ON f.subject_id=s.id AND f.status='active' WHERE s.scope_id='owner' GROUP BY s.id LIMIT ?")
      .all(Math.min(500, Math.max(1, Number(limit) || 150)))
    const relations = db.prepare("SELECT r.id,r.from_subject_id AS source,r.to_subject_id AS target,r.relation_type AS label,a.canonical_name AS fromName,b.canonical_name AS toName FROM memory_relations r JOIN memory_subjects a ON a.id=r.from_subject_id JOIN memory_subjects b ON b.id=r.to_subject_id WHERE r.scope_id='owner' AND r.status='active' LIMIT 1000").all()
      .map(relation => ({ ...relation,
        evidence: db.prepare('SELECT source_ref,attribution,source_hash FROM memory_relation_evidence WHERE relation_id=? ORDER BY source_ref').all(relation.id),
      }))
    const aliasEvidence = db.prepare("SELECT source_ref,payload_json,occurred_at FROM memory_events WHERE scope_id='owner' AND event_type='subject_alias' ORDER BY ingested_at DESC LIMIT 1000")
      .all().map(row => ({ ...row, payload: JSON.parse(row.payload_json) }))
    for (const subject of subjects) {
      subject.aliases = JSON.parse(subject.aliases_json || '[]')
      delete subject.aliases_json
      subject.aliasEvidence = aliasEvidence.filter(row => row.payload.subjectId === subject.id)
        .map(row => ({ alias: row.payload.alias, sourceRef: row.source_ref,
          attribution: row.payload.attribution, sourceHash: row.payload.sourceHash,
          sourceVersion: row.payload.sourceVersion, recordedAt: row.occurred_at }))
    }
    // Materialize trustworthy project -> accepted decision edges at read time.
    // Superseded/forgotten decisions disappear without stale graph mutations.
    const active = db.prepare(
      "SELECT f.id,f.subject_id,s.canonical_name AS project,f.predicate,f.value_json " +
      "FROM memory_facts f JOIN memory_subjects s ON s.id=f.subject_id " +
      "WHERE f.scope_id='owner' AND f.status='active' AND f.predicate LIKE 'decision:%' LIMIT 500"
    ).all()
    for (const fact of active) {
      let value
      try { value = JSON.parse(fact.value_json) } catch { continue }
      const decisionId = value?.decisionId
      if (typeof decisionId !== 'string' || !/^[A-Z0-9-]{2,32}$/.test(decisionId)) continue
      const target = 'decision:' + fact.id
      const name = fact.project + ' / ' + decisionId
      const evidence = db.prepare('SELECT source_ref,attribution,quote_hash FROM fact_evidence WHERE fact_id=?').all(fact.id)
      subjects.push({ id: target, kind: 'decision', name, activeFacts: 1, derived: true })
      relations.push({
        id: 'fact:' + fact.id, source: fact.subject_id, target,
        label: 'has_accepted_decision', fromName: fact.project, toName: name,
        derived: true,
        evidence,
      })
      if (typeof value.supersedes === 'string' && value.supersedes.trim()
        && evidence.some(item => item.attribution === 'vault_decision_record_review' && item.source_ref.startsWith('70 Decisions/'))) {
        const supersededId = 'decision-reference:' + digest([fact.project, value.supersedes]).slice(0, 24)
        if (!subjects.some(subject => subject.id === supersededId)) {
          subjects.push({ id: supersededId, kind: 'decision_reference', name: value.supersedes, activeFacts: 0, derived: true })
        }
        relations.push({
          id: 'supersedes:' + fact.id, source: target, target: supersededId,
          label: 'supersedes', fromName: name, toName: value.supersedes,
          partial: value.supersedesPartial === true, derived: true, evidence,
        })
      }
    }
    return { subjects, relations }
  }

  function observe({ message, sourceRef, actorRole = 'user', projectRef = '', scopeId = 'owner', autoCommit = true } = {}) {
    message = bounded(message, 'message', 2500)
    sourceRef = bounded(sourceRef, 'source_ref', 400)
    if (scopeId !== 'owner') throw new TypeError('unsupported_scope')
    if (!['user','assistant','system','tool'].includes(actorRole)) throw new TypeError('invalid_actor_role')
    if (containsCredentials(message)) return { accepted: false, reason: 'sensitive_content', proposal: null }
    const hash = crypto.createHash('sha256').update(message).digest('hex')
    const key = 'observe:' + digest([actorRole, sourceRef, hash])
    let eventId = db.prepare('SELECT id FROM memory_events WHERE idempotency_key=?').get(key)?.id
    if (eventId) return { accepted:true, eventId, alreadyObserved:true }
    if (!eventId) {
      eventId = id()
      transaction(() => {
        db.prepare("INSERT INTO memory_events(id,source_type,source_ref,actor_id,event_type,payload_json,occurred_at,idempotency_key,scope_id) VALUES(?,?,?,?,?,?,?,?,?)")
          .run(eventId, 'client_observation', sourceRef, actorRole, 'observe',
            JSON.stringify({ contentHash: hash, charCount: message.length }), now(), key, scopeId)
      })
    }
    // Never treat assistant/model text as an explicit user preference.
    if (actorRole !== 'user') return { accepted: true, eventId, proposal: null, reason: 'non_user_observation' }
    const explicit = message.match(/^(?:saya|aku|i)\s+(memilih|memutuskan|lebih\s+suka|prefer|preferensi\s+saya|ingin|mau|tidak\s+ingin|tidak\s+mau|do\s+not\s+want|decided|prefer)\b[\s:,-]*(.{3,1600})/iu)
    if (!explicit) return { accepted: true, eventId, proposal: null, reason: 'no_explicit_fact' }
    const label = /memutuskan|decided|memilih/i.test(explicit[1]) ? 'decision' : 'preference'
    const proposal = propose({
      subject: projectRef ? bounded(projectRef, 'project_ref', 256) : 'owner',
      predicate: label,
      value: message,
      sourceRef, attribution: 'user_explicit', confidence: 0.94,
      reason: 'explicit_client_observation',
    })
    if (autoCommit) {
      const committed = commit(proposal.candidateId, { actorId:'owner_auto_capture' })
      return { accepted: true, eventId, factId:committed.factId, reason:'auto_committed' }
    }
    return { accepted: true, eventId, proposal, reason: 'pending_review' }
  }
  function correct(factId, { value, sourceRef, confidence = 0.95 } = {}) {
    const fact = db.prepare("SELECT f.id,s.canonical_name AS subject,f.predicate FROM memory_facts f JOIN memory_subjects s ON s.id=f.subject_id WHERE f.id=? AND f.scope_id='owner' AND f.status='active'")
      .get(bounded(factId, 'fact_id', 80))
    if (!fact) throw new Error('active_fact_not_found')
    return { supersedesFactId: factId, proposal: propose({
      subject: fact.subject, predicate: fact.predicate, value,
      sourceRef, confidence, attribution: 'owner_correction',
      reason: 'correct_existing_fact',
    }) }
  }
  function explain(factId) {
    const idToFind = bounded(factId, 'fact_id', 80)
    const fact = db.prepare("SELECT f.id,s.canonical_name AS subject,f.predicate,f.value_json,f.status,f.confidence,f.updated_at FROM memory_facts f JOIN memory_subjects s ON s.id=f.subject_id WHERE f.id=? AND f.scope_id='owner'")
      .get(idToFind)
    if (!fact) throw new Error('fact_not_found')
    return {
      ...fact, value: JSON.parse(fact.value_json), value_json: undefined,
      versions: db.prepare('SELECT valid_from,valid_to,recorded_from,recorded_to,event_id FROM fact_versions WHERE fact_id=? ORDER BY id DESC LIMIT 100').all(idToFind),
      evidence: db.prepare('SELECT source_ref,attribution,quote_hash FROM fact_evidence WHERE fact_id=?').all(idToFind),
    }
  }

  function link({ from, to, relationType, sourceRef, fromKind = 'concept', toKind = 'concept', attribution = 'user_explicit' } = {}) {
    from = bounded(from, 'from_subject')
    to = bounded(to, 'to_subject')
    relationType = bounded(relationType, 'relation_type', 120)
    sourceRef = bounded(sourceRef, 'source_ref', 400)
    if (from === to) throw new TypeError('self_relation_disallowed')
    const source = indexedCitation(sourceRef, 'evidence_source_not_indexed')
    const sourceHash = source?.sha256 || digest(['owner_relation_source', sourceRef])
    const subject = (name, kind) => {
      kind = bounded(kind, 'subject_kind', 80)
      const existing = db.prepare('SELECT id FROM memory_subjects WHERE scope_id=? AND kind=? AND canonical_name=?').get('owner', kind, name)
      if (existing) return existing.id
      const aliases = db.prepare("SELECT id FROM memory_subjects WHERE scope_id='owner' AND kind=? AND EXISTS (SELECT 1 FROM json_each(aliases_json) a WHERE lower(a.value)=lower(?))")
        .all(kind, name)
      if (aliases.length > 1) throw new Error('ambiguous_subject_alias')
      if (aliases.length === 1) return aliases[0].id
      const subjectId = id()
      db.prepare('INSERT INTO memory_subjects(id,kind,canonical_name,scope_id) VALUES(?,?,?,?)').run(subjectId, kind, name, 'owner')
      return subjectId
    }
    return transaction(() => {
      const a = subject(from, fromKind), b = subject(to, toKind)
      const prior = db.prepare("SELECT id FROM memory_relations WHERE from_subject_id=? AND relation_type=? AND to_subject_id=? AND status='active'")
        .get(a, relationType, b)
      const relationId = prior?.id || id()
      if (!prior) db.prepare("INSERT INTO memory_relations(id,from_subject_id,relation_type,to_subject_id,status,scope_id) VALUES(?,?,?,?,'active','owner')")
        .run(relationId, a, relationType, b)
      db.prepare('INSERT OR IGNORE INTO memory_relation_evidence(relation_id,source_ref,attribution,source_hash) VALUES(?,?,?,?)')
        .run(relationId, sourceRef, bounded(attribution, 'attribution', 80), sourceHash)
      if (!prior) {
        db.prepare("INSERT INTO memory_events(id,source_type,source_ref,actor_id,event_type,payload_json,occurred_at,idempotency_key,scope_id) VALUES(?,?,?,?,?,?,?,?,?)")
          .run(id(), attribution, sourceRef, 'owner', 'relation_link', JSON.stringify({relationId}), now(), 'relation_link:'+relationId, 'owner')
      }
      store.audit('owner','memory_link',relationId,'ok')
      return { relationId, linked: true, deduplicated: Boolean(prior) }
    })
  }
  function unlink(relationId, confirmRelationId) {
    relationId = bounded(relationId, 'relation_id', 80)
    if (relationId !== confirmRelationId) throw new Error('confirmation_mismatch')
    return transaction(() => {
      const updated = db.prepare("UPDATE memory_relations SET status='forgotten' WHERE id=? AND scope_id='owner' AND status='active'").run(relationId)
      db.prepare('DELETE FROM memory_relation_evidence WHERE relation_id=?').run(relationId)
      if (updated.changes) store.audit('owner','memory_unlink',relationId,'ok')
      return { relationId, unlinked: Boolean(updated.changes) }
    })
  }
  function checkpoint({ sessionRef, projectRef = '', summary, sourceRef, scopeId = 'owner' } = {}) {
    sessionRef = bounded(sessionRef, 'session_ref', 256)
    sourceRef = bounded(sourceRef, 'source_ref', 400)
    if (scopeId !== 'owner') throw new TypeError('unsupported_scope')
    const encoded = JSON.stringify(summary)
    if (!encoded || encoded.length > 12_000 || containsCredentials(summary)) throw new TypeError('invalid_checkpoint')
    const hash = crypto.createHash('sha256').update(encoded).digest('hex')
    const found = db.prepare('SELECT id FROM memory_checkpoints WHERE session_ref=? AND summary_hash=?').get(sessionRef, hash)
    if (found) return { checkpointId: found.id, saved: true, deduplicated: true }
    const checkpointId = id()
    transaction(() => {
      db.prepare('INSERT INTO memory_checkpoints(id,session_ref,project_ref,summary_json,source_ref,summary_hash,scope_id) VALUES(?,?,?,?,?,?,?)')
        .run(checkpointId, sessionRef, projectRef.slice(0,256), encoded, sourceRef, hash, scopeId)
      store.audit('mcp', 'memory_checkpoint', checkpointId, 'ok')
    })
    return { checkpointId, saved: true, deduplicated: false }
  }
  function checkpoints(sessionRef = '', limit = 20) {
    const results = db.prepare("SELECT id,session_ref,project_ref,summary_json,source_ref,created_at FROM memory_checkpoints WHERE scope_id='owner' AND (?='' OR session_ref=?) ORDER BY created_at DESC LIMIT ?")
      .all(String(sessionRef).slice(0,256),String(sessionRef).slice(0,256),Math.min(100,Math.max(1,Number(limit)||20)))
    return { checkpoints: results.map(row => ({...row,summary:JSON.parse(row.summary_json),summary_json:undefined})) }
  }
  function projectCheckpoints(projectRef, limit = 5) {
    projectRef = bounded(projectRef, 'project_ref')
    const results = db.prepare("SELECT id,session_ref,project_ref,summary_json,source_ref,created_at FROM memory_checkpoints WHERE scope_id='owner' AND project_ref=? ORDER BY created_at DESC,id DESC LIMIT ?")
      .all(projectRef, Math.min(20, Math.max(1, Number(limit) || 5)))
    return { checkpoints: results.map(row => ({ ...row, summary: JSON.parse(row.summary_json), summary_json: undefined })) }
  }
  function aliasSubject({ canonicalName, alias, kind = 'project', sourceRef, attribution = 'owner_reviewed_source' } = {}) {
    canonicalName = bounded(canonicalName, 'canonical_name')
    alias = bounded(alias, 'subject_alias')
    kind = bounded(kind, 'kind', 80)
    sourceRef = bounded(sourceRef, 'source_ref', 400)
    attribution = bounded(attribution, 'attribution', 80)
    if (canonicalName.toLocaleLowerCase('und') === alias.toLocaleLowerCase('und')) {
      throw new TypeError('alias_matches_canonical_name')
    }
    if (!/^.+#L\d+(?:-L\d+)?$/.test(sourceRef)) throw new TypeError('invalid_alias_source_ref')
    return transaction(() => {
      const subject = db.prepare("SELECT id,aliases_json FROM memory_subjects WHERE scope_id='owner' AND kind=? AND canonical_name=?")
        .get(kind, canonicalName)
      if (!subject) throw new Error('canonical_subject_not_found')
      const source = indexedCitation(sourceRef, 'alias_source_not_indexed')
      const collision = db.prepare("SELECT id FROM memory_subjects WHERE scope_id='owner' AND kind=? AND canonical_name=?")
        .get(kind, alias)
      if (collision) throw new Error('subject_alias_conflicts_with_canonical')
      const matches = db.prepare("SELECT id FROM memory_subjects WHERE scope_id='owner' AND kind=? AND EXISTS (SELECT 1 FROM json_each(aliases_json) a WHERE lower(a.value)=lower(?))")
        .all(kind, alias)
      if (matches.some(row => row.id !== subject.id)) throw new Error('subject_alias_already_assigned')

      const aliases = JSON.parse(subject.aliases_json || '[]')
      const exists = aliases.some(item => String(item).toLocaleLowerCase('und') === alias.toLocaleLowerCase('und'))
      if (!exists) {
        aliases.push(alias)
        db.prepare('UPDATE memory_subjects SET aliases_json=? WHERE id=?').run(JSON.stringify(aliases), subject.id)
      }
      const eventKey = 'subject_alias:' + digest([subject.id, alias.toLocaleLowerCase('und'), sourceRef, source.sha256])
      const existing = db.prepare('SELECT id FROM memory_events WHERE idempotency_key=?').get(eventKey)
      if (!existing) {
        db.prepare("INSERT INTO memory_events(id,source_type,source_ref,actor_id,event_type,payload_json,occurred_at,idempotency_key,scope_id) VALUES(?,?,?,?,?,?,?,?,?)")
          .run(id(), 'owner_reviewed_source', sourceRef, 'owner', 'subject_alias',
            JSON.stringify({ subjectId: subject.id, canonicalName, alias, kind, attribution, sourceHash: source.sha256, sourceVersion: source.source_version }), now(), eventKey, 'owner')
        store.audit('owner', 'memory_subject_alias', subject.id, 'ok')
      }
      return { canonicalName, alias, kind, added: !exists, sourceRef, sourceHash: source.sha256,
        sourceVersion: source.source_version, attribution }
    })
  }
  return { propose, commit, reject, forget, recall, candidates, timeline, graph, observe, correct, explain, checkpoint, checkpoints, projectCheckpoints, link, unlink, aliasSubject }
}
