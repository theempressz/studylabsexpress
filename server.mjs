import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chromium } from 'playwright';

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(rootDir, 'public');
const artifactDir = path.join(rootDir, 'artifacts');
const configPath = process.env.TEST_CONTROLLER_CONFIG_PATH
  ? path.resolve(process.env.TEST_CONTROLLER_CONFIG_PATH)
  : path.join(rootDir, 'controller-config.json');
const host = '127.0.0.1';
const port = clampNumber(process.env.TEST_CONTROLLER_PORT, 1024, 65535, 4173);

const DEFAULT_CONFIG = {
  targetUrl: `http://${host}:${port}/demo`,
  allowedHosts: ['127.0.0.1', 'localhost'],
  sessionCount: 6,
  iterations: 3,
  headless: false,
  manualSetup: true,
  manualOnly: false,
  keepOpenAfterRun: false,
  useSessionPlans: false,
  sessionPlans: [],
  staggerMs: 150,
  stepTimeoutMs: 10000,
  refreshEvery: 0,
  refreshWaitMs: 1000,
  setupSteps: [],
  steps: [
    { type: 'click', selector: "[data-test='prepare']" },
    { type: 'fill', selector: "[data-test='message']", value: 'Authorized test from session {{session}}, run {{iteration}}' },
    { type: 'click', selector: "[data-test='submit']" },
    { type: 'wait', ms: 200 },
    { type: 'assertText', selector: "[data-test='result']", value: 'Authorized test' }
  ]
};

const mimeTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.svg', 'image/svg+xml']
]);

let savedConfig = await loadConfig();
const clients = new Set();
let browser = null;
let activeContexts = new Map();
let activePages = new Map();
let pickingSessions = new Set();
let readySessions = new Set();
let readyWaiters = new Map();
let inspectionWaiters = new Map();
let activeRunConfig = null;
let activeSessionConfigs = new Map();
let stopRequested = false;
let runPromise = null;
let state = createIdleState();

function clampNumber(value, minimum, maximum, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(maximum, Math.max(minimum, Math.round(number)));
}

