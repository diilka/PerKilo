import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CANCEL_TIMEOUT_MS,
  FORCE_KILL_GRACE_MS,
  HANDSHAKE_TIMEOUT_MS,
  SHUTDOWN_GRACE_MS
} from '../../apps/desktop/src/main/constants.mjs';
import {
  createHardenedWindow,
  installStrictCsp,
  isAllowedExternalUrl
} from '../../apps/desktop/src/main/window-policy.mjs';
import { WorkerManager } from '../../apps/desktop/src/main/worker-manager.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(__dirname, '../..');
const workerPath = resolve(appDir, 'apps/desktop/src/worker/worker.mjs');
const preloadPath = resolve(appDir, 'apps/desktop/src/preload/preload.cjs');
const rendererHtmlPath = resolve(appDir, 'apps/desktop/src/renderer/index.html');
const rendererJsPath = resolve(appDir, 'apps/desktop/src/renderer/renderer.js');

/**
 * Adapts Node child_process.fork to the utilityProcess interface expected by WorkerManager.
 * @param {string} modulePath
 * @param {string[]} args
 * @param {Record<string, unknown>} options
 */
function nodeForkAdapter(modulePath, args, options) {
  const child = fork(modulePath, args, {
    execArgv: [],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: /** @type {NodeJS.ProcessEnv} */ (options.env)
  });
  return {
    get pid() {
      return child.pid;
    },
    /** @param {any} msg */
    postMessage(msg) {
      if (child.connected) child.send(msg);
    },
    kill() {
      return child.kill('SIGTERM');
    },
    /**
     * @param {string} event
     * @param {(...args: any[]) => void} handler
     */
    on(event, handler) {
      child.on(event, handler);
    }
  };
}

/**
 * @param {number} pid
 * @returns {boolean}
 */
function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

test('ADR-0001 timeout constants match specification', () => {
  assert.equal(HANDSHAKE_TIMEOUT_MS, 5000);
  assert.equal(CANCEL_TIMEOUT_MS, 5000);
  assert.equal(SHUTDOWN_GRACE_MS, 3000);
  assert.equal(FORCE_KILL_GRACE_MS, 2000);
});

test('Window security policy enforces sandbox, contextIsolation, CSP, and navigation blocking', () => {
  /** @type {any} */
  let capturedOptions = null;
  /** @type {Record<string, Function>} */
  const webContentsListeners = {};
  /** @type {((details: { url: string }) => { action: string }) | null} */
  let windowOpenHandler = null;
  /** @type {string[]} */
  const blockedUrls = [];

  class MockBrowserWindow {
    /** @param {any} opts */
    constructor(opts) {
      capturedOptions = opts;
      this.webContents = {
        /**
         * @param {string} event
         * @param {Function} fn
         */
        on(event, fn) {
          webContentsListeners[event] = fn;
        },
        /** @param {(details: { url: string }) => { action: string }} fn */
        setWindowOpenHandler(fn) {
          windowOpenHandler = fn;
        }
      };
    }
  }

  createHardenedWindow({
    BrowserWindow: /** @type {any} */ (MockBrowserWindow),
    preloadPath,
    rendererHtmlPath,
    show: false,
    onExternalBlocked: (u) => blockedUrls.push(u)
  });

  assert.equal(capturedOptions.webPreferences.nodeIntegration, false);
  assert.equal(capturedOptions.webPreferences.contextIsolation, true);
  assert.equal(capturedOptions.webPreferences.sandbox, true);
  assert.equal(capturedOptions.webPreferences.webSecurity, true);
  assert.equal(capturedOptions.webPreferences.allowRunningInsecureContent, false);

  let prevented = false;
  webContentsListeners['will-navigate'](
    { preventDefault: () => { prevented = true; } },
    'https://evil.example/'
  );
  assert.equal(prevented, true);
  assert.deepEqual(blockedUrls, ['https://evil.example/']);

  let allowedPrevented = false;
  webContentsListeners['will-navigate'](
    { preventDefault: () => { allowedPrevented = true; } },
    pathToFileURL(rendererHtmlPath).href
  );
  assert.equal(allowedPrevented, false);

  assert.ok(windowOpenHandler);
  const openDecision = /** @type {(details: { url: string }) => { action: string }} */ (windowOpenHandler)({
    url: 'https://example.com'
  });
  assert.deepEqual(openDecision, { action: 'deny' });

  /** @type {((details: any, cb: (res: any) => void) => void) | null} */
  let headersListener = null;
  installStrictCsp(/** @type {any} */ ({
    webRequest: {
      /** @param {(details: any, cb: (res: any) => void) => void} fn */
      onHeadersReceived(fn) {
        headersListener = fn;
      }
    }
  }));
  assert.ok(headersListener);
  /** @type {any} */
  let headerResult = null;
  /** @type {(details: any, cb: (res: any) => void) => void} */ (headersListener)(
    { responseHeaders: {} },
    (/** @type {any} */ res) => { headerResult = res; }
  );
  const csp = headerResult.responseHeaders['Content-Security-Policy'][0];
  assert.ok(csp.includes("default-src 'none'"));
  assert.ok(csp.includes("script-src 'self'"));
  assert.equal(csp.includes('unsafe-eval'), false);

  assert.equal(isAllowedExternalUrl('https://perplexity.ai'), true);
  assert.equal(isAllowedExternalUrl('http://localhost:3000'), true);
  assert.equal(isAllowedExternalUrl('javascript:alert(1)'), false);
  assert.equal(isAllowedExternalUrl('file:///etc/passwd'), false);
});

