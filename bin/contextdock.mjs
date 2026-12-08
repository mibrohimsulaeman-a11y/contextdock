#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { createConnection } from 'node:net'
import { pathToFileURL } from 'node:url'
import { parseArgs, port, dataDir, nodeSupported, funnelPlan, inspectFunnelRoute, funnelEnabled, shellQuote } from '../scripts/setup-lib.mjs'

const HELP = 'ContextDock — your context, on your computer\n\n' +
  '  contextdock start       Start the local dashboard and MCP endpoint (default)\n' +
  '  contextdock init        Create a private local configuration\n' +
  '  contextdock doctor      Check runtime, local listeners, and Tailscale\n' +
  '  contextdock tailscale   Preview a Tailscale Funnel connection\n' +
  '  contextdock service install|start|stop|status|uninstall\n' +
  '                          Manage startup when your OS user logs in\n\n' +
  'Options:\n' +
  '  --data-dir PATH         Separate local storage directory\n' +
  '  --dashboard-port PORT   Local dashboard port (default: 43150)\n' +
  '  --mcp-port PORT         Local MCP port (default: 43151)\n' +
  '  --https-port PORT       Funnel port: 443, 8443, or 10000 (default: 8443)\n' +
  '  --apply                 Apply the displayed Funnel plan\n' +
  '  --json                  Machine-readable doctor or service result\n' +
  '  --help                  Show this help\n\n' +
  'From a checkout: node bin/contextdock.mjs <command> [options]\n'

function tailscaleJson(args) {
  try {
    const result = execFileSync('tailscale', args, {
      encoding: 'utf8', timeout: 15000, maxBuffer: 2 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    })
    return JSON.parse(result)
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('Install Tailscale from https://tailscale.com/download and sign in to your own account.')
    throw new Error('Could not read Tailscale state. Check that Tailscale is running and your OS user has access. ' + String(error.stderr || error.message).slice(0, 600))
  }
}

function listening(portNumber) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port: portNumber })
    socket.setTimeout(1000)
    const finish = value => { socket.destroy(); resolve(value) }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
}

async function requireHealth(origin, role, instanceId) {
  try {
    const response = await fetch(origin + '/health', { signal: AbortSignal.timeout(3000) })
    const body = await response.json()
    if (!response.ok || body.app !== 'contextdock' || body.role !== role || body.ok !== true || !instanceId || body.instanceId !== instanceId) throw new Error('not_contextdock')
  } catch {
    throw new Error('No healthy ContextDock ' + role + ' listener at ' + origin + '. Start the correct instance before configuring Funnel.')
  }
}

async function setPublicUrl(config, publicUrl, saveConfig) {
  const origin = 'http://127.0.0.1:' + config.dashboardPort
  if (await listening(config.dashboardPort)) {
    await requireHealth(origin, 'dashboard', config.instanceId)
    let response
    try {
      response = await fetch(origin + '/api/settings', {
        method: 'PUT',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ publicUrl }),
        signal: AbortSignal.timeout(5000),
      })
    } catch {
      throw new Error('The dashboard is listening but settings could not be updated. Keep ContextDock running and retry; no Funnel route was changed.')
    }
    if (!response.ok) throw new Error('The dashboard refused the public URL (HTTP ' + response.status + '). No Funnel route was changed.')
  } else {
    config.publicUrl = publicUrl
    await saveConfig(config)
  }
}