function normalizeHost(value) {
  return String(value ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
}

function normalizeStep(rawStep) {
  const allowedTypes = new Set([
    'click', 'doubleClick', 'rightClick', 'clickPoint', 'mouseMove',
    'fill', 'typeText', 'clear', 'select', 'check', 'uncheck',
    'press', 'pressPageKey', 'hover', 'focus', 'dragDrop',
    'wait', 'waitForElement', 'waitForText',
    'scrollBy', 'scrollIntoView',
    'reload', 'goBack', 'goForward',
    'assertText', 'assertVisible', 'assertHidden', 'screenshot'
  ]);
  const type = allowedTypes.has(rawStep?.type) ? rawStep.type : 'wait';
  const allowedStates = new Set(['visible', 'hidden', 'attached', 'detached']);
  const allowedButtons = new Set(['left', 'right', 'middle']);
  return {
    type,
    selector: String(rawStep?.selector ?? '').trim().slice(0, 1000),
    value: String(rawStep?.value ?? '').slice(0, 10000),
    key: String(rawStep?.key ?? 'Enter').trim().slice(0, 80) || 'Enter',
    ms: clampNumber(rawStep?.ms, 0, 60000, 250),
    x: clampNumber(rawStep?.x, -100000, 100000, 0),
    y: clampNumber(rawStep?.y, -100000, 100000, 0),
    state: allowedStates.has(rawStep?.state) ? rawStep.state : 'visible',
    button: allowedButtons.has(rawStep?.button) ? rawStep.button : 'left'
  };
}

function normalizeConfig(raw = {}) {
  const allowedHosts = Array.from(new Set(
    (Array.isArray(raw.allowedHosts) ? raw.allowedHosts : DEFAULT_CONFIG.allowedHosts)
      .map(normalizeHost)
      .filter(Boolean)
  )).slice(0, 50);
  const rawSteps = Array.isArray(raw.steps) ? raw.steps : DEFAULT_CONFIG.steps;
  const config = {
    targetUrl: String(raw.targetUrl ?? DEFAULT_CONFIG.targetUrl).trim().slice(0, 2048),
    allowedHosts: allowedHosts.length ? allowedHosts : [...DEFAULT_CONFIG.allowedHosts],
    sessionCount: clampNumber(raw.sessionCount, 1, 12, DEFAULT_CONFIG.sessionCount),
    iterations: clampNumber(raw.iterations, 1, 1000, DEFAULT_CONFIG.iterations),
    headless: raw.headless !== false,
    manualSetup: raw.manualSetup === true,
    manualOnly: raw.manualOnly === true,
    keepOpenAfterRun: raw.keepOpenAfterRun === true,
    useSessionPlans: raw.useSessionPlans === true,
    staggerMs: clampNumber(raw.staggerMs, 0, 10000, DEFAULT_CONFIG.staggerMs),
    stepTimeoutMs: clampNumber(raw.stepTimeoutMs, 1000, 60000, DEFAULT_CONFIG.stepTimeoutMs),
    refreshEvery: clampNumber(raw.refreshEvery, 0, 1000, DEFAULT_CONFIG.refreshEvery),
    refreshWaitMs: clampNumber(raw.refreshWaitMs, 0, 60000, DEFAULT_CONFIG.refreshWaitMs),
    setupSteps: (Array.isArray(raw.setupSteps) ? raw.setupSteps : DEFAULT_CONFIG.setupSteps).slice(0, 30).map(normalizeStep),
    steps: rawSteps.slice(0, 30).map(normalizeStep)
  };
  config.sessionPlans = (Array.isArray(raw.sessionPlans) ? raw.sessionPlans : []).slice(0, 12).map((plan, index) => ({
    name: String(plan?.name ?? `Session ${index + 1}`).trim().slice(0, 80) || `Session ${index + 1}`,
    targetUrl: String(plan?.targetUrl ?? config.targetUrl).trim().slice(0, 2048),
    workflowId: String(plan?.workflowId ?? '').slice(0, 120),
    workflowName: String(plan?.workflowName ?? 'Saved workflow').trim().slice(0, 80) || 'Saved workflow',
    iterations: clampNumber(plan?.iterations, 1, 1000, config.iterations),
    stepTimeoutMs: clampNumber(plan?.stepTimeoutMs, 1000, 60000, config.stepTimeoutMs),
    refreshEvery: clampNumber(plan?.refreshEvery, 0, 1000, config.refreshEvery),
    refreshWaitMs: clampNumber(plan?.refreshWaitMs, 0, 60000, config.refreshWaitMs),
    setupSteps: (Array.isArray(plan?.setupSteps) ? plan.setupSteps : config.setupSteps).slice(0, 30).map(normalizeStep),
    steps: (Array.isArray(plan?.steps) ? plan.steps : config.steps).slice(0, 30).map(normalizeStep)
  }));
  config.useSessionPlans = config.useSessionPlans && config.sessionPlans.length > 0;
  return config;
}

function buildSessionConfigs(config) {
  if (!config.useSessionPlans)
    return Array.from({ length: config.sessionCount }, () => ({ ...config, useSessionPlans: false, sessionPlans: [] }));
  return config.sessionPlans.map(plan => ({
    ...config,
    ...plan,
    sessionCount: 1,
    useSessionPlans: false,
    sessionPlans: []
  }));
}

async function loadConfig() {
  try {
    return normalizeConfig(JSON.parse(await fs.readFile(configPath, 'utf8')));
  } catch {
    return normalizeConfig(DEFAULT_CONFIG);
  }
}

async function saveConfig(config) {
  savedConfig = normalizeConfig(config);
  await fs.writeFile(configPath, `${JSON.stringify(savedConfig, null, 2)}\n`, 'utf8');
  return savedConfig;
}

function validateAuthorizedTarget(config) {
  let target;
  try {
    target = new URL(config.targetUrl);
  } catch {
    throw new Error('Target URL is not valid. Include http:// or https://.');
  }
  if (!['http:', 'https:'].includes(target.protocol))
    throw new Error('Only http:// and https:// test targets are supported.');
  if (target.username || target.password)
    throw new Error('Credentials cannot be embedded in the target URL.');
  if (!config.manualOnly && !config.allowedHosts.includes(normalizeHost(target.hostname)))
    throw new Error(`Add “${target.hostname}” to Allowed game sites, then save and start again.`);
  return target;
}

function validateRunConfiguration(config) {
  const sessionConfigs = buildSessionConfigs(config);
  if (!sessionConfigs.length) throw new Error('Add at least one browser assignment.');
  for (const sessionConfig of sessionConfigs) {
    validateAuthorizedTarget(sessionConfig);
    if (!sessionConfig.manualOnly && !sessionConfig.manualSetup && !sessionConfig.steps.length)
      throw new Error(`Add at least one loop action for “${sessionConfig.name ?? 'session'}”.`);
  }
  return sessionConfigs;
}

function latestActivePage(sessionNumber) {
  const context = activeContexts.get(sessionNumber);
  if (!context) return null;
  const pages = context.pages().filter(page => !page.isClosed());
  const page = pages[pages.length - 1] ?? activePages.get(sessionNumber) ?? null;
  if (page) activePages.set(sessionNumber, page);
  return page;
}

async function showSession(sessionId) {
  const sessionNumber = Number(sessionId);
  if (!Number.isInteger(sessionNumber) || sessionNumber < 1 || sessionNumber > 12)
    throw new Error('Session number is not valid.');
  const page = latestActivePage(sessionNumber);
  if (!page) throw new Error(`Session ${sessionNumber} no longer has an open page.`);
  try {
    const cdp = await page.context().newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState: 'normal' } });
    await cdp.detach();
  } catch { /* page focus still works when OS window control is unavailable */ }
  await page.bringToFront();
  return { sessionId: sessionNumber, url: page.url() };
}

