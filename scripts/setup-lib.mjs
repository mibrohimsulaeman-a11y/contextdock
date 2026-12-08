import path from 'node:path'
import os from 'node:os'

export const FUNNEL_PORTS = [443, 8443, 10000]

export function nodeSupported(version = process.versions.node) {
  const [major, minor] = String(version).split('.').map(Number)
  return major > 22 || (major === 22 && minor >= 13)
}

export function parseArgs(args) {
  const positionals = []
  const options = {}
  const values = new Set(['data-dir', 'dashboard-port', 'mcp-port', 'https-port'])
  const flags = new Set(['help', 'apply', 'json'])
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]
    if (arg === '-h') { options.help = true; continue }
    if (!arg.startsWith('--')) { positionals.push(arg); continue }
    const match = /^--([^=]+)(?:=(.*))?$/.exec(arg)
    const key = match[1]
    if (flags.has(key)) {
      if (match[2] !== undefined) throw new Error('--' + key + ' does not take a value')
      options[key] = true
    } else if (values.has(key)) {
      const value = match[2] ?? args[++i]
      if (!value || value.startsWith('--')) throw new Error('Missing value for --' + key)
      options[key] = value
    } else {
      throw new Error('Unknown option: --' + key)
    }
  }
  if (positionals.length > (positionals[0] === 'service' ? 2 : 1)) throw new Error('Expected one command; use --help')
  if (positionals[0] === 'service') return { command: 'service', action: positionals[1], options }
  return { command: positionals[0] || 'start', options }
}

export function shellQuote(value, platform = process.platform) {
  const text = String(value)
  return "'" + text.replace(/'/g, platform === 'win32' ? "''" : "'\"'\"'") + "'"
}

export function port(value, fallback) {
  const number = value === undefined ? fallback : Number(value)
  if (!Number.isInteger(number) || number < 1024 || number > 65535) {
    throw new Error('Local ports must be integers from 1024 to 65535')
  }
  return number
}

export function dataDir(value, env = process.env, home = os.homedir()) {
  const chosen = value || env.CONTEXTDOCK_DATA_DIR || path.join(home, '.local', 'share', 'contextdock')
  return path.resolve(chosen)
}

const canonicalProxy = value => String(value || '').replace(/\/$/, '')

export function inspectFunnelRoute(config, httpsPort, target) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('Tailscale returned an invalid Serve configuration')
  }
  const web = []
  const tcp = []
  const visit = obj => {
    if (!obj || typeof obj !== 'object') return
    if (obj.TCP && Object.hasOwn(obj.TCP, String(httpsPort))) tcp.push(obj.TCP[String(httpsPort)])
    if (obj.Web && typeof obj.Web === 'object') {
      for (const [address, entry] of Object.entries(obj.Web)) {
        if (address.endsWith(':' + httpsPort)) web.push(entry)
      }
    }
    for (const [key, value] of Object.entries(obj)) {
      if (key !== 'TCP' && key !== 'Web' && value && typeof value === 'object') visit(value)
    }
  }
  visit(config)
  if (!web.length && !tcp.length) return { occupied: false, owned: false }
  const onlyHttps = tcp.every(entry => entry && entry.HTTPS === true && Object.keys(entry).every(key => key === 'HTTPS'))
  const onlyTarget = web.length > 0 && web.every(entry => {
    const handlers = entry?.Handlers
    return handlers && Object.keys(handlers).length === 1 && handlers['/'] &&
      Object.keys(handlers['/']).length === 1 &&
      canonicalProxy(handlers['/'].Proxy) === canonicalProxy(target)
  })
  if (!onlyHttps || !onlyTarget) {
    return { occupied: true, owned: false, reason: 'HTTPS port ' + httpsPort + ' already serves another route. Choose a free port with --https-port; existing routes were left unchanged.' }
  }
  return { occupied: true, owned: true }
}

export function funnelPlan(status, serveConfig, config, httpsPort = 8443) {
  if (!FUNNEL_PORTS.includes(Number(httpsPort))) throw new Error('Funnel HTTPS port must be 443, 8443, or 10000')
  if (status?.BackendState !== 'Running') throw new Error('Sign in to your own Tailscale account first, then run this command again.')
  const hostname = String(status?.Self?.DNSName || '').replace(/\.$/, '').toLowerCase()
  if (!/^[a-z0-9][a-z0-9.-]*\.ts\.net$/.test(hostname)) throw new Error('Tailscale MagicDNS hostname is unavailable. Enable MagicDNS and HTTPS for your tailnet.')
  const mcpPort = port(config.mcpPort, 43151)
  const dashboardPort = port(config.dashboardPort, 43150)
  if (mcpPort === dashboardPort) throw new Error('MCP and dashboard ports must be different')
  const target = 'http://127.0.0.1:' + mcpPort
  const route = inspectFunnelRoute(serveConfig, httpsPort, target)
  if (route.occupied && !route.owned) throw new Error(route.reason)
  const publicUrl = 'https://' + hostname + (Number(httpsPort) === 443 ? '' : ':' + httpsPort)
  return {
    publicUrl, target, httpsPort: Number(httpsPort), alreadyConfigured: route.owned,
    args: ['funnel', '--bg', '--https=' + httpsPort, target],
    stopArgs: ['funnel', '--https=' + httpsPort, 'off'],
  }
}

export function funnelEnabled(config, hostname, httpsPort) {
  const key = hostname + ':' + httpsPort
  let found = false
  const visit = obj => {
    if (!obj || typeof obj !== 'object') return
    if (obj.AllowFunnel?.[key] === true) found = true
    for (const value of Object.values(obj)) {
      if (value && typeof value === 'object') visit(value)
    }
  }
  visit(config)
  return found
}
