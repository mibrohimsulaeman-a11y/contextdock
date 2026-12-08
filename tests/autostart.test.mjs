import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer, createConnection } from 'node:net'
import { fileURLToPath } from 'node:url'
import { createPlan, renderNative, systemdQuote, windowsQuote, windowsAction, readManifest, checkNativeFile, writePrivateJson, readPrivateJson, nativeManager, controlRequest } from '../scripts/autostart.mjs'
import { parseArgs } from '../scripts/setup-lib.mjs'
import { loadConfig, saveConfig } from '../src/config.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
function temporaryDir(prefix) {
  const base = path.join(root, '.work', 'autostart-unit')
  fs.mkdirSync(base, { recursive: true })
  return fs.mkdtempSync(path.join(base, prefix))
}
const fixture = (platform = 'linux', extra = {}) => createPlan({ platform, dataDir: '/tmp/data Ω 100% $literal', instanceId: 'a'.repeat(32), root: '/tmp/repo Ω 100% $literal', nodePath: '/usr/bin/node', home: '/tmp/home', ...extra })
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

test('service arguments retain backward compatible CLI parsing and reject extra commands', () => {
  assert.deepEqual(parseArgs(['service', 'status', '--json', '--data-dir', '/a path']), { command: 'service', action: 'status', options: { json: true, 'data-dir': '/a path' } })
  assert.deepEqual(parseArgs(['doctor', '--json']), { command: 'doctor', options: { json: true } })
  assert.throws(() => parseArgs(['service', 'install', 'start']), /one command/)
  assert.throws(() => parseArgs(['start', 'stop']), /one command/)
})

test('registration identity separates instances and normalizes Windows path case', () => {
  assert.notEqual(fixture().serviceId, fixture('linux', { dataDir: '/tmp/other' }).serviceId)
  assert.notEqual(fixture().serviceId, fixture('linux', { instanceId: 'b'.repeat(32) }).serviceId)
  const win = { dataDir: 'C:\\Users\\Someone\\Data', root: 'C:\\repo', nodePath: 'C:\\Program Files\\nodejs\\node.exe', home: 'C:\\Users\\Someone' }
  assert.equal(fixture('win32', win).serviceId, fixture('win32', { ...win, dataDir: win.dataDir.toLowerCase() }).serviceId)
  assert.throws(() => fixture('linux', { dataDir: '/tmp/bad\nunit' }), /line break/)
})

