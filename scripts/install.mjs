#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { nodeSupported } from './setup-lib.mjs'

if (!nodeSupported()) {
  console.error('Install Node.js 22.13 or newer from https://nodejs.org/ before continuing.')
  process.exit(1)
}
const root = fileURLToPath(new URL('../', import.meta.url))
console.log('Installing ContextDock dependencies into this checkout.')
const install = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['ci'], {
  cwd: root, stdio: 'inherit', shell: process.platform === 'win32', windowsHide: true,
})
if (install.error || install.status !== 0) {
  console.error('Dependency installation did not finish. Check npm/network access and run npm ci in this directory.')
  process.exit(1)
}
const setup = spawnSync(process.execPath, ['bin/contextdock.mjs', 'init', ...process.argv.slice(2)], {
  cwd: root, stdio: 'inherit',
})
if (setup.error || setup.status !== 0) process.exit(1)
console.log('\nInstallation complete. Run npm start to open your local dashboard.')
