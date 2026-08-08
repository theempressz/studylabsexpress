import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promises as fs } from 'node:fs';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const port = 4174;
const baseUrl = `http://127.0.0.1:${port}`;
const smokeConfigPath = path.join(rootDir, '.smoke-test-config.json');
const server = spawn(process.execPath, ['server.mjs'], {
  cwd: rootDir,
  env: {
    ...process.env,
    TEST_CONTROLLER_PORT: String(port),
    TEST_CONTROLLER_CONFIG_PATH: smokeConfigPath
  },
  stdio: ['ignore', 'pipe', 'pipe']
});

let serverOutput = '';
server.stdout.on('data', chunk => { serverOutput += chunk; });
server.stderr.on('data', chunk => { serverOutput += chunk; });

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

async function waitForServer() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/api/state`);
      if (response.ok) return;
    } catch { /* server is still starting */ }
    await delay(100);
  }
  throw new Error(`Controller did not start.\n${serverOutput}`);
}

async function post(pathname, body) {
  const response = await fetch(`${baseUrl}${pathname}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? `HTTP ${response.status}`);
  return payload;
}

async function waitForCompletion() {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const state = await fetch(`${baseUrl}/api/state`).then(response => response.json());
    if (!state.running) return state;
    await delay(100);
  }
  throw new Error('Six-session smoke test timed out.');
}

async function waitForState(predicate, description) {
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const current = await fetch(`${baseUrl}/api/state`).then(response => response.json());
    if (predicate(current)) return current;
    await delay(100);
  }
  throw new Error(`Timed out waiting for ${description}.`);
}