async function pickSessionPoint(sessionId) {
  const sessionNumber = Number(sessionId);
  if (!Number.isInteger(sessionNumber) || sessionNumber < 1 || sessionNumber > 12)
    throw new Error('Session number is not valid.');
  const page = latestActivePage(sessionNumber);
  if (!page) throw new Error(`Session ${sessionNumber} is not open.`);
  if (pickingSessions.has(sessionNumber))
    throw new Error(`Session ${sessionNumber} is already waiting for a coordinate click.`);
  pickingSessions.add(sessionNumber);
  updateSession(sessionNumber, { detail: 'Coordinate picker active: click the target in this browser, or press Esc to cancel' });
  try {
    const point = await page.evaluate(() => new Promise(resolve => {
      window.__controllerPointPickerCancel?.();
      const badge = document.createElement('div');
      badge.textContent = 'Move over the target, then click · Esc cancels';
      Object.assign(badge.style, {
        position: 'fixed', left: '12px', top: '12px', zIndex: '2147483647',
        padding: '9px 12px', borderRadius: '8px', color: '#fff',
        background: 'rgba(20, 28, 45, .94)', font: '600 13px system-ui',
        pointerEvents: 'none', boxShadow: '0 8px 30px rgba(0,0,0,.35)'
      });
      const crosshair = document.createElement('div');
      Object.assign(crosshair.style, {
        position: 'fixed', width: '18px', height: '18px', margin: '-9px 0 0 -9px',
        border: '2px solid #53a5ff', borderRadius: '50%', zIndex: '2147483647',
        pointerEvents: 'none', boxShadow: '0 0 0 2px rgba(0,0,0,.5)'
      });
      document.documentElement.append(badge, crosshair);
      let finished = false;
      const move = event => {
        crosshair.style.left = `${event.clientX}px`;
        crosshair.style.top = `${event.clientY}px`;
        badge.textContent = `X ${event.clientX} · Y ${event.clientY} · click to capture · Esc cancels`;
      };
      const cleanup = () => {
        document.removeEventListener('mousemove', move, true);
        document.removeEventListener('click', click, true);
        document.removeEventListener('keydown', keydown, true);
        badge.remove();
        crosshair.remove();
        delete window.__controllerPointPickerCancel;
      };
      const finish = value => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve(value);
      };
      const click = event => {
        event.preventDefault();
        event.stopImmediatePropagation();
        finish({ x: Math.round(event.clientX), y: Math.round(event.clientY) });
      };
      const keydown = event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          finish(null);
        }
      };
      document.addEventListener('mousemove', move, true);
      document.addEventListener('click', click, true);
      document.addEventListener('keydown', keydown, true);
      window.__controllerPointPickerCancel = () => finish(null);
      setTimeout(() => finish(null), 120000);
    }));
    if (!point) throw new Error('Coordinate picking was cancelled or timed out.');
    updateSession(sessionNumber, {
      pickedPoint: point,
      detail: `Picked viewport point X ${point.x}, Y ${point.y}`
    });
    return { sessionId: sessionNumber, ...point };
  } finally {
    pickingSessions.delete(sessionNumber);
  }
}

