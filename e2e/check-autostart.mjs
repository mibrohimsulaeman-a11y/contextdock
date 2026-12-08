import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// This test creates real native registrations only on disposable hosted runners.
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('Native lifecycle verification requires a disposable GitHub-hosted runner.');
}
if (!['linux', 'darwin', 'win32'].includes(process.platform)) throw new Error('Unsupported CI platform.');

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const work = path.join(root, '.work');
fs.mkdirSync(work, { recursive: true });
const fixture = fs.mkdtempSync(path.join(work, 'autostart-ci-'));
const dataDir = path.join(fixture, 'data Ω 100% $literal');
const artifacts = path.join(work, 'autostart-ci-artifacts', process.platform);
fs.mkdirSync(dataDir);
fs.mkdirSync(artifacts, { recursive: true });
const nonce = crypto.randomBytes(12).toString('hex');
const sentinelId = process.platform === 'linux' ? 'contextdock-ci-sentinel-' + nonce + '.service'
  : process.platform === 'darwin' ? 'dev.contextdock.ci.sentinel.' + nonce : 'ContextDock-CI-Sentinel-' + nonce;
const sentinelScript = path.join(fixture, 'sentinel runner Ω.mjs');
const heartbeatFile = path.join(fixture, 'sentinel-heartbeat.json');
const marker = path.join(dataDir, 'keep-this-data.txt');
fs.writeFileSync(marker, nonce + '\n', { flag: 'wx' });
const report = {
  environment: 'EXTERNAL_GITHUB_HOSTED_CI', commit: process.env.GITHUB_SHA || null,
  platform: process.platform, node: process.version, startedAt: new Date().toISOString(),
  actualOsRebootTested: false, actualUserLoginTested: false,
  scope: 'Real current-user registration, immediate lifecycle, native login configuration, and unrelated-service preservation.',
  checks: [], errors: [], commands: [], nativeObservations: [],
};
let ports, instanceId, configHash, serviceId, contextFixture, sentinelBaseline, sentinelCreated = false, applicationRemoved = false;