try {
  await waitForServer();
  let missingHostRejected = false;
  try {
    await post('/api/start', {
      config: {
        targetUrl: 'https://example.com',
        allowedHosts: ['localhost'],
        sessionCount: 1,
        iterations: 1,
        steps: [{ type: 'wait', ms: 1 }]
      },
      permissionConfirmed: true
    });
  } catch (error) {
    missingHostRejected = String(error.message).includes('Allowed game sites');
  }
  if (!missingHostRejected)
    throw new Error('Expected the controller to reject a target missing from Allowed game sites.');
  console.log('PASS: Targets missing from the user-managed allowlist are rejected before a browser starts.');

  const config = {
    targetUrl: `${baseUrl}/demo`,
    allowedHosts: ['127.0.0.1', 'localhost'],
    sessionCount: 6,
    iterations: 3,
    headless: true,
    staggerMs: 40,
    stepTimeoutMs: 5000,
    steps: [
      { type: 'click', selector: "[data-test='prepare']" },
      { type: 'fill', selector: "[data-test='message']", value: 'Authorized @test {{session}}/{{iteration}}' },
      { type: 'click', selector: "[data-test='message']" },
      { type: 'fill', selector: '', value: '@blank-selector-{{session}}-{{iteration}}' },
      { type: 'fill', selector: '@focused-{{session}}-{{iteration}}', value: '' },
      { type: 'click', selector: "[data-test='submit']" },
      { type: 'assertText', selector: "[data-test='result']", value: '@focused-' }
    ]
  };
  await post('/api/start', { config, permissionConfirmed: true });
  const result = await waitForCompletion();
  const errors = result.sessions.filter(session => session.status === 'error');
  if (result.status !== 'complete')
    throw new Error(`Expected complete, received ${result.status}.`);
  if (result.sessions.length !== 6)
    throw new Error(`Expected 6 sessions, received ${result.sessions.length}.`);
  if (result.completedIterations !== 18)
    throw new Error(`Expected 18 completed workflows, received ${result.completedIterations}.`);
  if (errors.length)
    throw new Error(`${errors.length} session(s) failed.`);
  console.log('PASS: 6 isolated sessions completed 18 local workflows with no errors.');

  const actionConfig = {
    ...config,
    sessionCount: 1,
    iterations: 1,
    staggerMs: 0,
    steps: [
      { type: 'fill', selector: "[data-test='message']", value: 'temporary' },
      { type: 'clear', selector: "[data-test='message']" },
      { type: 'typeText', selector: "[data-test='message']", value: 'typed text', ms: 1 },
      { type: 'focus', selector: "[data-test='message']" },
      { type: 'press', selector: "[data-test='message']", key: 'End' },
      { type: 'pressPageKey', key: 'Escape' },
      { type: 'select', selector: "[data-test='select']", value: 'two' },
      { type: 'check', selector: "[data-test='checkbox']" },
      { type: 'uncheck', selector: "[data-test='checkbox']" },
      { type: 'hover', selector: "[data-test='hover-target']" },
      { type: 'waitForText', selector: "[data-test='result']", value: 'Hovered' },
      { type: 'doubleClick', selector: "[data-test='point-target']" },
      { type: 'waitForText', selector: "[data-test='result']", value: 'Double clicked' },
      { type: 'rightClick', selector: "[data-test='point-target']" },
      { type: 'waitForText', selector: "[data-test='result']", value: 'Right clicked' },
      { type: 'mouseMove', x: 1170, y: 708 },
      { type: 'clickPoint', x: 1170, y: 708, button: 'left' },
      { type: 'waitForText', selector: "[data-test='result']", value: 'Point clicked' },
      { type: 'dragDrop', selector: "[data-test='drag-source']", value: "[data-test='drag-target']" },
      { type: 'waitForText', selector: "[data-test='result']", value: 'Dropped' },
      { type: 'scrollBy', x: 0, y: 100 },
      { type: 'scrollIntoView', selector: "[data-test='scroll-target']" },
      { type: 'waitForElement', selector: "[data-test='scroll-target']", state: 'visible' },
      { type: 'assertVisible', selector: "[data-test='scroll-target']" },
      { type: 'assertHidden', selector: "[data-test='hidden-target']" }
    ]
  };
  await post('/api/start', { config: actionConfig, permissionConfirmed: true });
  const actionResult = await waitForCompletion();
  if (actionResult.status !== 'complete' || actionResult.completedIterations !== 1)
    throw new Error(`Expanded action workflow failed: status=${actionResult.status}.`);
  console.log('PASS: Mouse, viewport, form, keyboard, wait, scroll, drag, and check actions executed successfully.');

  const assignedConfig = {
    ...config,
    sessionCount: 1,
    manualSetup: false,
    useSessionPlans: true,
    sessionPlans: [
      {
        name: 'Game A', targetUrl: `${baseUrl}/demo`, workflowId: 'loop-a', workflowName: 'Loop A', iterations: 2,
        setupSteps: [], steps: [{ type: 'wait', ms: 5 }]
      },
      {
        name: 'Game B', targetUrl: `${baseUrl}/demo`, workflowId: 'loop-b', workflowName: 'Loop B', iterations: 3,
        setupSteps: [], steps: [{ type: 'wait', ms: 5 }]
      }
    ]
  };
  await post('/api/start', { config: assignedConfig, permissionConfirmed: true });
  const assignedResult = await waitForCompletion();
  if (assignedResult.status !== 'complete' || assignedResult.completedIterations !== 5 || assignedResult.sessions.length !== 2)
    throw new Error(`Browser assignments failed: status=${assignedResult.status}, completed=${assignedResult.completedIterations}.`);
  if (assignedResult.sessions[0].workflowName !== 'Loop A' || assignedResult.sessions[1].workflowName !== 'Loop B')
    throw new Error('Browser assignments did not retain their selected loop names.');
  console.log('PASS: Different saved loops ran concurrently in independently assigned browser sessions.');

  const assignedManualConfig = {
    ...assignedConfig,
    manualSetup: true,
    sessionPlans: assignedConfig.sessionPlans.map(plan => ({ ...plan, iterations: 1 }))
  };
  await post('/api/start', { config: assignedManualConfig, permissionConfirmed: true });
  await waitForState(
    current => current.sessions.length === 2 && current.sessions.every(session => session.status === 'awaiting-user'),
    'assigned browsers to pause for manual positioning'
  );
  await post('/api/continue', { sessionId: 'all' });
  const assignedManualResult = await waitForCompletion();
  if (assignedManualResult.status !== 'complete' || assignedManualResult.completedIterations !== 2)
    throw new Error('Assigned loops did not continue from their manually positioned live pages.');
  console.log('PASS: Assigned saved loops continued from manually positioned live browser pages.');

  const inspectionConfig = {
    ...config,
    sessionCount: 1,
    iterations: 1,
    keepOpenAfterRun: true,
    steps: [{ type: 'wait', ms: 10 }]
  };
  await post('/api/start', { config: inspectionConfig, permissionConfirmed: true });
  const inspectionState = await waitForState(
    current => current.running && current.status === 'inspection' && current.sessions[0]?.status === 'complete',
    'completed session to remain open for inspection'
  );
  if (inspectionState.completedIterations !== 1)
    throw new Error('Inspection session did not complete its workflow.');
  const shown = await post('/api/show-session', { sessionId: 1 });
  if (shown.sessionId !== 1 || !String(shown.url).includes('/demo'))
    throw new Error('Show session did not return the retained live page.');
  await post('/api/stop', {});
  await waitForCompletion();
  console.log('PASS: Completed sessions stay open for inspection and Show session finds the retained page.');

  const stopConfig = {
    ...config,
    sessionCount: 3,
    iterations: 100,
    staggerMs: 0,
    steps: [{ type: 'wait', ms: 100 }]
  };
  await post('/api/start', { config: stopConfig, permissionConfirmed: true });
  await delay(350);
  await post('/api/stop', {});
  const stopped = await waitForCompletion();
  if (stopped.status !== 'stopped' || stopped.running)
    throw new Error(`Safe stop failed: status=${stopped.status}, running=${stopped.running}.`);
  console.log('PASS: Stop safely closed an active multi-session run.');

  const manualOnlyConfig = {
    ...config,
    allowedHosts: [],
    sessionCount: 2,
    manualOnly: true,
    manualSetup: false,
    setupSteps: [],
    steps: []
  };
  await post('/api/start', { config: manualOnlyConfig, permissionConfirmed: true });
  await waitForState(
    current => current.sessions.length === 2 && current.sessions.every(session => session.status === 'manual-ready'),
    'manual sessions to remain open without running actions'
  );
  await post('/api/stop', {});
  const manualOnlyStopped = await waitForCompletion();
  if (manualOnlyStopped.status !== 'stopped')
    throw new Error(`Manual-session Stop failed: status=${manualOnlyStopped.status}.`);
  console.log('PASS: Manual-session mode opens isolated sessions, runs no workflow, and stays open until Stop.');

  const manualConfig = {
    ...config,
    sessionCount: 3,
    iterations: 2,
    headless: true,
    manualSetup: true,
    staggerMs: 0,
    refreshEvery: 1,
    refreshWaitMs: 10,
    setupSteps: [
      { type: 'click', selector: "[data-test='prepare']" },
      { type: 'assertText', selector: '#prepared', value: 'Prepared: 1' }
    ]
  };
  await post('/api/start', { config: manualConfig, permissionConfirmed: true });
  await waitForState(
    current => current.sessions.length === 3 && current.sessions.every(session => session.status === 'awaiting-user'),
    'all sessions to pause for manual setup'
  );
  await post('/api/workflow', {
    iterations: 2,
    stepTimeoutMs: 5000,
    refreshEvery: 1,
    refreshWaitMs: 10,
    steps: [
      { type: 'fill', selector: "[data-test='message']", value: 'Edited while waiting {{session}}/{{iteration}}' },
      { type: 'click', selector: "[data-test='submit']" },
      { type: 'assertText', selector: "[data-test='result']", value: 'Edited while waiting' }
    ]
  });
  await post('/api/continue', { sessionId: 1 });
  await waitForState(
    current => current.sessions[0]?.status === 'complete' && current.sessions[1]?.status === 'awaiting-user',
    'one session to continue independently'
  );
  await post('/api/continue', { sessionId: 'all' });
  const manualResult = await waitForCompletion();
  if (manualResult.status !== 'complete' || manualResult.completedIterations !== 6)
    throw new Error(`Manual setup flow failed: status=${manualResult.status}, completed=${manualResult.completedIterations}.`);
  console.log('PASS: Live workflow editing, review pause, per-session/Continue-all controls, repeated loop, and interval refresh all worked.');
} finally {
  server.kill('SIGTERM');
  await Promise.race([new Promise(resolve => server.once('exit', resolve)), delay(2500)]);
  await fs.rm(smokeConfigPath, { force: true });
}