function createIdleState() {
  return {
    runId: '',
    running: false,
    status: 'idle',
    targetUrl: '',
    startedAt: '',
    finishedAt: '',
    totalIterations: 0,
    completedIterations: 0,
    manualSetup: false,
    manualOnly: false,
    sessions: []
  };
}

function publicState() {
  return JSON.parse(JSON.stringify(state));
}

function broadcast() {
  const payload = `data: ${JSON.stringify(publicState())}\n\n`;
  for (const response of clients) {
    try {
      response.write(payload);
    } catch {
      clients.delete(response);
    }
  }
}

function updateSession(sessionNumber, patch) {
  const session = state.sessions.find(item => item.id === sessionNumber);
  if (session) Object.assign(session, patch);
  updateRunStatus();
  broadcast();
}

function updateRunStatus() {
  if (!state.running) return;
  if (stopRequested) {
    state.status = 'stopping';
    return;
  }
  if (state.sessions.some(item => item.status === 'awaiting-user')) {
    state.status = 'waiting-for-setup';
    return;
  }
  if (state.sessions.some(item => item.status === 'manual-ready')) {
    state.status = 'manual';
    return;
  }
  if (state.sessions.some(item => ['queued', 'launching', 'navigating', 'resuming'].includes(item.status))) {
    state.status = 'starting';
    return;
  }
  if (state.sessions.length && state.sessions.every(item => ['complete', 'error'].includes(item.status))) {
    state.status = 'inspection';
    return;
  }
  state.status = 'running';
}

function waitForInspectionStop(sessionNumber) {
  if (stopRequested) return Promise.resolve();
  return new Promise(resolve => inspectionWaiters.set(sessionNumber, resolve));
}

function waitForSessionReady(sessionNumber) {
  if (readySessions.has(sessionNumber)) return Promise.resolve();
  return new Promise(resolve => readyWaiters.set(sessionNumber, resolve));
}

function continueSessions(sessionId) {
  if (!state.running) throw new Error('No active run is waiting for setup.');
  const numericSessionId = Number(sessionId);
  if (sessionId !== 'all' && (!Number.isInteger(numericSessionId) || numericSessionId < 1 || numericSessionId > state.sessions.length))
    throw new Error('Session number is not valid.');
  const ids = sessionId === 'all'
    ? state.sessions.map(session => session.id)
    : [numericSessionId];
  for (const id of ids) {
    if (!activeSessionConfigs.get(id)?.steps.length)
      throw new Error(`Session ${id} does not have a loop assigned.`);
    readySessions.add(id);
    const waiter = readyWaiters.get(id);
    if (waiter) {
      readyWaiters.delete(id);
      waiter();
    }
    const session = state.sessions.find(item => item.id === id);
    if (session?.status === 'awaiting-user')
      Object.assign(session, { status: 'resuming', detail: 'Manual setup confirmed; starting workflow' });
  }
  updateRunStatus();
  broadcast();
  return publicState();
}

async function updateActiveWorkflow(rawConfig) {
  if (!state.running || !activeRunConfig)
    throw new Error('There is no active run to update.');
  if (!state.sessions.length || !state.sessions.every(session => session.status === 'awaiting-user'))
    throw new Error('Workflow editing unlocks after every session reaches Awaiting User and locks again when any session continues.');
  if (activeRunConfig.useSessionPlans)
    throw new Error('Browser assignments use their selected saved loops. Stop the run to change those assignments.');
  const normalized = normalizeConfig({ ...activeRunConfig, ...rawConfig });
  validateAuthorizedTarget(normalized);
  if (!normalized.steps.length)
    throw new Error('Add at least one loop action before applying the workflow.');
  for (const key of ['iterations', 'stepTimeoutMs', 'refreshEvery', 'refreshWaitMs', 'steps'])
    activeRunConfig[key] = normalized[key];
  for (const sessionConfig of activeSessionConfigs.values()) {
    for (const key of ['iterations', 'stepTimeoutMs', 'refreshEvery', 'refreshWaitMs', 'steps'])
      sessionConfig[key] = normalized[key];
  }
  state.totalIterations = activeRunConfig.sessionCount * activeRunConfig.iterations;
  await saveConfig(activeRunConfig);
  broadcast();
  return savedConfig;
}