function hash(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function run(file, args, { allowFailure = false, timeout = 60000 } = {}) {
  const started = Date.now();
  try {
    const stdout = execFileSync(file, args, {
      cwd: root, env: process.env, encoding: 'utf8', timeout, maxBuffer: 1024 * 1024,
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    });
    report.commands.push({ program: path.basename(file), operation: file === process.execPath ? args.slice(0, 3) : args.slice(0, 2), exitCode: 0, durationMs: Date.now() - started });
    return { code: 0, stdout };
  } catch (error) {
    const code = Number.isInteger(error.status) ? error.status : 1;
    const detail = String(error.stderr || error.stdout || error.message).slice(0, 8000);
    report.commands.push({ program: path.basename(file), operation: file === process.execPath ? args.slice(0, 3) : args.slice(0, 2), exitCode: code, durationMs: Date.now() - started });
    if (allowFailure) return { code, stdout: String(error.stdout || ''), detail };
    throw new Error(path.basename(file) + ' failed: ' + detail);
  }
}
function powershell(source, options) {
  const prefix = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);$ErrorActionPreference='Stop';";
  return run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(prefix + source, 'utf16le').toString('base64')], options);
}
function ps(value) { return "'" + String(value).replaceAll("'", "''") + "'"; }
function winArg(value) { return '"' + String(value).replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/g, '$1$1') + '"'; }
function unitArg(value) { return '"' + String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replace(/\$/g, () => '$$') + '"'; }
function xml(value) { return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&apos;'); }
function userUnitDir() { return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'systemd', 'user'); }
function registrationFile(id) {
  return process.platform === 'linux' ? path.join(userUnitDir(), id)
    : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'LaunchAgents', id + '.plist') : null;
}
function service(action, options) {
  const result = run(process.execPath, ['bin/contextdock.mjs', 'service', action, '--data-dir', dataDir, '--json'], options);
  if (result.code !== 0) return result;
  try { return JSON.parse(result.stdout.trim()); } catch { throw new Error('service ' + action + ' did not return a JSON result.'); }
}
function errorDetails(error, depth = 0) {
  if (!error || typeof error !== 'object') return { message: String(error) };
  const details = { name: error.name, message: error.message, stack: String(error.stack || '').slice(0, 6000) };
  if (error.code !== undefined) details.code = error.code;
  if (error.endpoint) details.endpoint = error.endpoint;
  if (error.cause && depth < 2) details.cause = errorDetails(error.cause, depth + 1);
  return details;
}
async function probeFetch(url, options = {}) {
  // Native commands block this process; do not reuse a socket across that pause.
  try { return await fetch(url, { ...options, headers: { ...options.headers, Connection: 'close' } }); }
  catch (error) { error.endpoint = url; throw error; }
}
async function waitFor(description, predicate, timeout = 30000) {
  const until = Date.now() + timeout;
  let last;
  while (Date.now() < until) {
    try { const result = await predicate(); if (result) return result; } catch (error) { last = error; }
    await delay(300);
  }
  throw new Error('Timed out waiting for ' + description + (last ? ': ' + last.message : ''), { cause: last });
}
async function check(name, action) {
  const started = Date.now();
  try { await action(); report.checks.push({ name, status: 'PASS', durationMs: Date.now() - started }); }
  catch (error) { report.checks.push({ name, status: 'FAIL', error: error.message, details: errorDetails(error), durationMs: Date.now() - started }); throw error; }
}
async function freePort() {
  const server = net.createServer();
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(error => error ? reject(error) : resolve(port)); });
  });
}
async function listening(port) {
  return new Promise(resolve => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const done = value => { socket.destroy(); resolve(value); };
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.setTimeout(1500, () => done(true));
  });
}
async function health(role, port) {
  const response = await probeFetch('http://127.0.0.1:' + port + '/health', { signal: AbortSignal.timeout(2000) });
  assert.equal(response.status, 200, role + ' health must return HTTP 200.');
  const value = await response.json();
  assert.equal(value.app, 'contextdock');
  assert.equal(value.role, role);
  assert.equal(value.instanceId, instanceId, 'Health must belong to the selected fixture instance.');
  return true;
}
async function healthy() { await health('dashboard', ports.dashboard); await health('mcp', ports.mcp); return true; }
async function stopped() { return !(await listening(ports.dashboard)) && !(await listening(ports.mcp)); }
function preservedData() {
  assert.equal(fs.readFileSync(marker, 'utf8'), nonce + '\n', 'User data must survive lifecycle operations.');
  assert.equal(hash(fs.readFileSync(path.join(dataDir, 'config.json'))), configHash, 'Existing configuration must not change during lifecycle operations.');
  if (contextFixture) {
    const config = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
    assert.equal(config.contexts.some(context => context.id === contextFixture.id && context.path === contextFixture.path), true, 'The managed context must survive lifecycle operations.');
    assert.equal(hash(fs.readFileSync(contextFixture.note)), contextFixture.noteHash, 'The user note must survive lifecycle operations.');
  }
}
async function createContextFixture() {
  const response = await probeFetch('http://127.0.0.1:' + ports.dashboard + '/api/contexts', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Native startup CI', description: 'Synthetic context retained across service lifecycle.' }),
    signal: AbortSignal.timeout(15000),
  });
  assert.equal(response.status, 201, 'The local API must create the synthetic managed context.');
  const value = await response.json();
  assert.equal(value.ok, true);
  const config = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
  const context = config.contexts.find(item => item.id === value.context.id);
  assert.ok(context, 'Created context must be present in saved configuration.');
  const managedRoot = fs.realpathSync(path.join(dataDir, 'vaults')) + path.sep;
  assert.equal(fs.realpathSync(context.path).startsWith(managedRoot), true, 'Only the fixture-managed context folder may receive a note.');
  const note = path.join(context.path, 'Retention.md');
  fs.writeFileSync(note, '# Retained note\n\nSynthetic startup check ' + nonce + '\n', { flag: 'wx' });
  contextFixture = { id: context.id, path: context.path, note, noteHash: hash(fs.readFileSync(note)) };
  configHash = hash(fs.readFileSync(path.join(dataDir, 'config.json')));
}
async function assertContextAvailable() {
  const response = await probeFetch('http://127.0.0.1:' + ports.dashboard + '/api/contexts', { signal: AbortSignal.timeout(3000) });
  assert.equal(response.status, 200);
  const value = await response.json();
  assert.equal(value.contexts.some(context => context.id === contextFixture.id), true, 'The running app must expose the same saved context after restart.');
}