export async function main(args = process.argv.slice(2)) {
  const { command, action, options } = parseArgs(args)
  if (options.help || command === 'help') { console.log(HELP); return }
  if (!['start', 'init', 'doctor', 'tailscale', 'service'].includes(command)) throw new Error('Unknown command: ' + command + '. Use --help.')
  if (!nodeSupported()) throw new Error('ContextDock needs Node.js 22.13 or newer. Install a current Node.js LTS release.')
  if (options.apply && command !== 'tailscale') throw new Error('--apply is only valid for tailscale')
  if (options.json && !['doctor', 'service'].includes(command)) throw new Error('--json is only valid for doctor or service')
  if (options['https-port'] && command !== 'tailscale') throw new Error('--https-port is only valid for tailscale')
  const { loadConfig, saveConfig, defaultDataDir } = await import('../src/config.mjs')
  const chosenDir = options['data-dir'] ? dataDir(options['data-dir']) : defaultDataDir()
  const config = await loadConfig({ dataDir: chosenDir, create: command === 'start' || command === 'init' })
  if (command === 'service') {
    if (options['dashboard-port'] || options['mcp-port']) throw new Error('Stop the owned service, then set ports with init before starting it again.')
    const { service } = await import('../scripts/autostart.mjs')
    const result = await service(action, { dataDir: chosenDir, config })
    if (options.json) console.log(JSON.stringify(result, null, 2))
    else {
      console.log('Autostart: ' + (result.installed ? (result.enabled ? 'enabled at user login' : 'installed, disabled') : 'not installed'))
      console.log('Managed app: ' + (result.healthy ? 'running and healthy' : result.running ? 'running, health check failed' : 'stopped'))
      if (result.serviceId) console.log('Service: ' + result.serviceId + ' (' + result.manager + ')')
      if (result.dashboardUrl) console.log('Dashboard: ' + result.dashboardUrl)
      console.log('Data directory: ' + result.dataDir)
      if (action === 'uninstall') console.log('Autostart removed. Your configuration and contexts were kept.')
      if (action === 'stop' && result.installed) console.log('Stopped for this session. Autostart remains enabled for your next login.')
    }
    return result
  }
  if (command === 'doctor') {
    let ts
    try {
      const status = tailscaleJson(['status', '--json'])
      ts = { available: true, signedIn: status.BackendState === 'Running', dnsName: String(status.Self?.DNSName || '').replace(/\.$/, '') }
    } catch (error) { ts = { available: false, message: error.message } }
    const checks = {
      node: process.versions.node, nodeSupported: nodeSupported(), dataDir: chosenDir,
      configured: Boolean(config),
      dashboardListening: config ? await listening(config.dashboardPort) : false,
      mcpListening: config ? await listening(config.mcpPort) : false,
      contextCount: config?.contexts?.length || 0,
      embeddingProvider: config?.embedding?.provider || 'none',
      publicUrlConfigured: Boolean(config?.publicUrl), tailscale: ts,
    }
    if (options.json) console.log(JSON.stringify(checks, null, 2))
    else {
      console.log('Node.js: ' + checks.node + ' (supported)')
      console.log('Data directory: ' + chosenDir)
      console.log('Configuration: ' + (checks.configured ? 'ready' : 'not created — run contextdock init'))
      console.log('Dashboard: ' + (checks.dashboardListening ? 'listening' : 'not running'))
      console.log('MCP: ' + (checks.mcpListening ? 'listening' : 'not running'))
      console.log('Contexts: ' + checks.contextCount + '; embedding: ' + checks.embeddingProvider)
      console.log('Tailscale: ' + (ts.signedIn ? 'signed in' : ts.message || 'sign-in required'))
      console.log('A listening port is a connectivity check; use the dashboard connection check to verify the application.')
    }
    return checks
  }
  if (!config) throw new Error('Run contextdock init first, then configure Tailscale.')
  if (options['dashboard-port'] || options['mcp-port']) {
    if (!['start', 'init'].includes(command)) throw new Error('Set local ports with init or start before configuring Tailscale')
    const dashboardPort = port(options['dashboard-port'], config.dashboardPort)
    const mcpPort = port(options['mcp-port'], config.mcpPort)
    if (dashboardPort === mcpPort) throw new Error('Dashboard and MCP ports must be different')
    const { assertPortsCanChange } = await import('../scripts/autostart.mjs')
    await assertPortsCanChange(config, dashboardPort, mcpPort)
    config.dashboardPort = dashboardPort
    config.mcpPort = mcpPort
    await saveConfig(config)
  }
  if (command === 'init') {
    console.log('ContextDock is ready at ' + chosenDir)
    console.log('Start' + (process.platform === 'win32' ? ' (PowerShell)' : '') + ': node bin/contextdock.mjs start' + (options['data-dir'] ? ' --data-dir ' + shellQuote(chosenDir) : ''))
    console.log('Dashboard: http://127.0.0.1:' + config.dashboardPort)
    console.log('Choose a new context or an existing notes folder in the dashboard.')
    return
  }
  if (command === 'start') {
    const { startServer } = await import('../src/server.mjs')
    const server = await startServer({ dataDir: chosenDir, dashboardPort: config.dashboardPort, mcpPort: config.mcpPort })
    console.log('ContextDock dashboard: http://127.0.0.1:' + config.dashboardPort)
    console.log('Data stays in: ' + chosenDir)
    console.log('Press Ctrl+C to stop.')
    let closing = false
    const close = async () => {
      if (closing) return
      closing = true
      await server.close()
    }
    process.once('SIGINT', () => close().catch(error => { console.error(error.message); process.exitCode = 1 }))
    process.once('SIGTERM', () => close().catch(error => { console.error(error.message); process.exitCode = 1 }))
    return server
  }
  const status = tailscaleJson(['status', '--json'])
  const existing = tailscaleJson(['serve', 'status', '--json'])
  const plan = funnelPlan(status, existing, config, Number(options['https-port'] || 8443))
  console.log('Public HTTPS origin: ' + plan.publicUrl)
  console.log('Forwarded endpoint: ' + plan.target + ' (MCP and OAuth only)')
  console.log('Local dashboard: http://127.0.0.1:' + config.dashboardPort)
  console.log('Command: tailscale ' + plan.args.join(' '))
  if (!options.apply) {
    console.log('Preview only. Run this command again with --apply to enable this route.')
    return plan
  }
  await requireHealth(plan.target, 'mcp', config.instanceId)
  await setPublicUrl(config, plan.publicUrl, saveConfig)
  const result = spawnSync('tailscale', plan.args, { stdio: 'inherit', windowsHide: true, timeout: 45000 })
  if (result.error || result.status !== 0) {
    throw new Error('Tailscale did not confirm this route. Follow its displayed login/HTTPS/policy instructions, then retry. No existing route was reset.')
  }
  const after = tailscaleJson(['serve', 'status', '--json'])
  const route = inspectFunnelRoute(after, plan.httpsPort, plan.target)
  if (!route.owned || !funnelEnabled(after, new URL(plan.publicUrl).hostname, plan.httpsPort)) throw new Error('Tailscale returned success, but the expected route was not found. Run tailscale serve status to inspect it.')
  console.log('Funnel route verified. Open Connections in the dashboard and copy the URL for the context you want to share.')
  console.log('Turn this route off: tailscale ' + plan.stopArgs.join(' '))
  return plan
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch(error => { console.error('ContextDock: ' + error.message); process.exitCode = 1 })
}