test('Preload and renderer expose only named APIs and forbid unsafe DOM/IPC patterns', () => {
  const preloadSource = readFileSync(preloadPath, 'utf8');
  assert.ok(preloadSource.includes("contextBridge.exposeInMainWorld"));
  assert.equal(preloadSource.includes("ipcRenderer.send"), false);
  assert.equal(/exposeInMainWorld\([^)]*ipcRenderer\b/.test(preloadSource), false);

  const rendererHtml = readFileSync(rendererHtmlPath, 'utf8');
  assert.ok(rendererHtml.includes('Content-Security-Policy'));
  assert.equal(rendererHtml.includes('unsafe-inline'), false);

  const rendererJs = readFileSync(rendererJsPath, 'utf8');
  assert.equal(rendererJs.includes('innerHTML'), false);
  assert.equal(rendererJs.includes('eval('), false);
});

test('WorkerManager completes handshake, runs a task, and shuts down cleanly', async (t) => {
  const manager = new WorkerManager({
    workerPath,
    canonicalProjectRoot: appDir,
    forkProcess: nodeForkAdapter
  });
  t.after(() => manager.shutdown('app_exit'));

  /** @type {any[]} */
  const events = [];
  manager.on('protocol-event', (env) => events.push(env));

  await manager.start();
  const state = manager.getState();
  assert.equal(state.status, 'ready');
  assert.ok(typeof state.workerPid === 'number' && state.workerPid > 0);
  const pid = state.workerPid;

  const requestId = manager.startRun({ prompt: 'Hello desktop worker' });
  await new Promise((resolveDone, rejectDone) => {
    const timer = setTimeout(() => rejectDone(new Error('Run did not complete in time')), 5000);
    manager.on('protocol-event', (env) => {
      if (env.type === 'run.terminal' && env.requestId === requestId) {
        clearTimeout(timer);
        resolveDone(undefined);
      }
    });
  });

  const streams = events.filter((e) => e.type === 'stream.event' && e.requestId === requestId);
  const terminal = events.find((e) => e.type === 'run.terminal' && e.requestId === requestId);
  assert.ok(streams.length >= 2);
  assert.equal(terminal.payload.outcome, 'completed');

  await manager.shutdown('window_close');
  assert.equal(manager.getState().status, 'stopped');
  assert.equal(isPidAlive(pid), false);
});

test('WorkerManager handles cancel idempotently and reports crash without replay', async (t) => {
  const manager = new WorkerManager({
    workerPath,
    canonicalProjectRoot: appDir,
    forkProcess: nodeForkAdapter
  });
  t.after(() => manager.shutdown('app_exit'));

  await manager.start();
  const hangReq = manager.startRun({ prompt: '__TEST_HANG__' });
  await new Promise((r) => setTimeout(r, 80));

  const c1 = manager.cancelRun(hangReq, 'First cancel');
  const c2 = manager.cancelRun(hangReq, 'Duplicate cancel');
  assert.equal(c1.accepted, true);
  assert.equal(c2.accepted, true);
  assert.equal(c2.idempotent, true);

  await new Promise((resolveDone, rejectDone) => {
    const timer = setTimeout(() => rejectDone(new Error('Cancel did not finish in time')), 5000);
    manager.on('protocol-event', (env) => {
      if (env.type === 'run.terminal' && env.requestId === hangReq) {
        clearTimeout(timer);
        assert.equal(env.payload.outcome, 'cancelled');
        resolveDone(undefined);
      }
    });
  });

  // Now test worker crash during an active run.
  const crashReq = manager.startRun({ prompt: '__TEST_HANG__ crash target' });
  const crashedPid = manager.getState().workerPid;
  assert.ok(typeof crashedPid === 'number');

  /** @type {any[]} */
  const terminalEvents = [];
  manager.on('protocol-event', (env) => {
    if (env.type === 'run.terminal' && env.requestId === crashReq) {
      terminalEvents.push(env);
    }
  });

  const crashedPromise = new Promise((resolveCrash) => {
    manager.once('worker-crashed', (info) => resolveCrash(info));
  });

  process.kill(crashedPid, 'SIGKILL');
  const crashInfo = await crashedPromise;
  assert.equal(crashInfo.requestId, crashReq);

  assert.equal(manager.getState().status, 'crashed');
  assert.equal(manager.getState().activeRequestId, null);
  assert.equal(terminalEvents.length, 1);
  assert.equal(terminalEvents[0].payload.outcome, 'failed');
  assert.equal(terminalEvents[0].payload.error.code, 'ERR_WORKER_CRASHED');
});

test('WorkerManager escalates to SIGKILL when worker ignores shutdown', async (t) => {
  const manager = new WorkerManager({
    workerPath,
    canonicalProjectRoot: appDir,
    forkProcess: nodeForkAdapter,
    shutdownGraceMs: 120,
    forceKillGraceMs: 120
  });
  t.after(() => manager.shutdown('app_exit'));

  await manager.start();
  const pid = manager.getState().workerPid;
  assert.ok(typeof pid === 'number');

  manager.startRun({ prompt: '__TEST_UNRESPONSIVE_HANG__' });
  await new Promise((r) => setTimeout(r, 80));

  await manager.shutdown('app_exit');
  assert.equal(manager.getState().status, 'stopped');
  assert.equal(isPidAlive(pid), false);
});

test('WorkerManager fails handshake on timeout and kills hung worker', async () => {
  const manager = new WorkerManager({
    workerPath,
    canonicalProjectRoot: appDir,
    handshakeTimeoutMs: 100,
    forkProcess: () => {
      let pid = 999999;
      return {
        pid,
        postMessage() {},
        kill() {
          pid = 0;
          return true;
        },
        on() {}
      };
    }
  });

  await assert.rejects(
    () => manager.start(),
    (/** @type {any} */ err) => err?.code === 'ERR_WORKER_HANDSHAKE_FAILED'
  );
  assert.equal(manager.getState().status, 'crashed');
});
