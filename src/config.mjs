import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'

export const VERSION = '0.1.0'
export const DEFAULT_PORTS = Object.freeze({ dashboard: 43150, mcp: 43151 })
export const EMBEDDING_DEFAULTS = Object.freeze({
  none: { provider: 'none', baseUrl: '', model: '', dimensions: 0 },
  ollama: { provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'nomic-embed-text', dimensions: 768 },
  openai: { provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'text-embedding-3-small', dimensions: 1536 },
  nvidia: { provider: 'nvidia', baseUrl: 'https://integrate.api.nvidia.com/v1', model: 'nvidia/nemotron-3.5-embed-8b', dimensions: 4096 },
})
export function defaultDataDir() {
  if (process.env.CONTEXTDOCK_DATA_DIR) return path.resolve(process.env.CONTEXTDOCK_DATA_DIR)
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ContextDock')
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Application Support', 'ContextDock')
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'contextdock')
}
function atomicWrite(filename, content) {
  const temp = filename + '.' + crypto.randomBytes(6).toString('hex') + '.tmp'
  const fd = fs.openSync(temp, 'wx', 0o600)
  try { fs.writeFileSync(fd, content); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  try { fs.renameSync(temp, filename); fs.chmodSync(filename, 0o600) } catch (error) { fs.rmSync(temp, { force: true }); throw error }
}
export function validatePublicUrl(input) {
  if (!input) return ''
  let url
  try { url = new URL(String(input)) } catch { throw new Error('public_url_invalid') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/')) throw new Error('public_url_must_be_https_origin')
  return url.origin
}
export function validateEmbedding(input = {}, previous = EMBEDDING_DEFAULTS.none) {
  const provider = input.provider ?? previous.provider ?? 'none'
  if (!Object.hasOwn(EMBEDDING_DEFAULTS, provider)) throw new Error('embedding_provider_invalid')
  const defaults = EMBEDDING_DEFAULTS[provider]
  const base = provider === previous.provider ? previous : defaults
  const next = { ...defaults, ...base, ...input, provider }
  if (provider === 'none') return { ...EMBEDDING_DEFAULTS.none, apiKey: '' }
  let url
  try { url = new URL(next.baseUrl) } catch { throw new Error('embedding_endpoint_invalid') }
  const loopback = ['localhost', '127.0.0.1', '[::1]', '::1'].includes(url.hostname)
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || (url.protocol !== 'https:' && !loopback)) throw new Error('embedding_endpoint_requires_https_or_loopback')
  next.baseUrl = url.href.replace(/\/$/, '')
  next.model = String(next.model || '').trim()
  next.dimensions = Number(next.dimensions)
  if (!next.model || next.model.length > 200 || !Number.isInteger(next.dimensions) || next.dimensions < 1 || next.dimensions > 16384) throw new Error('embedding_model_dimensions_invalid')
  let sameOrigin = false
  try { sameOrigin = new URL(previous.baseUrl).origin === url.origin } catch {}
  if ((provider !== previous.provider || !sameOrigin) && !Object.hasOwn(input, 'apiKey')) next.apiKey = ''
  next.apiKey = String(next.apiKey || '').trim()
  if (next.apiKey.length > 4096) throw new Error('embedding_key_invalid')
  return next
}
export function loadConfig({ dataDir = defaultDataDir(), create = true } = {}) {
  dataDir = path.resolve(dataDir)
  const file = path.join(dataDir, 'config.json')
  if (!fs.existsSync(file)) {
    if (!create) return null
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 })
    const config = { version: 1, instanceId: crypto.randomBytes(16).toString('hex'), dataDir, vaultsDir: path.join(dataDir, 'vaults'), contexts: [], embedding: { ...EMBEDDING_DEFAULTS.none, apiKey: '' }, publicUrl: '', dashboardPort: DEFAULT_PORTS.dashboard, mcpPort: DEFAULT_PORTS.mcp, token: crypto.randomBytes(32).toString('base64url'), oauthPassword: crypto.randomBytes(18).toString('base64url') }
    saveConfig(config)
    return config
  }
  const info = fs.lstatSync(file)
  if (info.isSymbolicLink() || !info.isFile() || info.size > 1024 * 1024) throw new Error('config_file_invalid')
  const value = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (value.version !== 1 || !/^[a-f0-9]{32}$/.test(value.instanceId || '') || !Array.isArray(value.contexts) || !value.token || !value.oauthPassword) throw new Error('config_invalid')
  const config = { ...value, dataDir, vaultsDir: path.join(dataDir, 'vaults'), embedding: validateEmbedding(value.embedding), publicUrl: validatePublicUrl(value.publicUrl) }
  for (const key of ['dashboardPort', 'mcpPort']) {
    if (!Number.isInteger(config[key]) || config[key] < 1024 || config[key] > 65535) throw new Error('config_port_invalid')
  }
  if (config.dashboardPort === config.mcpPort) throw new Error('config_ports_conflict')
  return config
}
export function saveConfig(config) {
  fs.mkdirSync(config.dataDir, { recursive: true, mode: 0o700 })
  atomicWrite(path.join(config.dataDir, 'config.json'), JSON.stringify(config, null, 2) + '\n')
  return config
}
export function safeSettings(config) {
  const { apiKey, ...embedding } = config.embedding
  return { embedding: { ...embedding, apiKeyConfigured: Boolean(apiKey) }, publicUrl: config.publicUrl }
}
export function validateContextDirectory(config, input, { managed = false } = {}) {
  const candidate = path.resolve(input)
  const home = path.resolve(os.homedir())
  const data = path.resolve(config.dataDir)
  const inPath = (a, b) => a === b || a.startsWith(b + path.sep)
  if (candidate === path.parse(candidate).root || candidate === home || (!managed && (inPath(candidate, data) || inPath(data, candidate)))) throw new Error('choose_specific_context_folder')
  const parts = candidate.split(path.sep).filter(Boolean)
  if (!managed && parts.some(p => ['.git', '.config', '.ssh', '.aws', '.gnupg', '.kube', '.obsidian', '.cache', '.local', 'node_modules', 'proc', 'sys', 'dev', 'etc'].includes(p))) throw new Error('context_folder_not_allowed')
  let cursor = path.parse(candidate).root
  for (const part of parts) {
    cursor = path.join(cursor, part)
    if (fs.existsSync(cursor) && fs.lstatSync(cursor).isSymbolicLink()) throw new Error('context_symlink_not_allowed')
  }
  if (!fs.existsSync(candidate)) fs.mkdirSync(candidate, { recursive: true, mode: 0o700 })
  if (!fs.statSync(candidate).isDirectory()) throw new Error('context_folder_required')
  for (const context of config.contexts) if (inPath(candidate, context.path) || inPath(context.path, candidate)) throw new Error('context_folders_overlap')
  return fs.realpathSync(candidate)
}
