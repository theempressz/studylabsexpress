import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promises as fs } from 'node:fs';
import { chromium } from 'playwright';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const port = 4175;
const baseUrl = `http://127.0.0.1:${port}`;
const configPath = path.join(rootDir, '.ui-smoke-test-config.json');
const server = spawn(process.execPath, ['server.mjs'], {
  cwd: rootDir,
  env: { ...process.env, TEST_CONTROLLER_PORT: String(port), TEST_CONTROLLER_CONFIG_PATH: configPath },
  stdio: ['ignore', 'pipe', 'pipe']
});
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      if ((await fetch(`${baseUrl}/api/state`)).ok) return;
    } catch { /* starting */ }
    await delay(100);
  }
  throw new Error('UI smoke-test server did not start.');
}

let browser;
try {
  await waitForServer();
  browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(baseUrl);
  await page.evaluate(() => localStorage.clear());
  await page.reload();
  await page.locator('#loadPresetButton').click();
  if (await page.locator('#setupSteps .step-card').count() !== 0)
    throw new Error('Generic starter unexpectedly contains setup automation.');
  if (await page.locator('#steps .step-card').count() !== 2)
    throw new Error('Viewport clicker starter did not load correctly.');
  if (await page.locator('#steps .step-card').first().locator('select').first().locator('option').count() < 20)
    throw new Error('Expanded action catalog is missing from the workflow editor.');
  await page.locator('#steps .step-card').first().locator('.step-actions button[title="Duplicate action"]').click();
  if (await page.locator('#steps .step-card').count() !== 3)
    throw new Error('Duplicate action did not create an editable copy.');

  await page.locator('#workflowName').fill('Workflow copy test');
  await page.locator('#savePresetButton').click();
  if (await page.locator('#presetSelect option').count() !== 6)
    throw new Error('Workflow copy was not saved to the library.');
  if (!(await page.locator('#selectedLoopPreview').innerText()).includes('Saved loop: Workflow copy test'))
    throw new Error('Saved-loop preview did not identify the selected loop.');
  await page.locator('#workflowName').fill('Workflow copy updated');
  if (!(await page.locator('#editorStatus').innerText()).includes('unsaved changes'))
    throw new Error('Loop editor did not show its unsaved-change state.');
  await page.locator('#updatePresetButton').click();
  if (!(await page.locator('#selectedLoopPreview').innerText()).includes('Workflow copy updated'))
    throw new Error('Updating the loaded loop did not refresh its preview.');
  await page.locator('#deletePresetButton').click();
  if (await page.locator('#presetSelect option').count() !== 5)
    throw new Error('Workflow copy was not deleted from the library.');

  await page.locator('#useSessionPlans').check();
  await page.locator('#addAssignmentButton').click();
  if (await page.locator('#sessionAssignments .assignment-row').count() !== 2)
    throw new Error('A second browser assignment was not added.');
  const assignmentRows = page.locator('#sessionAssignments .assignment-row');
  await assignmentRows.nth(0).locator('input[type="url"]').fill(`${baseUrl}/demo`);
  await assignmentRows.nth(0).locator('select').selectOption('element-clicker');
  await assignmentRows.nth(1).locator('input[type="url"]').fill(`${baseUrl}/demo`);
  await assignmentRows.nth(1).locator('select').selectOption('viewport-clicker');
  await page.locator('#saveButton').click();
  const assignmentConfig = await fetch(`${baseUrl}/api/config`).then(response => response.json());
  if (!assignmentConfig.useSessionPlans || assignmentConfig.sessionPlans.length !== 2)
    throw new Error('Browser assignments were not saved.');
  if (assignmentConfig.sessionPlans[0].workflowId === assignmentConfig.sessionPlans[1].workflowId)
    throw new Error('Different saved loops were not retained per browser.');
  await page.locator('#useSessionPlans').uncheck();

  await page.locator('#manualOnly').check();
  await page.locator('#saveButton').click();
  const saved = await fetch(`${baseUrl}/api/config`).then(response => response.json());
  if (saved.manualOnly !== true)
    throw new Error('Manual-session mode was not saved.');

  const liveConfig = {
    ...saved,
    targetUrl: `${baseUrl}/demo`,
    allowedHosts: ['127.0.0.1', 'localhost'],
    sessionCount: 1,
    iterations: 1,
    headless: true,
    manualOnly: false,
    manualSetup: true,
    setupSteps: [],
    steps: [{ type: 'wait', ms: 10 }]
  };
  await fetch(`${baseUrl}/api/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: liveConfig, permissionConfirmed: true })
  });
  await page.locator('#sessionGrid .session-card .badge').filter({ hasText: 'Awaiting User' }).waitFor();
  if (await page.locator('#applyWaitingButton').isDisabled())
    throw new Error('Workflow editor did not unlock while every live session was waiting.');
  if (await page.getByRole('button', { name: 'Pick viewport point in session 1' }).count() !== 1)
    throw new Error('Coordinate picker was not offered for the waiting live session.');
  await page.locator('#applyWaitingButton').click();
  await page.locator('#continueAllButton').click();
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const current = await fetch(`${baseUrl}/api/state`).then(response => response.json());
    if (!current.running) break;
    await delay(50);
  }
  console.log('PASS: Presets, expanded actions, duplication, live waiting-session editing, coordinate picker controls, and manual mode work in the UI.');
} finally {
  await browser?.close();
  server.kill('SIGTERM');
  await Promise.race([new Promise(resolve => server.once('exit', resolve)), delay(2500)]);
  await fs.rm(configPath, { force: true });
}
