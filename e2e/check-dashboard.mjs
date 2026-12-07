// External CI only. This never connects to an existing desktop/browser session.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

if (process.env.GITHUB_ACTIONS !== 'true' || process.env.RUNNER_ENVIRONMENT !== 'github-hosted') {
  throw new Error('This synthetic browser check runs only on a GitHub-hosted Actions runner.');
}

const root = process.cwd();
const artifacts = resolve(root, '.work/ui-ci-artifacts');
await mkdir(artifacts, { recursive: true });
const dataDir = await mkdtemp(resolve(root, '.work/ui-ci-data-'));
const base = 'http://127.0.0.1:43150';
const report = {
  environment: 'EXTERNAL_GITHUB_HOSTED_CI',
  physicalDeviceBrowserTested: false,
  commit: process.env.GITHUB_SHA || null,
  startedAt: new Date().toISOString(), checks: [], screenshots: [], errors: [],
};
const browserErrors = [];
let server, browser, context, page;
let serverOutput = '';
let serverExited;
let serverSpawnError;

async function step(name, run) {
  const started = Date.now();
  try {
    await run();
    report.checks.push({ name, status: 'PASS', durationMs: Date.now() - started });
    console.log('PASS ' + name);
  } catch (error) {
    report.checks.push({ name, status: 'FAIL', durationMs: Date.now() - started });
    throw error;
  }
}

async function eventually(check, message, timeout = 15000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) {
    if (await check()) return;
    await delay(100);
  }
  throw new Error(message);
}

async function textIncludes(selector, text) {
  await eventually(async () => (await page.locator(selector).textContent().catch(() => ''))?.includes(text),
    'Expected ' + selector + ' to contain: ' + text);
}

async function heading(text) {
  await page.getByRole('heading', { level: 1, name: text, exact: true }).waitFor();
}

async function navigate(section, title) {
  const menu = page.locator('#mobile-menu');
  if (await menu.isVisible() && await menu.getAttribute('aria-expanded') !== 'true') await menu.click();
  await page.locator('#sidebar .nav-item[data-nav="' + section + '"]').click();
  await heading(title);
}

async function noOverflow(label) {
  const widths = await page.evaluate(() => ({
    viewport: innerWidth,
    page: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
  }));
  assert.ok(widths.page <= widths.viewport + 1, label + ': horizontal overflow ' + JSON.stringify(widths));
}

async function screenshot(name) {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForFunction(() => window.scrollY === 0);
  await noOverflow(name);
  await page.screenshot({ path: join(artifacts, name + '.png'), fullPage: true, animations: 'disabled' });
  report.screenshots.push(name + '.png');
}

async function portAvailable(port) {
  await new Promise((resolvePromise, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(port, '127.0.0.1', () => probe.close(resolvePromise));
  });
}

async function stopOwnedServer() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return;
  server.kill('SIGTERM');
  const stopped = await Promise.race([serverExited.then(() => true), delay(5000).then(() => false)]);
  if (!stopped) {
    server.kill('SIGKILL');
    const killed = await Promise.race([serverExited.then(() => true), delay(3000).then(() => false)]);
    if (!killed) throw new Error('The owned fixture process did not confirm exit; its data was retained.');
  }
}