function interpolate(value, sessionNumber, iteration) {
  return String(value ?? '')
    .replaceAll('{{session}}', String(sessionNumber))
    .replaceAll('{{iteration}}', String(iteration));
}

function validateWorkflowPage(page, config) {
  let current;
  try {
    current = new URL(page.url());
  } catch {
    throw new Error('The workflow navigated to an invalid page address.');
  }
  if (!['http:', 'https:'].includes(current.protocol)
    || !config.allowedHosts.includes(normalizeHost(current.hostname)))
    throw new Error(`Workflow navigation to “${current.hostname || current.protocol}” is not authorized.`);
}

async function executeStep(page, step, sessionNumber, iteration, config) {
  if (stopRequested) throw new Error('Run stopped');
  validateWorkflowPage(page, config);
  const selector = interpolate(step.selector, sessionNumber, iteration);
  const value = interpolate(step.value, sessionNumber, iteration);
  switch (step.type) {
    case 'click':
      if (!selector) throw new Error('A Click step is missing its element selector.');
      await page.locator(selector).click();
      break;
    case 'doubleClick':
      if (!selector) throw new Error('A Double click step is missing its element selector.');
      await page.locator(selector).dblclick();
      break;
    case 'rightClick':
      if (!selector) throw new Error('A Right click step is missing its element selector.');
      await page.locator(selector).click({ button: 'right' });
      break;
    case 'clickPoint':
      await page.mouse.click(step.x, step.y, { button: step.button });
      break;
    case 'mouseMove':
      await page.mouse.move(step.x, step.y);
      break;
    case 'fill': {
      if (!selector) {
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.insertText(value);
        break;
      }
      try {
        await page.locator(selector).fill(value);
      } catch (error) {
        const invalidSelector = /unsupported token|while parsing css selector|not a valid selector|unexpected token/i
          .test(error instanceof Error ? error.message : String(error));
        if (!invalidSelector || !selector || value) throw error;
        await page.keyboard.press('ControlOrMeta+A');
        await page.keyboard.insertText(selector);
      }
      break;
    }
    case 'typeText':
      if (!selector) throw new Error('A Type text step is missing its element selector.');
      await page.locator(selector).pressSequentially(value, { delay: step.ms });
      break;
    case 'clear':
      if (!selector) throw new Error('A Clear field step is missing its element selector.');
      await page.locator(selector).clear();
      break;
    case 'select':
      if (!selector) throw new Error('A Select option step is missing its element selector.');
      await page.locator(selector).selectOption(value);
      break;
    case 'check':
      if (!selector) throw new Error('A Check box step is missing its element selector.');
      await page.locator(selector).check();
      break;
    case 'uncheck':
      if (!selector) throw new Error('An Uncheck box step is missing its element selector.');
      await page.locator(selector).uncheck();
      break;
    case 'press':
      if (!selector) throw new Error('A Press key step is missing its element selector.');
      await page.locator(selector).press(step.key || 'Enter');
      break;
    case 'pressPageKey':
      await page.keyboard.press(step.key || 'Enter');
      break;
    case 'hover':
      if (!selector) throw new Error('A Hover step is missing its element selector.');
      await page.locator(selector).hover();
      break;
    case 'focus':
      if (!selector) throw new Error('A Focus step is missing its element selector.');
      await page.locator(selector).focus();
      break;
    case 'dragDrop':
      if (!selector || !value) throw new Error('A Drag and drop step requires source and destination selectors.');
      await page.locator(selector).dragTo(page.locator(value));
      break;
    case 'wait':
      await page.waitForTimeout(step.ms);
      break;
    case 'waitForElement':
      if (!selector) throw new Error('A Wait for element step is missing its element selector.');
      await page.locator(selector).waitFor({ state: step.state });
      break;
    case 'waitForText':
      if (!selector) throw new Error('A Wait for text step is missing its element selector.');
      await page.locator(selector).filter({ hasText: value }).waitFor({ state: 'visible' });
      break;
    case 'scrollBy':
      await page.mouse.wheel(step.x, step.y);
      break;
    case 'scrollIntoView':
      if (!selector) throw new Error('A Scroll to element step is missing its element selector.');
      await page.locator(selector).scrollIntoViewIfNeeded();
      break;
    case 'reload':
      await page.reload({ waitUntil: 'domcontentloaded' });
      break;
    case 'goBack':
      await page.goBack({ waitUntil: 'domcontentloaded' });
      break;
    case 'goForward':
      await page.goForward({ waitUntil: 'domcontentloaded' });
      break;
    case 'assertText': {
      if (!selector) throw new Error('A Check text step is missing its element selector.');
      const locator = page.locator(selector);
      await locator.waitFor({ state: 'visible' });
      const actual = await locator.textContent();
      if (!String(actual ?? '').includes(value))
        throw new Error(`Expected “${value}” in ${selector}, but it was not found.`);
      break;
    }
    case 'assertVisible':
      if (!selector) throw new Error('A Check visible step is missing its element selector.');
      await page.locator(selector).waitFor({ state: 'visible' });
      break;
    case 'assertHidden':
      if (!selector) throw new Error('A Check hidden step is missing its element selector.');
      await page.locator(selector).waitFor({ state: 'hidden' });
      break;
    case 'screenshot': {
      await fs.mkdir(artifactDir, { recursive: true });
      const screenshotPath = path.join(
        artifactDir,
        `${state.runId}-session-${sessionNumber}-run-${iteration}-${randomUUID().slice(0, 8)}.png`
      );
      await page.screenshot({ path: screenshotPath, fullPage: true });
      break;
    }
  }
  validateWorkflowPage(page, config);
}