function nativeSnapshot(id) {
  if (process.platform === 'linux') {
    const result = run('systemctl', ['--user', 'show', id, '--property=LoadState,ActiveState,UnitFileState,MainPID,FragmentPath'], { allowFailure: true });
    const fields = Object.fromEntries(result.stdout.trim().split('\n').filter(line => line.includes('=')).map(line => { const at = line.indexOf('='); return [line.slice(0, at), line.slice(at + 1)]; }));
    if (result.code !== 0 && fields.LoadState !== 'not-found') throw new Error('Could not inspect the user systemd manager: ' + result.detail);
    const file = registrationFile(id);
    const definition = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const nativeLoaded = Boolean(fields.LoadState) && fields.LoadState !== 'not-found';
    return { id, registered: Boolean(definition) || nativeLoaded, nativeLoaded, definitionPresent: Boolean(definition), enabled: fields.UnitFileState === 'enabled', running: fields.ActiveState === 'active', pid: Number(fields.MainPID || 0), definition, definitionHash: hash(definition), userScoped: fields.FragmentPath === file, loginConfigured: /WantedBy=default\.target/.test(definition) };
  }
  if (process.platform === 'darwin') {
    const domain = 'gui/' + process.getuid();
    const printed = run('launchctl', ['print', domain + '/' + id], { allowFailure: true });
    const file = registrationFile(id);
    const definition = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const plist = definition ? JSON.parse(run('plutil', ['-convert', 'json', '-o', '-', file]).stdout) : {};
    const disabled = run('launchctl', ['print-disabled', domain]).stdout;
    const override = new RegExp('"' + id.replace(/[.*+?^$()|[\]\\]/g, '\\$&') + '"\\s*=>\\s*true').test(disabled);
    const pid = Number(printed.stdout.match(/^\s*pid = (\d+)/m)?.[1] || 0);
    return { id, registered: Boolean(definition) || printed.code === 0, nativeLoaded: printed.code === 0, definitionPresent: Boolean(definition), enabled: Boolean(definition) && !override, running: printed.code === 0 && /state = running/.test(printed.stdout) && pid > 0, pid, definitionHash: hash(definition), userScoped: plist.Label === id && file.startsWith(path.join(os.homedir(), 'Library', 'LaunchAgents') + path.sep), loginConfigured: plist.RunAtLoad === true };
  }
  const source = '$task=Get-ScheduledTask -TaskName ' + ps(id) + " -TaskPath '\\' -ErrorAction SilentlyContinue;" +
    "if($null -eq $task){[pscustomobject]@{registered=$false}|ConvertTo-Json -Compress;exit 0};" +
    '$definition=Export-ScheduledTask -TaskName ' + ps(id) + " -TaskPath '\\';[xml]$doc=$definition;" +
    '$identity=[Security.Principal.WindowsIdentity]::GetCurrent();' +
    '$scheduler=New-Object -ComObject Schedule.Service;$scheduler.Connect();' +
    "$registered=$scheduler.GetFolder('\\').GetTask(" + ps(id) + ');$nativeRunLevel=$registered.Definition.Principal.RunLevel;' +
    "if($null -eq $nativeRunLevel){throw 'Registered task RunLevel is unavailable'};" +
    "function Resolve-AutostartCiSid([string]$value){if([string]::IsNullOrWhiteSpace($value)){return ''};if($value -match '^S-\\d-'){return ([Security.Principal.SecurityIdentifier]::new($value)).Value};return ([Security.Principal.NTAccount]::new($value)).Translate([Security.Principal.SecurityIdentifier]).Value};" +
    '$principalUser=[string]$doc.Task.Principals.Principal.UserId;$principalSid=Resolve-AutostartCiSid $principalUser;' +
    '$triggers=@($doc.Task.Triggers.LogonTrigger|ForEach-Object{[pscustomobject]@{userId=[string]$_.UserId;sid=(Resolve-AutostartCiSid ([string]$_.UserId));enabled=[string]$_.Enabled}});' +
    "[pscustomobject]@{registered=$true;enabled=($task.State -ne 'Disabled');running=($task.State -eq 'Running');definition=$definition;userId=$principalUser;principalSid=$principalSid;logonType=[string]$doc.Task.Principals.Principal.LogonType;runLevel=[string]$doc.Task.Principals.Principal.RunLevel;nativeRunLevel=$nativeRunLevel;currentName=$identity.Name;currentSid=$identity.User.Value;triggers=$triggers;timeLimit=[string]$doc.Task.Settings.ExecutionTimeLimit;disallowBattery=[string]$doc.Task.Settings.DisallowStartIfOnBatteries;stopBattery=[string]$doc.Task.Settings.StopIfGoingOnBatteries;multipleInstances=[string]$doc.Task.Settings.MultipleInstancesPolicy}|ConvertTo-Json -Depth 6 -Compress";
  const value = JSON.parse(powershell(source).stdout.trim());
  const currentSid = String(value.currentSid || '');
  const own = sid => typeof sid === 'string' && /^S-\d-/.test(currentSid) && sid === currentSid;
  const identityEvidence = { principalUserId: value.userId, principalSid: value.principalSid, currentSid, logonType: value.logonType, runLevel: value.runLevel, nativeRunLevel: value.nativeRunLevel, triggers: value.triggers, timeLimit: value.timeLimit, disallowBattery: value.disallowBattery, stopBattery: value.stopBattery, multipleInstances: value.multipleInstances };
  return { id, registered: value.registered === true, nativeLoaded: value.registered === true, definitionPresent: value.registered === true, enabled: value.enabled === true, running: value.running === true, pid: 0, definitionHash: hash(value.definition || ''), userScoped: own(value.principalSid) && value.logonType === 'InteractiveToken' && value.nativeRunLevel === 0 && (value.runLevel === '' || value.runLevel === 'LeastPrivilege'), loginConfigured: Array.isArray(value.triggers) && value.triggers.some(trigger => own(trigger.sid) && trigger.enabled !== 'false'), persistentSettings: value.timeLimit === 'PT0S' && value.disallowBattery === 'false' && value.stopBattery === 'false' && value.multipleInstances === 'IgnoreNew', identityEvidence };
}
function assertNativeRemoved(id) {
  const native = nativeSnapshot(id);
  assert.equal(native.registered, false, 'The owned native registration must be removed.');
  assert.equal(native.nativeLoaded, false, 'The native manager must no longer have the owned job loaded.');
  assert.equal(native.definitionPresent, false, 'The owned startup definition must be removed.');
}
function assertNative(id, expectedRunning) {
  const native = nativeSnapshot(id);
  report.nativeObservations.push({ serviceId: id, enabled: native.enabled, running: native.running, userScoped: native.userScoped, loginConfigured: native.loginConfigured, definitionSha256: native.definitionHash, identity: native.identityEvidence });
  assert.equal(native.registered, true, 'The native manager must have the registration.');
  assert.equal(native.enabled, true, 'The native startup registration must be enabled.');
  assert.equal(native.running, expectedRunning, 'Native running state must match the requested lifecycle.');
  assert.equal(native.userScoped, true, 'Native registration must target the current user and request least privileges.');
  assert.equal(native.loginConfigured, true, 'Native registration must contain the supported user-login configuration.');
  if (process.platform === 'win32') assert.equal(native.persistentSettings, true, 'Windows task must keep running on battery without a time limit or duplicate instances.');
  return native;
}

