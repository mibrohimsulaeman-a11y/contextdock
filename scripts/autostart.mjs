import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash, randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { createConnection } from 'node:net'
import { fileURLToPath } from 'node:url'

const KIND = 'contextdock-autostart'
const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url))
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const hash = text => createHash('sha256').update(text).digest('hex')

function safePath(value) {
  if (typeof value !== 'string' || !value || /[\0\r\n]/.test(value)) throw new Error('Autostart paths must not contain a line break or NUL.')
  return value
}

// ExecStart uses systemd's own parser, including specifier and environment expansion.
export function systemdQuote(value, executable = true) {
  let result = safePath(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')
  if (executable) result = result.replace(/\$/g, () => '$$')
  return '"' + result + '"'
}

export function windowsQuote(value) {
  return '"' + safePath(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"'
}

const xml = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
const psString = value => "'" + safePath(value).replace(/'/g, "''") + "'"

export function createPlan({ dataDir, instanceId, root, nodePath, home, configHome, platform = process.platform, systemRoot = process.env.SystemRoot || 'C:\\Windows' }) {
  const p = platform === 'win32' ? path.win32 : path.posix
  for (const value of [dataDir, root, nodePath, home]) {
    safePath(value)
    if (!p.isAbsolute(value)) throw new Error('Autostart requires absolute paths.')
  }
  if (!/^[a-f0-9]{32}$/.test(instanceId)) throw new Error('Invalid ContextDock instance identity.')
  if (!['linux', 'darwin', 'win32'].includes(platform)) throw new Error('Autostart supports Linux with systemd, macOS, and Windows.')
  const identityPath = platform === 'win32' ? p.normalize(dataDir).toLowerCase() : dataDir
  const id = hash(identityPath + '\0' + instanceId).slice(0, 12)
  const serviceId = platform === 'linux' ? 'contextdock-' + id + '.service' : platform === 'darwin' ? 'dev.contextdock.' + id : 'ContextDock-' + id
  const nativePath = platform === 'linux' ? p.join(configHome || p.join(home, '.config'), 'systemd', 'user', serviceId) : platform === 'darwin' ? p.join(home, 'Library', 'LaunchAgents', serviceId + '.plist') : null
  const plan = {
    kind: KIND, version: 1, platform, manager: { linux: 'systemd-user', darwin: 'launchd', win32: 'windows-task' }[platform],
    serviceId, dataDir, instanceId, root, nodePath, nativePath,
    runnerPath: p.join(root, 'scripts', 'autostart-runner.mjs'),
    manifestPath: p.join(dataDir, 'autostart.json'), runtimePath: p.join(dataDir, 'autostart-runtime.json'),
    powershellPath: platform === 'win32' ? p.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe') : null,
    description: 'ContextDock managed autostart v1 ' + id + ' ' + instanceId,
  }
  plan.nativeContentSha256 = plan.nativePath ? hash(renderNative(plan)) : null
  plan.nativeAction = platform === 'win32' ? windowsAction(plan) : null
  return plan
}

export function renderNative(plan) {
  if (plan.platform === 'linux') return [
    '[Unit]', 'Description=' + plan.description, '', '[Service]', 'Type=simple',
    'ExecStart=' + [plan.nodePath, plan.runnerPath, '--manifest', plan.manifestPath].map(v => systemdQuote(v)).join(' '),
    // WorkingDirectory is a scalar path, not an ExecStart argument; quotes become part of the path.
    'WorkingDirectory=' + safePath(plan.root).replace(/%/g, '%%') + '/', 'Restart=on-failure', 'RestartSec=5', 'UMask=0077',
    '', '[Install]', 'WantedBy=default.target', '',
  ].join('\n')
  if (plan.platform === 'darwin') return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0"><dict>\n<key>Label</key><string>' + xml(plan.serviceId) + '</string>\n' +
    '<key>ProgramArguments</key><array>' + [plan.nodePath, plan.runnerPath, '--manifest', plan.manifestPath].map(v => '<string>' + xml(v) + '</string>').join('') + '</array>\n' +
    '<key>WorkingDirectory</key><string>' + xml(plan.root) + '</string>\n' +
    '<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>\n' +
    '<key>ThrottleInterval</key><integer>5</integer><key>Umask</key><integer>63</integer>\n' +
    '<key>StandardOutPath</key><string>' + xml(path.posix.join(plan.dataDir, 'autostart.log')) + '</string>\n' +
    '<key>StandardErrorPath</key><string>' + xml(path.posix.join(plan.dataDir, 'autostart.log')) + '</string>\n</dict></plist>\n'
  throw new Error('Windows uses Task Scheduler rather than a service file.')
}

export function windowsAction(plan) {
  const command = '& ' + [plan.nodePath, plan.runnerPath, '--manifest', plan.manifestPath].map(psString).join(' ') + '; exit $LASTEXITCODE'
  return { path: plan.powershellPath, arguments: '-NoProfile -NonInteractive -WindowStyle Hidden -Command ' + windowsQuote(command), workingDirectory: plan.root }
}

export function readPrivateJson(filename) {
  let stat
  try { stat = fs.lstatSync(filename) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) throw new Error('Refusing unsafe autostart state: ' + filename)
  return JSON.parse(fs.readFileSync(filename, 'utf8'))
}

export function writePrivateJson(filename, value) {
  const previous = fs.existsSync(filename) ? fs.lstatSync(filename) : null
  if (previous && (!previous.isFile() || previous.isSymbolicLink())) throw new Error('Refusing unsafe autostart state: ' + filename)
  const temporary = filename + '.' + randomBytes(8).toString('hex') + '.tmp'
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    fs.renameSync(temporary, filename)
  } finally { try { fs.unlinkSync(temporary) } catch (error) { if (error.code !== 'ENOENT') throw error } }
}

export function readManifest(plan) {
  const saved = readPrivateJson(plan.manifestPath)
  if (!saved) return null
  for (const key of ['kind', 'version', 'platform', 'manager', 'serviceId', 'dataDir', 'instanceId', 'nativePath', 'manifestPath', 'runtimePath', 'description']) {
    if (saved[key] !== plan[key]) throw new Error('Autostart ownership does not match this instance (' + key + '). Existing files were left unchanged.')
  }
  if (plan.nativePath && !/^[a-f0-9]{64}$/.test(saved.nativeContentSha256 || '')) throw new Error('Saved native registration fingerprint is invalid.')
  if (plan.platform === 'win32' && (!saved.nativeAction || ['path', 'arguments', 'workingDirectory'].some(key => typeof saved.nativeAction[key] !== 'string'))) throw new Error('Saved Windows action is invalid.')
  const p = plan.platform === 'win32' ? path.win32 : path.posix
  for (const key of ['root', 'nodePath', 'runnerPath']) if (!p.isAbsolute(safePath(saved[key]))) throw new Error('Invalid saved autostart path.')
  if (saved.runnerPath !== p.join(saved.root, 'scripts', 'autostart-runner.mjs')) throw new Error('Invalid saved autostart runner.')
  if (plan.platform === 'win32' && saved.powershellPath !== plan.powershellPath) throw new Error('Saved Windows system path differs; inspect the owned task before reinstalling.')
  return saved
}

export function checkNativeFile(plan, requirePresent = false) {
  let stat
  try { stat = fs.lstatSync(plan.nativePath) } catch (error) { if (error.code !== 'ENOENT') throw error }
  if (!stat) {
    if (requirePresent) throw new Error('The owned autostart registration file is missing. Reinstall autostart to repair it.')
    return false
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024 || hash(fs.readFileSync(plan.nativePath)) !== plan.nativeContentSha256) {
    throw new Error('Refusing to replace or remove an unrelated or modified registration: ' + plan.nativePath)
  }
  return true
}

export function runCommand(file, args, options = {}) {
  return new Promise((resolve, reject) => execFile(file, args, {
    encoding: 'utf8', timeout: 15000, maxBuffer: 1024 * 1024, windowsHide: true, ...options,
  }, (error, stdout, stderr) => {
    if (error && (error.killed || typeof error.code !== 'number')) reject(new Error('Could not run ' + path.basename(file) + ': ' + (error.code || error.message)))
    else resolve({ code: error?.code || 0, stdout: String(stdout || ''), stderr: String(stderr || '') })
  }))
}

// Pass structured input through one process-local variable; never interpolate it as PowerShell source.
const WINDOWS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$spec = $env:CONTEXTDOCK_AUTOSTART_SPEC | ConvertFrom-Json
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$scheduler = New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$folder = $scheduler.GetFolder('\')
$task = $null
try { $task = $folder.GetTask($spec.plan.serviceId) } catch {
  $failure = $_.Exception
  while ($failure.InnerException) { $failure = $failure.InnerException }
  if ($failure.HResult -ne -2147024894) { throw }
}
if ($task) {
  $definition = $task.Definition
  $action = $definition.Actions.Item(1)
  $trigger = $definition.Triggers.Item(1)
  function Resolve-UserSid([string]$value) {
    if ($value -match '^S-1-[0-9-]+$') { return $value }
    $account = New-Object -TypeName System.Security.Principal.NTAccount -ArgumentList $value
    return $account.Translate([System.Security.Principal.SecurityIdentifier]).Value
  }
  $principalSid = Resolve-UserSid $definition.Principal.UserId
  $triggerSid = Resolve-UserSid $trigger.UserId
  if ($definition.RegistrationInfo.Description -ne $spec.plan.description -or
      $definition.Actions.Count -ne 1 -or $action.Type -ne 0 -or
      $action.Path -ne $spec.action.path -or $action.Arguments -ne $spec.action.arguments -or
      $action.WorkingDirectory -ne $spec.action.workingDirectory -or
      $definition.Triggers.Count -ne 1 -or $trigger.Type -ne 9 -or $triggerSid -ne $sid -or
      $principalSid -ne $sid -or $definition.Principal.LogonType -ne 3 -or $definition.Principal.RunLevel -ne 0) {
    throw 'Refusing an unrelated or modified scheduled task. Existing task was left unchanged.'
  }
}
switch ($spec.operation) {
  'status' {
    if ($task) { @{ installed = $true; enabled = [bool]$task.Enabled; active = ($task.State -eq 4); pid = $null } | ConvertTo-Json -Compress }
    else { @{ installed = $false; enabled = $false; active = $false; pid = $null } | ConvertTo-Json -Compress }
  }
  'install' {
    if (-not $task) {
      $definition = $scheduler.NewTask(0)
      $definition.RegistrationInfo.Description = $spec.plan.description
      $definition.Principal.UserId = $sid
      $definition.Principal.LogonType = 3
      $definition.Principal.RunLevel = 0
      $definition.Settings.Enabled = $true
      $definition.Settings.DisallowStartIfOnBatteries = $false
      $definition.Settings.StopIfGoingOnBatteries = $false
      $definition.Settings.ExecutionTimeLimit = 'PT0S'
      $definition.Settings.MultipleInstances = 2
      $definition.Settings.StartWhenAvailable = $true
      $definition.Settings.WakeToRun = $false
      $definition.Settings.RestartCount = 3
      $definition.Settings.RestartInterval = 'PT1M'
      $trigger = $definition.Triggers.Create(9)
      $trigger.UserId = $sid
      $action = $definition.Actions.Create(0)
      $action.Path = $spec.action.path
      $action.Arguments = $spec.action.arguments
      $action.WorkingDirectory = $spec.action.workingDirectory
      $null = $folder.RegisterTaskDefinition($spec.plan.serviceId, $definition, 2, $sid, $null, 3)
    } else { $task.Enabled = $true }
  }
  'start' { if (-not $task) { throw 'Autostart is not installed.' }; $null = $task.Run($null) }
  'uninstall' { if ($task) { if ($task.State -eq 4) { throw 'Stop the owned runner before removing its scheduled task.' }; $folder.DeleteTask($spec.plan.serviceId, 0) } }
  default { throw 'Unknown scheduled-task operation.' }
}
`

export function nativeManager(plan, run = runCommand) {
  const checked = async (file, args, options) => {
    const result = await run(file, args, options)
    if (result.code !== 0) throw new Error(path.basename(file) + ' failed: ' + (result.stderr || result.stdout).trim().slice(0, 700))
    return result.stdout
  }
  if (plan.platform === 'win32') {
    const call = async operation => {
      const stdout = await checked(plan.powershellPath, ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT], {
        env: { ...process.env, CONTEXTDOCK_AUTOSTART_SPEC: JSON.stringify({ operation, plan, action: plan.nativeAction }) },
      })
      return operation === 'status' ? JSON.parse(stdout.replace(/^\uFEFF/, '').trim()) : undefined
    }
    return { status: () => call('status'), install: () => call('install'), start: () => call('start'), remove: () => call('uninstall') }
  }
  if (plan.platform === 'linux') {
    const command = args => checked('systemctl', ['--user', ...args])
    return {
      async status() {
        const result = await run('systemctl', ['--user', 'show', plan.serviceId, '--property=LoadState,ActiveState,UnitFileState,MainPID,FragmentPath'])
        const fields = Object.fromEntries(result.stdout.trim().split('\n').filter(Boolean).map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)] }))
        if (result.code !== 0 && fields.LoadState !== 'not-found') throw new Error('User systemd is unavailable: ' + (result.stderr || result.stdout).trim().slice(0, 500) + '. Run from your logged-in user session; do not use sudo.')
        if (fields.LoadState && fields.LoadState !== 'not-found' && fields.FragmentPath !== plan.nativePath) throw new Error('A different systemd registration already uses ' + plan.serviceId + '.')
        return { installed: fields.LoadState !== 'not-found' && Boolean(fields.LoadState), enabled: fields.UnitFileState === 'enabled', active: ['active', 'activating', 'reloading'].includes(fields.ActiveState), pid: Number(fields.MainPID) || null }
      },
      async install() { await command(['daemon-reload']); await command(['enable', plan.serviceId]) },
      start: () => command(['start', plan.serviceId]),
      async stop() { await command(['stop', plan.serviceId]) },
      async remove() { if ((await this.status()).installed) await command(['disable', plan.serviceId]) },
      reload: () => command(['daemon-reload']),
    }
  }
  const domain = 'gui/' + process.getuid()
  const target = domain + '/' + plan.serviceId
  const command = args => checked('launchctl', args)
  const ensureSession = () => command(['print', domain])
  const loaded = async () => {
    const result = await run('launchctl', ['print', target])
    if (result.code === 0) return result.stdout
    await ensureSession()
    if (!/could not find service|service not found/i.test(result.stderr + result.stdout)) throw new Error('Could not inspect LaunchAgent: ' + (result.stderr || result.stdout).trim())
    return null
  }
  return {
    async status() {
      const state = await loaded()
      const disabled = await command(['print-disabled', domain])
      const escaped = plan.serviceId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const isDisabled = new RegExp('"' + escaped + '"\\s*=>\\s*true').test(disabled)
      const pid = state?.match(/\bpid\s*=\s*(\d+)/)?.[1]
      if (state && !state.includes(plan.nativePath)) throw new Error('A different LaunchAgent already uses ' + plan.serviceId + '.')
      return { installed: Boolean(state) || fs.existsSync(plan.nativePath), enabled: fs.existsSync(plan.nativePath) && !isDisabled, active: Boolean(pid), pid: Number(pid) || null }
    },
    async install() { await ensureSession(); await command(['enable', target]); if (!await loaded()) await command(['bootstrap', domain, plan.nativePath]) },
    async start() { if (!await loaded()) await command(['bootstrap', domain, plan.nativePath]); await command(['kickstart', target]) },
    async remove() { if (await loaded()) await command(['bootout', target]) },
  }
}

export async function controlRequest(plan, command = 'status') {
  const runtime = readPrivateJson(plan.runtimePath)
  if (!runtime || runtime.kind !== KIND || runtime.serviceId !== plan.serviceId || runtime.instanceId !== plan.instanceId || !Number.isInteger(runtime.port) || runtime.port < 1 || runtime.port > 65535 || !/^[a-f0-9]{64}$/.test(runtime.token || '')) return null
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port: runtime.port })
    let text = '', finished = false
    const finish = value => { if (!finished) { finished = true; socket.destroy(); resolve(value) } }
    socket.setTimeout(2000)
    socket.once('connect', () => socket.write(JSON.stringify({ token: runtime.token, serviceId: plan.serviceId, instanceId: plan.instanceId, command }) + '\n'))
    socket.on('data', chunk => {
      text += chunk.toString('utf8')
      if (text.length > 4096) return finish(null)
      if (text.includes('\n')) {
        try {
          const value = JSON.parse(text.slice(0, text.indexOf('\n')))
          finish(value.ok === true && value.serviceId === plan.serviceId && value.instanceId === plan.instanceId && value.pid === runtime.pid ? value : null)
        } catch { finish(null) }
      }
    })
    socket.once('error', () => finish(null)); socket.once('timeout', () => finish(null)); socket.once('end', () => finish(null))
  })
}

async function health(config, role) {
  try {
    const response = await fetch('http://127.0.0.1:' + config[role + 'Port'] + '/health', { signal: AbortSignal.timeout(1000) })
    const body = await response.json()
    return response.ok && body.app === 'contextdock' && body.ok === true && body.role === role && body.instanceId === config.instanceId
  } catch { return false }
}

async function portUsed(port) {
  return new Promise(resolve => {
    const socket = createConnection({ host: '127.0.0.1', port })
    const finish = value => { socket.destroy(); resolve(value) }
    socket.setTimeout(600)
    socket.once('connect', () => finish(true)); socket.once('error', () => finish(false)); socket.once('timeout', () => finish(false))
  })
}

function baseStatus(plan, config) {
  return { configured: Boolean(config), installed: false, enabled: false, running: false, healthy: false, manager: plan?.manager || { linux: 'systemd-user', darwin: 'launchd', win32: 'windows-task' }[process.platform] || null, serviceId: plan?.serviceId || null, dataDir: plan?.dataDir || config?.dataDir || null, dashboardUrl: config ? 'http://127.0.0.1:' + config.dashboardPort : null, mcpUrl: config ? 'http://127.0.0.1:' + config.mcpPort : null, pid: null }
}

async function inspect(plan, config) {
  if (plan.nativePath) checkNativeFile(plan)
  const native = await nativeManager(plan).status()
  const runner = await controlRequest(plan)
  const running = native.active && Boolean(runner) && (!native.pid || native.pid === runner.pid)
  const healthy = running && (await Promise.all(['dashboard', 'mcp'].map(role => health(config, role)))).every(Boolean)
  return { ...baseStatus(plan, config), installed: native.installed, enabled: native.enabled, running, healthy, pid: running ? runner.pid : null }
}

async function waitFor(plan, config, started) {
  const end = Date.now() + 25000
  do {
    const status = await inspect(plan, config)
    const native = started ? null : await nativeManager(plan).status()
    if (started ? status.running && status.healthy : !status.running && !native.active && !await controlRequest(plan)) return status
    await pause(250)
  } while (Date.now() < end)
  throw new Error(started ? 'Autostart was registered, but the managed dashboard and MCP did not become healthy. Check service logs and port conflicts, then run service start.' : 'The owned service did not finish stopping. No unrelated process was stopped.')
}

async function stopOwned(plan, config) {
  const manager = nativeManager(plan)
  const state = await manager.status()
  let runner = await controlRequest(plan)
  if (state.active && !runner) {
    for (let i = 0; i < 20 && !runner; i++) { await pause(250); runner = await controlRequest(plan) }
  }
  if (runner) {
    if (!await controlRequest(plan, 'stop')) throw new Error('The owned runner did not accept a graceful stop. Retry after checking service logs.')
  } else if (state.active) throw new Error('The native service is active but its owned runner cannot be verified. Inspect the service logs before stopping it.')
  // Clear a systemd pending failure restart without sending signals to arbitrary PIDs.
  if (plan.platform === 'linux' && state.active) await manager.stop()
  return waitFor(plan, config, false)
}

async function removeOwned(plan, config) {
  if (plan.nativePath) checkNativeFile(plan)
  await stopOwned(plan, config)
  const manager = nativeManager(plan)
  await manager.remove()
  if (plan.nativePath && checkNativeFile(plan)) fs.unlinkSync(plan.nativePath)
  if (manager.reload) await manager.reload()
  fs.unlinkSync(plan.manifestPath)
}


function currentPlan(dataDir, config) {
  return createPlan({ dataDir: fs.realpathSync.native(dataDir), instanceId: config.instanceId, root: fs.realpathSync.native(REPO_ROOT), nodePath: fs.realpathSync.native(process.execPath), home: os.homedir(), configHome: process.env.XDG_CONFIG_HOME })
}

export async function assertPortsCanChange(config, dashboardPort, mcpPort) {
  if (config.dashboardPort === dashboardPort && config.mcpPort === mcpPort) return
  if ((await Promise.all(['dashboard', 'mcp'].map(role => health(config, role)))).some(Boolean)) {
    throw new Error('This instance is running. Stop its existing launcher before changing ports; the configuration was left unchanged.')
  }
  const plan = currentPlan(config.dataDir, config)
  const saved = readManifest(plan)
  if (saved && ((await nativeManager(saved).status()).active || await controlRequest(saved))) {
    throw new Error('Stop the owned service before changing ports; the configuration was left unchanged.')
  }
}

// Called before npm ci and init, so an unsafe reinstall does not touch dependencies or configuration.
export async function preflightAutostart({ dataDir, config, dashboardPort, mcpPort }) {
  let managed = false
  if (config) {
    await assertPortsCanChange(config, dashboardPort, mcpPort)
    const plan = currentPlan(dataDir, config)
    const saved = readManifest(plan)
    if (!saved && plan.nativePath && fs.existsSync(plan.nativePath)) throw new Error('An unowned autostart registration already exists: ' + plan.nativePath)
    if (saved?.nativePath) checkNativeFile(saved)
    const state = await nativeManager(saved || plan).status()
    if (!saved && state.installed) throw new Error('An unowned native registration already uses ' + plan.serviceId + '.')
    const runner = saved ? await controlRequest(saved) : null
    managed = Boolean(saved && state.active && runner && (!state.pid || state.pid === runner.pid))
    if (state.active && !managed || runner && !state.active) throw new Error('The active launcher cannot be verified as the owned native service. Stop it before reinstalling.')
  }
  if (!managed && (await Promise.all([dashboardPort, mcpPort].map(portUsed))).some(Boolean)) {
    throw new Error('A configured port is already in use by another launcher. Stop it or choose free ports before installing autostart; nothing was changed.')
  }
}

export async function service(action, { dataDir, config } = {}) {
  if (!['install', 'start', 'stop', 'status', 'uninstall'].includes(action)) throw new Error('Choose service install, start, stop, status, or uninstall.')
  if (!config) {
    if (action === 'status' || action === 'uninstall') return { ...baseStatus(null, null), dataDir }
    throw new Error('Run contextdock init first, then install autostart.')
  }
  const plan = currentPlan(dataDir, config)
  let previous = readManifest(plan)
  if (action === 'status') return previous ? inspect(previous, config) : baseStatus(plan, config)
  if (!previous && ['stop', 'uninstall'].includes(action)) return baseStatus(plan, config)
  if (!previous && action === 'start') throw new Error('Autostart is not installed. Run contextdock service install first.')
  if (action === 'stop') return stopOwned(previous, config)
  if (action === 'uninstall') { await removeOwned(previous, config); return baseStatus(plan, config) }
  if (action === 'install') {
    if (previous) {
      const current = await inspect(previous, config)
      const unchanged = JSON.stringify(previous) === JSON.stringify(plan)
      if (unchanged && current.installed && current.enabled && current.healthy) return current
      await removeOwned(previous, config)
      previous = null
    }
    if (plan.nativePath && fs.existsSync(plan.nativePath)) throw new Error('An unowned autostart registration already exists: ' + plan.nativePath)
    const manager = nativeManager(plan)
    if ((await manager.status()).installed) throw new Error('An unowned native registration already uses ' + plan.serviceId + '.')
    if ((await Promise.all([config.dashboardPort, config.mcpPort].map(portUsed))).some(Boolean)) throw new Error('A configured port is already in use. Stop the existing launcher or choose other ports with init; no process was stopped.')
    writePrivateJson(plan.manifestPath, plan)
    if (plan.nativePath) {
      fs.mkdirSync(path.dirname(plan.nativePath), { recursive: true, mode: 0o700 })
      fs.writeFileSync(plan.nativePath, renderNative(plan), { mode: 0o600, flag: 'wx' })
    }
    await manager.install()
    previous = plan
  }
  if (previous.nativePath) checkNativeFile(previous, true)
  const current = await inspect(previous, config)
  if (current.running && current.healthy) return current
  const manager = nativeManager(previous)
  const native = await manager.status()
  if (!current.running && !native.active && (await Promise.all([config.dashboardPort, config.mcpPort].map(portUsed))).some(Boolean)) throw new Error('A configured port is already in use by another launcher. No process was stopped.')
  if (!native.active) await manager.start()
  return waitFor(previous, config, true)
}