async function runSession(config, sessionNumber) {
  if (stopRequested) {
    updateSession(sessionNumber, { status: 'stopped', detail: 'Stopped before launch' });
    return;
  }
  updateSession(sessionNumber, { status: 'launching', detail: 'Creating isolated browser context' });
  let context;
  let page;
  try {
    context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'en-GB'
    });
    activeContexts.set(sessionNumber, context);
    page = await context.newPage();
    activePages.set(sessionNumber, page);
    page.setDefaultTimeout(config.stepTimeoutMs);
    updateSession(sessionNumber, { status: 'navigating', detail: 'Opening authorized target' });
    await page.goto(config.targetUrl, { waitUntil: 'domcontentloaded' });
    if (!config.manualOnly) validateWorkflowPage(page, config);
    try {
      await page.evaluate(number => { document.title = `[Session ${number}] ${document.title}`; }, sessionNumber);
    } catch { /* page title is only a visual helper */ }

    if (!config.manualOnly && config.setupSteps.length) {
      updateSession(sessionNumber, { status: 'running', detail: 'Running optional one-time setup workflow' });
      for (const step of config.setupSteps)
        await executeStep(page, step, sessionNumber, 0, config);
      updateSession(sessionNumber, { status: 'setup-complete', detail: 'One-time setup completed' });
    }

    if (config.manualOnly) {
      updateSession(sessionNumber, {
        status: 'manual-ready',
        detail: 'Ready for manual use. The controller will leave this session open until Stop is pressed.'
      });
      await waitForSessionReady(sessionNumber);
      throw new Error('Run stopped');
    }

    if (config.manualSetup) {
      updateSession(sessionNumber, {
        status: 'awaiting-user',
        detail: config.setupSteps.length
          ? 'Review the completed setup, then press Continue'
          : 'Sign in or finish manual setup, then press Continue'
      });
      await waitForSessionReady(sessionNumber);
      if (stopRequested) throw new Error('Run stopped');
      const availablePages = context.pages();
      if (availablePages.length) {
        page = availablePages[availablePages.length - 1];
        activePages.set(sessionNumber, page);
        page.setDefaultTimeout(config.stepTimeoutMs);
      }
      page.setDefaultTimeout(config.stepTimeoutMs);
      updateSession(sessionNumber, { status: 'running', detail: 'Manual setup complete; workflow starting' });
    }

    for (let iteration = 1; iteration <= config.iterations; iteration += 1) {
      if (stopRequested) throw new Error('Run stopped');
      updateSession(sessionNumber, {
        status: 'running',
        iteration,
        detail: `Running workflow ${iteration} of ${config.iterations}`
      });
      for (const step of config.steps)
        await executeStep(page, step, sessionNumber, iteration, config);
      state.completedIterations += 1;
      updateSession(sessionNumber, {
        completed: iteration,
        detail: `Completed workflow ${iteration} of ${config.iterations}`
      });
      if (config.refreshEvery > 0 && iteration < config.iterations && iteration % config.refreshEvery === 0) {
        updateSession(sessionNumber, { status: 'running', detail: `Refreshing after workflow ${iteration}` });
        await page.reload({ waitUntil: 'domcontentloaded' });
        validateWorkflowPage(page, config);
        if (config.refreshWaitMs > 0)
          await page.waitForTimeout(config.refreshWaitMs);
      }
    }
    updateSession(sessionNumber, { status: 'complete', detail: 'All workflows passed' });
  } catch (error) {
    if (stopRequested) {
      updateSession(sessionNumber, { status: 'stopped', detail: 'Stopped by user' });
    } else {
      let screenshot = '';
      try {
        await fs.mkdir(artifactDir, { recursive: true });
        screenshot = path.join(artifactDir, `${state.runId}-session-${sessionNumber}.png`);
        await page?.screenshot({ path: screenshot, fullPage: true });
      } catch {
        screenshot = '';
      }
      updateSession(sessionNumber, {
        status: 'error',
        detail: error instanceof Error ? error.message : String(error),
        screenshot
      });
    }
  } finally {
    if (config.keepOpenAfterRun && !stopRequested && page && !page.isClosed()) {
      const session = state.sessions.find(item => item.id === sessionNumber);
      updateSession(sessionNumber, {
        detail: `${session?.detail ?? 'Workflow ended'} · browser kept open for inspection`
      });
      await waitForInspectionStop(sessionNumber);
    }
    inspectionWaiters.delete(sessionNumber);
    activeContexts.delete(sessionNumber);
    activePages.delete(sessionNumber);
    try { await context?.close(); } catch { /* already closed during Stop */ }
  }
}