function createSentinel() {
  fs.writeFileSync(sentinelScript, [
    "import fs from 'node:fs';",
    "const [file,nonce]=process.argv.slice(2);let sequence=0;",
    "function beat(){fs.writeFileSync(file+'.new',JSON.stringify({nonce,pid:process.pid,sequence:++sequence,at:Date.now()}));fs.renameSync(file+'.new',file);}",
    "beat();const timer=setInterval(beat,250);",
    "process.on('SIGTERM',()=>{clearInterval(timer);process.exit(0)});",
  ].join('\n') + '\n', { flag: 'wx' });
  const args = [sentinelScript, heartbeatFile, nonce];
  if (process.platform === 'linux') {
    fs.mkdirSync(userUnitDir(), { recursive: true });
    fs.writeFileSync(registrationFile(sentinelId), '[Unit]\nDescription=ContextDock CI unrelated sentinel\n[Service]\nType=simple\nExecStart=' + [process.execPath, ...args].map(unitArg).join(' ') + '\nRestart=no\n[Install]\nWantedBy=default.target\n', { flag: 'wx' });
    sentinelCreated = true;
    run('systemctl', ['--user', 'daemon-reload']);
    run('systemctl', ['--user', 'enable', '--now', sentinelId]);
  } else if (process.platform === 'darwin') {
    fs.mkdirSync(path.dirname(registrationFile(sentinelId)), { recursive: true });
    const plist = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>' + xml(sentinelId) + '</string><key>ProgramArguments</key><array>' + [process.execPath, ...args].map(arg => '<string>' + xml(arg) + '</string>').join('') + '</array><key>RunAtLoad</key><true/><key>KeepAlive</key><false/></dict></plist>\n';
    fs.writeFileSync(registrationFile(sentinelId), plist, { flag: 'wx' });
    sentinelCreated = true;
    run('launchctl', ['bootstrap', 'gui/' + process.getuid(), registrationFile(sentinelId)]);
  } else {
    const source = '$name=' + ps(sentinelId) + ";if(Get-ScheduledTask -TaskName $name -TaskPath '\\' -ErrorAction SilentlyContinue){throw 'Sentinel name already exists'};" +
      '$user=[Security.Principal.WindowsIdentity]::GetCurrent().Name;' +
      '$action=New-ScheduledTaskAction -Execute ' + ps(process.execPath) + ' -Argument ' + ps(args.map(winArg).join(' ')) + ';' +
      '$trigger=New-ScheduledTaskTrigger -AtLogOn -User $user;' +
      "$principal=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited;" +
      "$settings=New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew;" +
      "Register-ScheduledTask -TaskName $name -TaskPath '\\' -Description " + ps('ContextDock synthetic sentinel ' + nonce) + " -Action $action -Trigger $trigger -Principal $principal -Settings $settings|Out-Null;";
    powershell(source);
    sentinelCreated = true;
    powershell('Start-ScheduledTask -TaskName ' + ps(sentinelId) + " -TaskPath '\\';");
  }
}
function heartbeat() {
  const value = JSON.parse(fs.readFileSync(heartbeatFile, 'utf8'));
  assert.equal(value.nonce, nonce);
  assert.equal(Date.now() - value.at < 4000, true, 'Unrelated sentinel must keep running.');
  return value;
}
async function sentinelUnchanged() {
  const current = heartbeat();
  const native = assertNative(sentinelId, true);
  assert.equal(current.pid, sentinelBaseline.pid, 'Unrelated sentinel must not be restarted.');
  assert.equal(native.definitionHash, sentinelBaseline.definitionHash, 'Unrelated native registration must not change.');
}
async function removeSentinel() {
  if (!sentinelCreated) return;
  if (process.platform === 'linux') {
    run('systemctl', ['--user', 'disable', '--now', sentinelId], { allowFailure: true });
    fs.rmSync(registrationFile(sentinelId), { force: true });
    run('systemctl', ['--user', 'daemon-reload']);
  } else if (process.platform === 'darwin') {
    run('launchctl', ['bootout', 'gui/' + process.getuid() + '/' + sentinelId], { allowFailure: true });
    fs.rmSync(registrationFile(sentinelId), { force: true });
  } else {
    powershell('$task=Get-ScheduledTask -TaskName ' + ps(sentinelId) + " -TaskPath '\\' -ErrorAction SilentlyContinue;if($task){if($task.Description -ne " + ps('ContextDock synthetic sentinel ' + nonce) + "){throw 'Sentinel ownership changed; left untouched'};Stop-ScheduledTask -InputObject $task;Unregister-ScheduledTask -InputObject $task -Confirm:$false;}");
  }
  assertNativeRemoved(sentinelId);
  if (fs.existsSync(heartbeatFile)) {
    await delay(750);
    const before = fs.readFileSync(heartbeatFile, 'utf8');
    await delay(1000);
    assert.equal(fs.readFileSync(heartbeatFile, 'utf8'), before, 'Own sentinel process must stop before fixture removal.');
  }
}

