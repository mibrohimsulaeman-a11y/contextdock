// One-call session entry point: identify a project only from explicit project
// names present in the user's message, then hydrate its reviewed context.
const normalized = value => String(value).normalize('NFKC').toLocaleLowerCase('und')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const includesPhrase = (message, phrase) => (' ' + message + ' ').includes(' ' + phrase + ' ')

export function createMemoryBootstrap({ store, hydrate }) {
  if (!store?.db || typeof hydrate !== 'function') throw new TypeError('memory_bootstrap_dependencies_missing')
  return async function bootstrap({ message, projectRef = '', maxChars = 12000, semantic = true } = {}) {
    if (typeof message !== 'string' || !message.trim() || message.length > 500) {
      throw new TypeError('invalid_bootstrap_message')
    }
    if (typeof projectRef !== 'string' || projectRef.length > 256) throw new TypeError('invalid_project_ref')
    const all = store.db.prepare(
      "SELECT project_ref,COUNT(*) AS checkpoint_count,MAX(created_at) AS last_seen FROM memory_checkpoints WHERE scope_id='owner' AND project_ref IS NOT NULL AND project_ref!='' GROUP BY project_ref ORDER BY last_seen DESC"
    ).all()
    // A project can have accepted decisions without any session checkpoint yet.
    // Recognize only explicitly typed, active project subjects; concept names
    // and extracted document titles must not create accidental project matches.
    const activeProjects = store.db.prepare(
      "SELECT DISTINCT s.canonical_name FROM memory_subjects s JOIN memory_facts f ON f.subject_id=s.id WHERE s.scope_id='owner' AND s.kind='project' AND f.status='active'"
    ).all()
    const known = new Set(all.map(row => normalized(row.project_ref)))
    const aliasOwners = new Map()
    for (const subject of activeProjects) {
      const record = store.db.prepare("SELECT aliases_json FROM memory_subjects WHERE scope_id='owner' AND kind='project' AND canonical_name=?")
        .get(subject.canonical_name)
      for (const alias of JSON.parse(record?.aliases_json || '[]')) {
        const key = normalized(alias)
        const owners = aliasOwners.get(key) || new Set()
        owners.add(normalized(subject.canonical_name))
        aliasOwners.set(key, owners)
      }
    }
    for (const [alias, owners] of aliasOwners) {
      if (owners.size !== 1 || known.has(alias)) continue
      const owner = [...owners][0]
      const subject = activeProjects.find(item => normalized(item.canonical_name) === owner)
      all.push({ project_ref: subject.canonical_name, alias, checkpoint_count: 0, last_seen: '' })
      known.add(alias)
    }
    for (const subject of activeProjects) {
      if (known.has(normalized(subject.canonical_name))) continue
      all.push({ project_ref: subject.canonical_name, checkpoint_count: 0, last_seen: '' })
      known.add(normalized(subject.canonical_name))
    }
    let matched = projectRef.trim(), resolution = matched ? 'explicit' : 'no_project_match'
    let alternatives = []
    if (!matched) {
      const words = normalized(message)
      const matches = all.map(row => ({ ...row, phrase: normalized(row.alias || row.project_ref) }))
        .filter(row => row.phrase && includesPhrase(words, row.phrase))
        .sort((a, b) => b.phrase.length - a.phrase.length || b.checkpoint_count - a.checkpoint_count || a.project_ref.localeCompare(b.project_ref))
      if (matches.length) {
        // A parent project (AIMCP) is subsumed by a longer explicit project
        // mention (AIMCP Reboot), but two independent names are ambiguous.
        const mostSpecific = matches.filter(row => !matches.some(other =>
          other.phrase !== row.phrase && includesPhrase(other.phrase, row.phrase)))
        const distinct = [...new Set(mostSpecific.map(row => row.phrase))]
        if (distinct.length > 1) {
          resolution = 'ambiguous'
          alternatives = mostSpecific.slice(0, 8).map(row => row.project_ref)
        } else {
          matched = mostSpecific[0].project_ref
          resolution = 'matched'
        }
      }
    }
    if (!matched) return {
      resolution, projectRef: null, alternatives,
      context: null, instruction: 'Specify a projectRef to hydrate; unrelated projects are not merged automatically.',
    }
    const context = await hydrate({ projectRef: matched, goal: message.trim(), maxChars, semantic })
    return { resolution, projectRef: matched, context, alternatives: [] }
  }
}