test('native renderers quote literal percent, dollars, spaces, Unicode and XML characters', () => {
  assert.equal(systemdQuote('/a Ω 100% $var "q"'), '"/a Ω 100%% $$var \\"q\\""')
  assert.equal(systemdQuote('/a $var %', false), '"/a $var %%"')
  const linux = renderNative(fixture())
  assert.match(linux, /ExecStart=.*100%% \$\$literal/)
  assert.match(linux, /WorkingDirectory=\/tmp\/repo Ω 100%% \$literal\//)
  assert.match(linux, /Restart=on-failure/)
  const mac = renderNative(fixture('darwin', { root: '/a & <b> "c"' }))
  assert.match(mac, /&amp; &lt;b&gt; &quot;c&quot;/)
  assert.match(mac, /<key>SuccessfulExit<\/key><false\/>/)
  assert.equal(windowsQuote('C:\\a b\\'), '"C:\\a b\\\\"')
  const win = fixture('win32', { dataDir: 'C:\\data Ω 100% $literal', root: "C:\\A's & B", nodePath: 'C:\\node.exe', home: 'C:\\Users\\test' })
  assert.deepEqual(win.nativeAction, windowsAction(win))
  assert.match(windowsAction(win).arguments, /-WindowStyle Hidden/)
  assert.match(windowsAction(win).arguments, /A''s & B/)
  assert.doesNotMatch(windowsAction(win).arguments, /ExecutionPolicy|EncodedCommand/)
})

test('manifest and Unix native artifact guards refuse modified or symlinked registrations', { skip: process.platform === 'win32' }, t => {
  const dir = temporaryDir('contextdock-ownership-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const plan = fixture('linux', { dataDir: dir, home: dir })
  fs.mkdirSync(path.dirname(plan.nativePath), { recursive: true })
  fs.writeFileSync(plan.nativePath, 'unrelated unit\n')
  assert.throws(() => checkNativeFile(plan), /unrelated or modified/)
  assert.equal(fs.readFileSync(plan.nativePath, 'utf8'), 'unrelated unit\n')
  fs.writeFileSync(plan.nativePath, renderNative(plan))
  assert.equal(checkNativeFile(plan), true)
  writePrivateJson(plan.manifestPath, plan)
  assert.deepEqual(readManifest(plan), plan)
  writePrivateJson(plan.manifestPath, { ...plan, instanceId: 'b'.repeat(32) })
  assert.throws(() => readManifest(plan), /ownership/)
  if (process.platform !== 'win32') {
    const target = path.join(dir, 'unrelated.json')
    fs.writeFileSync(target, '{"preserved":true}')
    fs.unlinkSync(plan.manifestPath)
    fs.symlinkSync(target, plan.manifestPath)
    assert.throws(() => writePrivateJson(plan.manifestPath, plan), /unsafe/)
    assert.equal(fs.readFileSync(target, 'utf8'), '{"preserved":true}')
  }
})


test('saved Unix registration ownership survives a renderer update and still rejects tampering', { skip: process.platform === 'win32' }, t => {
  const dir = temporaryDir('contextdock-refresh-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const plan = fixture('linux', { dataDir: dir, home: dir })
  fs.mkdirSync(path.dirname(plan.nativePath), { recursive: true })
  const olderContent = '# previous renderer\n' + renderNative(plan)
  const savedPlan = { ...plan, nativeContentSha256: createHash('sha256').update(olderContent).digest('hex') }
  fs.writeFileSync(plan.nativePath, olderContent)
  writePrivateJson(plan.manifestPath, savedPlan)
  assert.equal(checkNativeFile(readManifest(plan)), true)
  assert.throws(() => checkNativeFile(plan), /unrelated or modified/)
  fs.appendFileSync(plan.nativePath, '# changed externally\n')
  assert.throws(() => checkNativeFile(readManifest(plan)), /unrelated or modified/)
  const win = fixture('win32', { dataDir: 'C:\\data', root: 'C:\\repo', nodePath: 'C:\\node.exe', home: 'C:\\Users\\test' })
  assert.deepEqual(win.nativeAction, windowsAction(win))
})

test('Linux systemd parses the generated unit including WorkingDirectory with literal characters', { skip: process.platform !== 'linux' }, t => {
  const dir = temporaryDir('contextdock-systemd-')
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const checkout = path.join(dir, 'repo Ω 100% $literal "quote" ')
  fs.mkdirSync(checkout)
  const plan = fixture('linux', { dataDir: dir, home: dir, root: checkout, nodePath: process.execPath })
  const file = path.join(dir, plan.serviceId)
  fs.writeFileSync(file, renderNative(plan))
  const result = spawnSync('systemd-analyze', ['verify', '--man=no', file], { encoding: 'utf8', timeout: 10000 })
  if (result.error?.code === 'ENOENT') { t.skip('systemd-analyze is not installed'); return }
  assert.equal(result.status, 0, result.stderr || result.error?.message)
})

test('native status distinguishes absent registration, unavailable manager, and another unit', async () => {
  const plan = fixture()
  const absent = nativeManager(plan, async () => ({ code: 1, stdout: 'LoadState=not-found\nActiveState=inactive\nMainPID=0\n', stderr: '' }))
  assert.equal((await absent.status()).installed, false)
  const unavailable = nativeManager(plan, async () => ({ code: 1, stdout: '', stderr: 'Failed to connect to bus' }))
  await assert.rejects(unavailable.status(), /systemd is unavailable/)
  const wrong = nativeManager(plan, async () => ({ code: 0, stdout: 'LoadState=loaded\nFragmentPath=/another/unit\n', stderr: '' }))
  await assert.rejects(wrong.status(), /different systemd registration/)
})

test('service status without configuration is JSON, returns success, and does not create data', t => {
  const temporary = temporaryDir('contextdock-status-')
  t.after(() => fs.rmSync(temporary, { recursive: true, force: true }))
  const dataDir = path.join(temporary, 'not-created')
  const result = spawnSync(process.execPath, ['bin/contextdock.mjs', 'service', 'status', '--json', '--data-dir', dataDir], { cwd: root, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  const status = JSON.parse(result.stdout)
  assert.equal(status.configured, false)
  assert.equal(status.installed, false)
  assert.equal(status.running, false)
  assert.equal(status.healthy, false)
  assert.equal(fs.existsSync(dataDir), false)
  assert.doesNotMatch(result.stdout, /token|password/i)
  const help = spawnSync(process.execPath, ['scripts/install.mjs', '--help'], { cwd: root, encoding: 'utf8' })
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /--autostart/)
  assert.doesNotMatch(help.stdout, /Installing ContextDock dependencies/)
})

async function freePort() {
  const server = createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  await new Promise(resolve => server.close(resolve))
  return port
}

async function rejectedControl(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: '127.0.0.1', port })
    let result = ''
    socket.setTimeout(3000, () => { socket.destroy(); reject(new Error('Control socket did not close')) })
    socket.once('connect', () => socket.end(payload))
    socket.on('data', bytes => { result += bytes.toString() })
    socket.once('end', () => resolve(result)); socket.once('error', reject)
  })
}

