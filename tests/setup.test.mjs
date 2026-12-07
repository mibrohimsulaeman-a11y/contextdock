import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { nodeSupported, parseArgs, port, dataDir, funnelPlan, inspectFunnelRoute, funnelEnabled } from '../scripts/setup-lib.mjs'

const status = { BackendState: 'Running', Self: { DNSName: 'my-laptop.example.ts.net.' } }
const config = { dashboardPort: 43150, mcpPort: 43151 }
const route = (proxy = 'http://127.0.0.1:43151') => ({
  TCP: { '8443': { HTTPS: true } },
  Web: { 'my-laptop.example.ts.net:8443': { Handlers: { '/': { Proxy: proxy } } } },
  AllowFunnel: { 'my-laptop.example.ts.net:8443': true },
})

test('minimum Node supports built-in SQLite without requiring a particular OS', () => {
  assert.equal(nodeSupported('22.12.0'), false)
  assert.equal(nodeSupported('22.13.0'), true)
  assert.equal(nodeSupported('24.0.0'), true)
  assert.equal(nodeSupported('20.20.0'), false)
})
test('CLI rejects unknown and incomplete arguments', () => {
  assert.deepEqual(parseArgs(['doctor', '--json']), { command: 'doctor', options: { json: true } })
  assert.equal(parseArgs(['--data-dir', '/a path', 'init']).options['data-dir'], '/a path')
  assert.throws(() => parseArgs(['--data-dir']), /Missing value/)
  assert.throws(() => parseArgs(['--surprise']), /Unknown option/)
  assert.throws(() => parseArgs(['start', 'init']), /one command/)
  assert.throws(() => parseArgs(['--apply=false']), /does not take/)
})
test('data paths respect explicit setting, environment, then portable home', () => {
  assert.equal(dataDir('/first', { CONTEXTDOCK_DATA_DIR: '/second' }, '/third'), path.resolve('/first'))
  assert.equal(dataDir(undefined, { CONTEXTDOCK_DATA_DIR: '/second' }, '/third'), path.resolve('/second'))
  assert.equal(dataDir(undefined, {}, '/third'), path.resolve('/third', '.local', 'share', 'contextdock'))
  assert.throws(() => port('0', 43150), /1024/)
  assert.throws(() => port('43150;anything', 43150), /1024/)
})
test('Funnel plan exposes only the separate MCP port and needs explicit application', () => {
  const plan = funnelPlan(status, {}, config)
  assert.equal(plan.publicUrl, 'https://my-laptop.example.ts.net:8443')
  assert.deepEqual(plan.args, ['funnel', '--bg', '--https=8443', 'http://127.0.0.1:43151'])
  assert.equal(plan.args.includes('reset'), false)
  assert.equal(funnelPlan(status, {}, config, 443).publicUrl, 'https://my-laptop.example.ts.net')
  assert.throws(() => funnelPlan(status, {}, config, 9999), /443, 8443/)
  assert.throws(() => funnelPlan(status, {}, { ...config, mcpPort: 43150 }), /different/)
})
test('existing unrelated routes are preserved, including nested foreground routes', () => {
  assert.throws(() => funnelPlan(status, route('http://127.0.0.1:3000'), config), /already serves/)
  const withExtra = route()
  withExtra.Web['my-laptop.example.ts.net:8443'].Handlers['/private'] = { Path: '/private' }
  assert.throws(() => funnelPlan(status, withExtra, config), /already serves/)
  assert.throws(() => funnelPlan(status, { Foreground: { session: route('http://127.0.0.1:3000') } }, config), /already serves/)
  assert.throws(() => funnelPlan(status, { TCP: { '8443': { TCPForward: '127.0.0.1:22' } } }, config), /already serves/)
  assert.equal(inspectFunnelRoute(route(), 8443, 'http://127.0.0.1:43151').owned, true)
})
test('sign-in and MagicDNS are required, private tailnet routes are not invented', () => {
  assert.throws(() => funnelPlan({ BackendState: 'NeedsLogin' }, {}, config), /Sign in/)
  assert.throws(() => funnelPlan({ BackendState: 'Running', Self: { DNSName: 'localhost' } }, {}, config), /MagicDNS/)
})

test('public Funnel enablement is verified separately from a private Serve route', () => {
  assert.equal(funnelEnabled(route(), 'my-laptop.example.ts.net', 8443), true)
  const privateServe = route()
  privateServe.AllowFunnel = {}
  assert.equal(funnelEnabled(privateServe, 'my-laptop.example.ts.net', 8443), false)
})