try {
  await step('Start isolated CLI fixture', async () => {
    await portAvailable(43150);
    await portAvailable(43151);
    server = spawn(process.execPath, ['bin/contextdock.mjs', 'start', '--data-dir', dataDir,
      '--dashboard-port', '43150', '--mcp-port', '43151'], {
      cwd: root, stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CONTEXTDOCK_DATA_DIR: dataDir },
    });
    serverExited = new Promise(resolvePromise => server.once('exit', resolvePromise));
    server.on('error', error => { serverSpawnError = error; });
    for (const stream of [server.stdout, server.stderr]) stream.on('data', chunk => {
      serverOutput = (serverOutput + String(chunk)).slice(-100000);
    });
    await eventually(async () => {
      if (serverSpawnError) throw serverSpawnError;
      if (server.exitCode !== null) throw new Error('Fixture exited before becoming ready: ' + server.exitCode);
      try {
        const response = await fetch(base + '/health', { signal: AbortSignal.timeout(1000) });
        const body = await response.json();
        return response.ok && body.app === 'contextdock' && body.role === 'dashboard' && body.ok === true;
      } catch { return false; }
    }, 'Fixture did not become healthy', 30000);
    browser = await chromium.launch({ headless: true });
    context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
    await context.tracing.start({ screenshots: true, snapshots: true, sources: true });
    page = await context.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror', error => browserErrors.push('pageerror: ' + error.message));
    page.on('console', message => {
      if (message.type() === 'error') browserErrors.push('console: ' + message.text());
    });
    page.on('response', response => {
      if (response.url().startsWith(base + '/api/') && response.status() >= 400)
        browserErrors.push('HTTP ' + response.status() + ' ' + new URL(response.url()).pathname);
    });
    await page.goto(base, { waitUntil: 'networkidle' });
  });

  await step('First-run setup and keyboard entry', async () => {
    await heading('Give your AI a place to remember.');
    await screenshot('desktop-01-setup');
    await page.keyboard.press('Tab');
    assert.equal(await page.locator('.skip-link').evaluate(el => el === document.activeElement), true,
      'The first keyboard stop should be Skip to content');
    assert.equal(await page.locator('.skip-link').evaluate(el => el.matches(':focus-visible')), true);
    await page.locator('#context-name').fill('CI workspace — synthetic');
    await page.locator('#context-description').fill('A disposable workspace for dashboard acceptance checks.');
    await page.locator('#setup-form button[type="submit"]').click();
    await heading('CI workspace — synthetic');
    assert.match(await page.locator('#context-select').inputValue(), /^ctx_/);
  });

  const path = 'Projects/Atlas.md';
  const content = '# Atlas relay\n\nThe Atlas project uses English for documentation.\n\nThis note is synthetic CI data.\n';
  const updated = content + '\nDecision: review context before publishing.\n';
  await step('Create, save, reopen, and update a note', async () => {
    await navigate('library', 'Your library');
    await page.getByRole('button', { name: 'New note', exact: true }).click();
    await page.locator('#note-path').fill(path);
    await page.locator('#note-content').fill(content);
    await page.locator('#note-form button[type="submit"]').click();
    await heading('Atlas.md');
    await textIncludes('#toast-region', 'Note saved');
    await page.locator('[data-action="close-editor"]').click();
    await heading('Your library');
    await page.locator('#source-list [data-action="open-file"][data-path="' + path + '"]').click();
    assert.equal(await page.locator('#note-content').inputValue(), content);
    await page.locator('#note-content').fill(updated);
    await page.locator('#note-form button[type="submit"]').click();
    await textIncludes('.editor-actions', 'Version 2');
    await page.locator('[data-action="file-history"]').click();
    await textIncludes('.history-list', 'Version 1');
    assert.equal(await page.locator('#note-content').inputValue(), updated);
    await screenshot('desktop-02-note');
  });

  await step('Unsaved edits require a reversible confirmation', async () => {
    await page.locator('#note-content').fill(updated + '\nUnsaved draft');
    await page.locator('#sidebar .nav-item[data-nav="library"]').click();
    const dialog = page.locator('#confirm-dialog');
    await dialog.waitFor({ state: 'visible' });
    assert.equal(await dialog.getByRole('button', { name: 'Cancel', exact: true }).evaluate(el => el === document.activeElement), true);
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await page.locator('#note-content').inputValue(), updated + '\nUnsaved draft');
    await page.locator('#note-content').fill(updated);
    await page.locator('#note-form button[type="submit"]').click();
    await textIncludes('.editor-actions', 'Version 3');
  });

  await step('Upload a Unicode file and search library contents', async () => {
    await navigate('library', 'Your library');
    await page.locator('#file-upload').setInputFiles({
      name: 'Unicode.txt', mimeType: 'text/plain', buffer: Buffer.from('Café — Atlas upload.\nこんにちは世界\n'),
    });
    await textIncludes('#toast-region', 'added to your library');
    await page.locator('#file-query').fill('Café');
    await page.locator('#file-search-form button[type="submit"]').click();
    const uploaded = page.locator('#source-list [data-action="open-file"]').filter({ hasText: 'Unicode.txt' });
    await uploaded.click();
    assert.equal(await page.locator('#note-content').inputValue(), 'Café — Atlas upload.\nこんにちは世界\n');
  });

  await step('Knowledge results carry a source and reopen the original note', async () => {
    await navigate('search', 'Find the context you need');
    assert.equal(await page.locator('#semantic-search').isDisabled(), true);
    await page.locator('#knowledge-query').fill('Atlas');
    await page.locator('#search-form button[type="submit"]').click();
    const result = page.locator('.search-result').filter({ hasText: 'Atlas.md' }).first();
    await result.waitFor();
    assert.ok((await result.locator('.citation').textContent()).includes('Atlas.md'));
    await screenshot('desktop-03-search');
    await result.getByRole('button', { name: 'Open source', exact: true }).click();
    await heading('Atlas.md');
    assert.equal(await page.locator('#note-content').inputValue(), updated);
  });

  await step('Propose, review, and remember a sourced fact', async () => {
    await navigate('memory', 'Memory, with a paper trail');
    await page.locator('[data-action="toggle-memory-form"]').first().click();
    await page.locator('#memory-subject').fill('Atlas project');
    await page.locator('#memory-predicate').fill('documentation_language');
    await page.locator('#memory-value').fill('English');
    await page.locator('#memory-source').fill(path + '#L3');
    await page.locator('#memory-form button[type="submit"]').click();
    const candidate = page.locator('.memory-card').filter({ hasText: 'Atlas project' });
    await textIncludes('#memory-panel', 'English');
    await candidate.locator('[data-action="approve-memory"]').click();
    await page.locator('#memory-facts-tab').click();
    await textIncludes('#memory-panel', 'English');
    await textIncludes('#memory-panel', 'Atlas.md');
    await screenshot('desktop-04-memory');
  });

  await step('Connection instructions expose a context address without credentials', async () => {
    await navigate('connections', 'Connect your AI tools');
    await textIncludes('.connection-grid', 'http://127.0.0.1:43151/mcp/ctx_');
    assert.equal(await page.locator('[data-action="copy-remote"]').isDisabled(), true);
    assert.equal(await page.locator('#pairing-password, #bearer-token').count(), 0);
    await page.locator('[data-client="gemini-cli"]').click();
    await textIncludes('.connection-detail', 'Gemini');
    await screenshot('desktop-05-connections');
    // Intentionally do not reveal generated secrets: traces include network bodies.
  });

  await step('Settings retain local defaults and clear an unsaved provider key', async () => {
    await navigate('settings', 'Workspace settings');
    assert.equal(await page.locator('#embedding-provider').inputValue(), 'none');
    await page.locator('#embedding-provider').selectOption('openai');
    await page.locator('#embedding-key').fill('synthetic-unsaved-value-not-a-real-key');
    await page.locator('#embedding-provider').selectOption('nvidia');
    assert.equal(await page.locator('#embedding-key').inputValue(), '');
    await page.locator('#embedding-provider').selectOption('none');
    await page.locator('#settings-form button[type="submit"]').click();
    await textIncludes('#toast-region', 'Search settings saved');
    await page.locator('#edit-context-description').fill('Synthetic context, updated through the dashboard.');
    await page.locator('#context-settings-form button[type="submit"]').click();
    await textIncludes('#toast-region', 'Context details saved');
    await page.locator('[data-action="reindex"]').click();
    await textIncludes('#reindex-status', 'Index rebuilt');
    await navigate('overview', 'CI workspace — synthetic');
    await textIncludes('.page-heading', 'Synthetic context, updated through the dashboard.');
    await screenshot('desktop-06-overview');
  });

  await step('Mobile navigation, focus containment, and layout', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload({ waitUntil: 'networkidle' });
    await heading('CI workspace — synthetic');
    assert.equal(await page.locator('#sidebar').evaluate(el => el.inert), true);
    await screenshot('mobile-01-overview');
    await page.locator('#mobile-menu').click();
    assert.equal(await page.locator('#mobile-menu').getAttribute('aria-expanded'), 'true');
    assert.equal(await page.locator('#sidebar').evaluate(el => el.inert), false);
    await page.keyboard.press('Escape');
    assert.equal(await page.locator('#sidebar').evaluate(el => el.inert), true);
    await navigate('library', 'Your library');
    await screenshot('mobile-02-library');
    await navigate('search', 'Find the context you need');
    await noOverflow('mobile search');
    await navigate('memory', 'Memory, with a paper trail');
    await noOverflow('mobile memory');
    await navigate('connections', 'Connect your AI tools');
    await screenshot('mobile-03-connections');
    await navigate('settings', 'Workspace settings');
    await screenshot('mobile-04-settings');
  });

  await step('No browser exceptions or failed dashboard requests', async () => {
    assert.deepEqual(browserErrors, []);
  });
  report.status = 'PASS';
} catch (error) {
  report.status = 'FAIL';
  report.errors.push(error.stack || String(error));
  process.exitCode = 1;
  console.error(error.stack || error);
  if (page && !page.isClosed()) {
    await page.screenshot({ path: join(artifacts, 'failure.png'), fullPage: true }).catch(() => {});
    await writeFile(join(artifacts, 'failure-url.txt'), page.url()).catch(() => {});
  }
} finally {
  report.browserErrors = browserErrors;
  const failedCleanup = (label, error) => {
    report.status = 'FAIL';
    process.exitCode = 1;
    report.errors.push(label + ': ' + error.message);
  };
  if (context) await context.tracing.stop({ path: join(artifacts, 'trace.zip') }).catch(error => {
    failedCleanup('Trace could not be saved', error);
  });
  if (browser) await browser.close().catch(error => failedCleanup('Browser cleanup failed', error));
  let serverStopped = false;
  try { await stopOwnedServer(); serverStopped = true; }
  catch (error) { failedCleanup('Server cleanup failed', error); }
  if (serverStopped) await rm(dataDir, { recursive: true, force: true })
    .catch(error => failedCleanup('Synthetic data cleanup failed', error));
  report.fixtureProcessStopped = serverStopped;
  report.finishedAt = new Date().toISOString();
  await writeFile(join(artifacts, 'server.log'), serverOutput);
  await writeFile(join(artifacts, 'report.json'), JSON.stringify(report, null, 2) + '\n');
}