try {
  await check('Prepare real user manager and unrelated native sentinel', async () => {
    if (process.platform === 'linux') run('systemctl', ['--user', 'show-environment']);
    if (process.platform === 'darwin') run('launchctl', ['print', 'gui/' + process.getuid()]);
    ports = { dashboard: await freePort(), mcp: await freePort() };
    while (ports.mcp === ports.dashboard) ports.mcp = await freePort();
    createSentinel();
    const beat = await waitFor('sentinel heartbeat', () => heartbeat());
    const native = assertNative(sentinelId, true);
    sentinelBaseline = { pid: beat.pid, definitionHash: native.definitionHash };
  });
  await check('Advertised fresh installer registers and starts the selected instance', async () => {
    run(process.execPath, ['scripts/install.mjs', '--autostart', '--data-dir', dataDir, '--dashboard-port', String(ports.dashboard), '--mcp-port', String(ports.mcp)], { timeout: 120000 });
    const config = JSON.parse(fs.readFileSync(path.join(dataDir, 'config.json'), 'utf8'));
    instanceId = config.instanceId;
    assert.equal(typeof instanceId, 'string');
    assert.equal(config.dashboardPort, ports.dashboard);
    assert.equal(config.mcpPort, ports.mcp);
    configHash = hash(fs.readFileSync(path.join(dataDir, 'config.json')));
    const status = await waitFor('installed healthy service', () => {
      const current = service('status');
      return current.installed && current.enabled && current.running && current.healthy ? current : false;
    }, 60000);
    serviceId = status.serviceId;
    assert.equal(status.manager, { linux: 'systemd-user', darwin: 'launchd', win32: 'windows-task' }[process.platform]);
    const canonical = value => process.platform === 'win32' ? fs.realpathSync(value).toLowerCase() : fs.realpathSync(value);
    assert.equal(canonical(status.dataDir), canonical(dataDir));
    assertNative(serviceId, true);
    await healthy();
    await createContextFixture();
    await assertContextAvailable();
    preservedData();
    await sentinelUnchanged();
    report.selectedInstance = { serviceId, manager: status.manager, instanceId, ports };
  });
  await check('Repeated registration reuses the same instance and preserves existing data', async () => {
    const before = nativeSnapshot(serviceId).definitionHash;
    const beforePid = service('status').pid;
    assert.equal(Number.isInteger(beforePid) && beforePid > 0, true, 'The healthy runner must report its PID.');
    run(process.execPath, ['scripts/install.mjs', '--autostart', '--data-dir', dataDir], { timeout: 120000 });
    service('install');
    const status = service('status');
    assert.equal(status.serviceId, serviceId);
    assert.equal(status.pid, beforePid, 'Repeated setup must not restart an already healthy owned instance.');
    assert.equal(status.healthy, true);
    assert.equal(assertNative(serviceId, true).definitionHash, before);
    preservedData();
    await healthy();
    await assertContextAvailable();
    await sentinelUnchanged();
  });
  await check('Stop closes both listeners while keeping native startup enabled', async () => {
    service('stop');
    await waitFor('both listeners to close', stopped);
    const status = service('status');
    assert.equal(status.installed, true);
    assert.equal(status.enabled, true);
    assert.equal(status.running, false);
    assert.equal(status.healthy, false);
    assertNative(serviceId, false);
    preservedData();
    await sentinelUnchanged();
  });
  await check('Start restores the same context instance through the native manager', async () => {
    service('start');
    await waitFor('both instance health endpoints', healthy, 60000);
    const status = service('status');
    assert.equal(status.running, true);
    assert.equal(status.healthy, true);
    assert.equal(status.serviceId, serviceId);
    assertNative(serviceId, true);
    await assertContextAvailable();
    preservedData();
    await sentinelUnchanged();
  });
  await check('Uninstall removes only its registration and retains user data', async () => {
    service('uninstall');
    await waitFor('uninstalled listeners to close', stopped);
    const status = service('status');
    assert.equal(status.installed, false);
    assert.equal(status.enabled, false);
    assert.equal(status.running, false);
    assert.equal(status.healthy, false);
    assertNativeRemoved(serviceId);
    preservedData();
    await sentinelUnchanged();
    report.dataPreservedAfterUninstall = true;
    applicationRemoved = true;
  });
  report.status = 'PASS';
} catch (error) {
  report.status = 'FAIL';
  report.errors.push(error.message);
  report.failure = errorDetails(error);
  process.exitCode = 1;
} finally {
  report.cleanup = { applicationRemoved: false, sentinelRemoved: false, fixtureRemoved: false };
  try {
    if (!applicationRemoved && fs.existsSync(path.join(dataDir, 'config.json'))) service('uninstall');
    if (ports) await waitFor('owned fixture listeners to close during cleanup', stopped);
    report.cleanup.applicationRemoved = true;
  } catch (error) { report.errors.push('Application cleanup: ' + error.message); }
  try { await removeSentinel(); report.cleanup.sentinelRemoved = true; }
  catch (error) { report.errors.push('Sentinel cleanup: ' + error.message); }
  if (report.cleanup.applicationRemoved && report.cleanup.sentinelRemoved) {
    try { fs.rmSync(fixture, { recursive: true }); report.cleanup.fixtureRemoved = true; }
    catch (error) { report.errors.push('Fixture cleanup: ' + error.message); }
  }
  if (!Object.values(report.cleanup).every(Boolean)) { report.status = 'FAIL'; process.exitCode = 1; }
  report.finishedAt = new Date().toISOString();
  fs.writeFileSync(path.join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
  console.log(JSON.stringify({ status: report.status, checks: report.checks, errors: report.errors, cleanup: report.cleanup, actualOsRebootTested: false, actualUserLoginTested: false }, null, 2));
}
