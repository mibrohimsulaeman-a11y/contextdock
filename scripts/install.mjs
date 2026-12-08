#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { nodeSupported, parseArgs, shellQuote, port, dataDir } from './setup-lib.mjs'

const args = process.argv.slice(2)
const autostart = args.includes('--autostart')
const setupArgs = args.filter(arg => arg !== '--autostart')
let options
try {
  const parsed = parseArgs(['init', ...setupArgs])
  options = parsed.options
  if (Object.keys(options).some(key => !['data-dir', 'dashboard-port', 'mcp-port', 'help'].includes(key))) throw new Error('Installer accepts --autostart, --data-dir, --dashboard-port, and --mcp-port.')
} catch (error) { console.error(error.message); process.exit(1) }
if (options.help) {
  console.log('Usage: node scripts/install.mjs [--autostart] [--data-dir PATH] [--dashboard-port PORT] [--mcp-port PORT]')
  console.log('--autostart registers startup at user login and starts the managed app immediately.')
  process.exit(0)
}
if (!nodeSupported()) {
  console.error('Install Node.js 22.13 or newer from https://nodejs.org/ before continuing.')
  process.exit(1)
}
try {
  const { loadConfig, defaultDataDir } = await import('../src/config.mjs')
  const chosenDir = options['data-dir'] ? dataDir(options['data-dir']) : defaultDataDir()
  const config = loadConfig({ dataDir: chosenDir, create: false })
  const dashboardPort = port(options['dashboard-port'], config?.dashboardPort || 43150)
  const mcpPort = port(options['mcp-port'], config?.mcpPort || 43151)
  if (dashboardPort === mcpPort) throw new Error('Dashboard and MCP ports must be different')
  const { assertPortsCanChange, preflightAutostart } = await import('./autostart.mjs')
  if (config) await assertPortsCanChange(config, dashboardPort, mcpPort)
  if (autostart) await preflightAutostart({ dataDir: chosenDir, config, dashboardPort, mcpPort })
} catch (error) { console.error('ContextDock: ' + error.message); process.exit(1) }
const root = fileURLToPath(new URL('../', import.meta.url))
console.log('Installing ContextDock dependencies into this checkout.')
const install = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci'], {
  cwd: root, stdio: 'inherit', shell: process.platform === 'win32', windowsHide: true,
})
if (install.error || install.status !== 0) {
  console.error('Dependency installation did not finish. Check npm/network access and run npm ci in this directory.')
  process.exit(1)
}
const invoke = cliArgs => {
  const result = spawnSync(process.execPath, ['bin/contextdock.mjs', ...cliArgs], { cwd: root, stdio: 'inherit', windowsHide: true })
  if (result.error || result.status !== 0) process.exit(1)
}
invoke(['init', ...setupArgs])
if (autostart) {
  invoke(['service', 'install', ...(options['data-dir'] ? ['--data-dir', options['data-dir']] : [])])
  console.log('\nInstallation complete. ContextDock is running in the background and will start when your OS user logs in.')
} else {
  console.log('\nInstallation complete. Start' + (process.platform === 'win32' ? ' in PowerShell' : '') + ':')
  console.log('node bin/contextdock.mjs start' + (options['data-dir'] ? ' --data-dir ' + shellQuote(options['data-dir']) : ''))
}