async function executeRun(config) {
  try {
    browser = await chromium.launch({ headless: config.headless });
    const jobs = state.sessions.map(session => (async () => {
      if (config.staggerMs > 0)
        await new Promise(resolve => setTimeout(resolve, (session.id - 1) * config.staggerMs));
      await runSession(activeSessionConfigs.get(session.id), session.id);
    })());
    await Promise.allSettled(jobs);
  } catch (error) {
    state.status = 'error';
    for (const session of state.sessions) {
      if (session.status === 'queued')
        Object.assign(session, { status: 'error', detail: error instanceof Error ? error.message : String(error) });
    }
  } finally {
    try { await browser?.close(); } catch { /* no-op */ }
    browser = null;
    activeContexts = new Map();
    activePages = new Map();
    pickingSessions = new Set();
    activeRunConfig = null;
    activeSessionConfigs = new Map();
    readySessions = new Set();
    readyWaiters = new Map();
    inspectionWaiters = new Map();
    state.running = false;
    state.finishedAt = new Date().toISOString();
    if (stopRequested) state.status = 'stopped';
    else if (state.sessions.some(item => item.status === 'error')) state.status = 'completed-with-errors';
    else if (state.status !== 'error') state.status = 'complete';
    broadcast();
  }
}

async function startRun(rawConfig, permissionConfirmed) {
  if (state.running) throw new Error('A test run is already active.');
  if (permissionConfirmed !== true)
    throw new Error('Confirm that you own or are authorized to test the target first.');
  const config = normalizeConfig(rawConfig);
  const sessionConfigs = validateRunConfiguration(config);
  await saveConfig(config);
  stopRequested = false;
  state = {
    runId: randomUUID(),
    running: true,
    status: 'starting',
    targetUrl: config.useSessionPlans ? 'Multiple game targets' : config.targetUrl,
    startedAt: new Date().toISOString(),
    finishedAt: '',
    totalIterations: config.manualOnly ? 0 : sessionConfigs.reduce((total, item) => total + item.iterations, 0),
    completedIterations: 0,
    manualSetup: config.manualSetup,
    manualOnly: config.manualOnly,
    sessions: sessionConfigs.map((sessionConfig, index) => ({
      id: index + 1,
      name: sessionConfig.name || `Session ${index + 1}`,
      targetUrl: sessionConfig.targetUrl,
      workflowName: sessionConfig.workflowName || 'Current workflow',
      status: 'queued',
      iteration: 0,
      completed: 0,
      detail: 'Waiting to start',
      screenshot: ''
    }))
  };
  broadcast();
  activeRunConfig = config;
  activeSessionConfigs = new Map(sessionConfigs.map((sessionConfig, index) => [index + 1, sessionConfig]));
  runPromise = executeRun(config);
  return publicState();
}