test('managed runner authenticates control, rejects HTTP and wrong identity, and closes both listeners gracefully', { timeout: 30000 }, async t => {
  const temporary = temporaryDir('contextdock-runner-')
  const dataDir = fs.realpathSync.native(temporary)
  const config = loadConfig({ dataDir })
  config.dashboardPort = await freePort()
  do { config.mcpPort = await freePort() } while (config.mcpPort === config.dashboardPort)
  saveConfig(config)
  const plan = createPlan({ dataDir, instanceId: config.instanceId, root: fs.realpathSync.native(root), nodePath: process.execPath, home: os.homedir() })
  writePrivateJson(plan.manifestPath, plan)
  const child = spawn(process.execPath, [plan.runnerPath, '--manifest', plan.manifestPath], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
  let stderr = '', exited = false, exitCode
  child.stderr.on('data', chunk => { stderr += chunk.toString() })
  const exit = new Promise((resolve, reject) => { child.once('error', reject); child.once('exit', code => { exited = true; exitCode = code; resolve(code) }) })
  t.after(async () => {
    if (!exited) { await controlRequest(plan, 'stop'); await Promise.race([exit, wait(2000)]); if (!exited) child.kill() }
    await exit
    fs.rmSync(temporary, { recursive: true, force: true })
  })
  let running
  for (let i = 0; i < 100 && !(running = await controlRequest(plan)); i++) { assert.equal(exited, false, stderr); await wait(50) }
  assert.equal(running?.pid, child.pid, stderr)

  const beforeConfig = fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8')
  let changedPort
  do { changedPort = await freePort() } while ([config.dashboardPort, config.mcpPort].includes(changedPort))
  const changeArgs = ['--data-dir', dataDir, '--dashboard-port', String(changedPort)]
  const changed = spawnSync(process.execPath, ['bin/contextdock.mjs', 'init', ...changeArgs], { cwd: root, encoding: 'utf8', windowsHide: true })
  assert.equal(changed.status, 1)
  assert.match(changed.stderr, /Stop.*before changing ports/)
  assert.equal(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'), beforeConfig)
  const fakeBin = path.join(temporary, 'fake npm')
  fs.mkdirSync(fakeBin)
  fs.writeFileSync(path.join(fakeBin, process.platform === 'win32' ? 'npm.cmd' : 'npm'), process.platform === 'win32' ? '@echo NPM_SHOULD_NOT_RUN\r\n@exit /b 99\r\n' : '#!/bin/sh\necho NPM_SHOULD_NOT_RUN\nexit 99\n', { mode: 0o700 })
  const env = { ...process.env }
  const pathKey = Object.keys(env).find(key => key.toLowerCase() === 'path') || 'PATH'
  env[pathKey] = fakeBin + path.delimiter + (env[pathKey] || '')
  const reinstall = spawnSync(process.execPath, ['scripts/install.mjs', '--autostart', ...changeArgs], { cwd: root, encoding: 'utf8', env, windowsHide: true })
  assert.equal(reinstall.status, 1)
  assert.match(reinstall.stderr, /Stop.*before changing ports/)
  assert.doesNotMatch(reinstall.stdout + reinstall.stderr, /NPM_SHOULD_NOT_RUN|Installing ContextDock dependencies/)
  assert.equal(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'), beforeConfig)

  const runtime = readPrivateJson(plan.runtimePath)
  if (process.platform !== 'win32') assert.equal(fs.statSync(plan.runtimePath).mode & 0o777, 0o600)
  assert.equal(await rejectedControl(runtime.port, 'POST /stop HTTP/1.1\r\nOrigin: https://example.test\r\n\r\n'), '')
  assert.equal(await rejectedControl(runtime.port, 'null\n'), '')
  assert.equal(await rejectedControl(runtime.port, '[]\n'), '')
  assert.equal(await rejectedControl(runtime.port, JSON.stringify({ token: ['a'.repeat(64)] }) + '\n'), '')
  assert.equal(await rejectedControl(runtime.port, JSON.stringify({ token: '0'.repeat(64), serviceId: plan.serviceId, instanceId: plan.instanceId, command: 'stop' }) + '\n'), '')
  assert.equal(await rejectedControl(runtime.port, JSON.stringify({ token: runtime.token, serviceId: plan.serviceId, instanceId: '0'.repeat(32), command: 'stop' }) + '\n'), '')
  assert.equal((await controlRequest(plan)).pid, child.pid)
  for (const role of ['dashboard', 'mcp']) {
    const result = await fetch('http://127.0.0.1:' + config[role + 'Port'] + '/health')
    const body = await result.json()
    assert.equal(body.role, role)
    assert.equal(body.instanceId, config.instanceId)
  }
  assert.equal((await controlRequest(plan, 'stop')).ok, true)
  await exit
  assert.equal(exitCode, 0, stderr)
  assert.equal(fs.existsSync(plan.runtimePath), false)
  assert.equal(fs.existsSync(path.join(dataDir, 'config.json')), true)
  for (const role of ['dashboard', 'mcp']) await assert.rejects(fetch('http://127.0.0.1:' + config[role + 'Port'] + '/health', { signal: AbortSignal.timeout(1000) }))
})
