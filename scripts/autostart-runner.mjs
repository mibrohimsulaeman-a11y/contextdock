import fs from 'node:fs'
import { createServer } from 'node:net'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { readPrivateJson, writePrivateJson, readManifest, controlRequest } from './autostart.mjs'

export async function run(manifestPath) {
  const plan = readPrivateJson(manifestPath)
  if (!plan || plan.kind !== 'contextdock-autostart' || plan.version !== 1 || plan.manifestPath !== manifestPath || plan.platform !== process.platform) throw new Error('Invalid autostart manifest.')
  const { loadConfig } = await import('../src/config.mjs')
  const config = loadConfig({ dataDir: plan.dataDir, create: false })
  if (!config || config.instanceId !== plan.instanceId || fs.realpathSync.native(config.dataDir) !== plan.dataDir) throw new Error('Autostart configuration does not match this instance.')
  readManifest(plan)
  if (await controlRequest(plan)) throw new Error('This managed ContextDock instance is already running.')

  const { startServer } = await import('../src/server.mjs')
  const app = await startServer({ dataDir: plan.dataDir, dashboardPort: config.dashboardPort, mcpPort: config.mcpPort })
  const token = randomBytes(32).toString('hex')
  const sockets = new Set()
  let closing = false, control
  const identity = { ok: true, serviceId: plan.serviceId, instanceId: plan.instanceId, pid: process.pid }
  const removeRuntime = () => {
    const saved = readPrivateJson(plan.runtimePath)
    if (saved?.token === token) fs.unlinkSync(plan.runtimePath)
  }
  const shutdown = async () => {
    if (closing) return
    closing = true
    for (const socket of sockets) socket.end()
    const controlClosed = new Promise(resolve => control.close(resolve))
    await app.close()
    for (const socket of sockets) socket.destroy()
    await controlClosed
    removeRuntime()
  }
  const fail = error => { console.error('ContextDock autostart: ' + error.message); process.exitCode = 1 }

  // This is a private, authenticated local control socket, not an HTTP endpoint.
  control = createServer(socket => {
    sockets.add(socket)
    socket.setTimeout(2000, () => socket.destroy())
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    let input = '', handled = false
    socket.on('data', chunk => {
      if (handled) return
      input += chunk.toString('utf8')
      if (input.length > 2048) return socket.destroy()
      if (!input.includes('\n')) return
      handled = true
      let request
      try { request = JSON.parse(input.slice(0, input.indexOf('\n'))) } catch { return socket.destroy() }
      if (closing || !request || typeof request !== 'object' || Array.isArray(request) ||
          request.origin || request.Origin || typeof request.token !== 'string' || !/^[a-f0-9]{64}$/.test(request.token) ||
          !timingSafeEqual(Buffer.from(token), Buffer.from(request.token)) || request.serviceId !== plan.serviceId ||
          request.instanceId !== plan.instanceId || !['status', 'stop'].includes(request.command)) return socket.destroy()
      socket.end(JSON.stringify(identity) + '\n', () => {
        if (request.command === 'stop') shutdown().catch(fail)
      })
    })
  })
  try {
    await new Promise((resolve, reject) => { control.once('error', reject); control.listen(0, '127.0.0.1', resolve) })
    writePrivateJson(plan.runtimePath, { kind: plan.kind, version: 1, serviceId: plan.serviceId, instanceId: plan.instanceId, pid: process.pid, port: control.address().port, token })
  } catch (error) { await shutdown(); throw error }
  process.once('SIGINT', () => shutdown().catch(fail))
  process.once('SIGTERM', () => shutdown().catch(fail))
  return { close: shutdown }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 4 || process.argv[2] !== '--manifest') {
    console.error('ContextDock autostart runner requires --manifest PATH. Use the service command to manage it.')
    process.exitCode = 1
  } else run(process.argv[3]).catch(error => { console.error('ContextDock autostart: ' + error.message); process.exitCode = 1 })
}