async function stopRun() {
  if (!state.running) return publicState();
  stopRequested = true;
  state.status = 'stopping';
  for (const waiter of readyWaiters.values()) waiter();
  readyWaiters.clear();
  for (const waiter of inspectionWaiters.values()) waiter();
  inspectionWaiters.clear();
  broadcast();
  await Promise.allSettled([...activeContexts.values()].map(context => context.close()));
  try { await browser?.close(); } catch { /* run cleanup owns final state */ }
  return publicState();
}

async function readJsonBody(request) {
  let body = '';
  for await (const chunk of request) {
    body += chunk;
    if (body.length > 1_000_000) throw new Error('Request is too large.');
  }
  return body ? JSON.parse(body) : {};
}

function sendJson(response, statusCode, value) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(value));
}

async function serveStatic(response, fileName) {
  const filePath = path.join(publicDir, fileName);
  try {
    const content = await fs.readFile(filePath);
    response.writeHead(200, {
      'Content-Type': mimeTypes.get(path.extname(filePath)) ?? 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; connect-src 'self'"
    });
    response.end(content);
  } catch {
    sendJson(response, 404, { error: 'Not found' });
  }
}

const server = http.createServer(async (request, response) => {
  const requestUrl = new URL(request.url, `http://${host}:${port}`);
  try {
    if (request.method === 'GET' && requestUrl.pathname === '/api/config')
      return sendJson(response, 200, savedConfig);
    if (request.method === 'GET' && requestUrl.pathname === '/api/state')
      return sendJson(response, 200, publicState());
    if (request.method === 'GET' && requestUrl.pathname === '/api/events') {
      response.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      });
      clients.add(response);
      response.write(`data: ${JSON.stringify(publicState())}\n\n`);
      request.on('close', () => clients.delete(response));
      return;
    }
    if (request.method === 'POST' && requestUrl.pathname === '/api/config') {
      if (state.running) throw new Error('Stop the active run before changing configuration.');
      return sendJson(response, 200, await saveConfig(await readJsonBody(request)));
    }
    if (request.method === 'POST' && requestUrl.pathname === '/api/start') {
      const payload = await readJsonBody(request);
      return sendJson(response, 202, await startRun(payload.config, payload.permissionConfirmed));
    }
    if (request.method === 'POST' && requestUrl.pathname === '/api/stop')
      return sendJson(response, 202, await stopRun());
    if (request.method === 'POST' && requestUrl.pathname === '/api/continue') {
      const payload = await readJsonBody(request);
      return sendJson(response, 200, continueSessions(payload.sessionId));
    }
    if (request.method === 'POST' && requestUrl.pathname === '/api/workflow')
      return sendJson(response, 200, await updateActiveWorkflow(await readJsonBody(request)));
    if (request.method === 'POST' && requestUrl.pathname === '/api/pick-point') {
      const payload = await readJsonBody(request);
      return sendJson(response, 200, await pickSessionPoint(payload.sessionId));
    }
    if (request.method === 'POST' && requestUrl.pathname === '/api/show-session') {
      const payload = await readJsonBody(request);
      return sendJson(response, 200, await showSession(payload.sessionId));
    }
    if (request.method === 'GET' && requestUrl.pathname === '/')
      return serveStatic(response, 'index.html');
    if (request.method === 'GET' && requestUrl.pathname === '/app.js')
      return serveStatic(response, 'app.js');
    if (request.method === 'GET' && requestUrl.pathname === '/styles.css')
      return serveStatic(response, 'styles.css');
    if (request.method === 'GET' && requestUrl.pathname === '/demo.css')
      return serveStatic(response, 'demo.css');
    if (request.method === 'GET' && requestUrl.pathname === '/demo.js')
      return serveStatic(response, 'demo.js');
    if (request.method === 'GET' && requestUrl.pathname === '/demo')
      return serveStatic(response, 'demo.html');
    return sendJson(response, 404, { error: 'Not found' });
  } catch (error) {
    return sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
  }
});

async function shutdown() {
  stopRequested = true;
  try { await stopRun(); } catch { /* best effort */ }
  if (runPromise) await Promise.race([runPromise, new Promise(resolve => setTimeout(resolve, 2000))]);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2500).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

server.listen(port, host, () => {
  const address = `http://${host}:${port}`;
  console.log(`Multi-Session Test Controller: ${address}`);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    const opener = spawn('cmd.exe', ['/c', 'start', '', address], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true
    });
    opener.unref();
  }
});
