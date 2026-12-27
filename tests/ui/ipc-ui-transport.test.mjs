import test from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IPC_CHANNELS } from '../../apps/desktop/src/main/constants.mjs';
import { registerIpcBridge } from '../../apps/desktop/src/main/ipc-bridge.mjs';
import { WorkerManager } from '../../apps/desktop/src/main/worker-manager.mjs';
import { InMemoryKeychainBackend } from '@perkilo/secrets';

const __dirname = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(__dirname, '../..');
const workerPath = resolve(appDir, 'apps/desktop/src/worker/worker.mjs');

/**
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

function createIpcHarness() {
  /** @type {Map<string, Function>} */
  const handlers = new Map();
  /** @type {any[]} */
  const pushedEvents = [];
  /** @type {string[]} */
  const openedExternalUrls = [];

  const ipcMain = {
    /** @param {string} channel @param {Function} fn */
    handle(channel, fn) {
      handlers.set(channel, fn);
    }
  };

  const shell = {
    /** @param {string} url */
    async openExternal(url) {
      openedExternalUrls.push(url);
    }
  };

  const fakeWindow = {
    isDestroyed: () => false,
    webContents: {
      /** @param {string} _ch @param {unknown} payload */
      send(_ch, payload) {
        pushedEvents.push(payload);
      }
    }
  };

  return {
    handlers,
    pushedEvents,
    openedExternalUrls,
    ipcMain: /** @type {any} */ (ipcMain),
    shell: /** @type {any} */ (shell),
    getWindow: () => /** @type {any} */ (fakeWindow),
    /** @param {string} channel @param {unknown} [arg] */
    invoke(channel, arg) {
      const fn = handlers.get(channel);
      if (!fn) throw new Error(`Missing IPC handler for ${channel}`);
      return fn({}, arg);
    }
  };
}

test('IPC bridge supports approval with diff, session journal history, settings redaction, and external URL filtering', async (t) => {
  const tmpBase = mkdtempSync(join(tmpdir(), 'perkilo-ui-ipc-'));
  const projA = mkdtempSync(join(tmpdir(), 'perkilo-proj-a-'));
  t.after(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    rmSync(projA, { recursive: true, force: true });
  });

  const manager = new WorkerManager({
    workerPath,
    canonicalProjectRoot: projA,
    forkProcess: nodeForkAdapter
  });
  t.after(() => manager.shutdown('app_exit'));

  const harness = createIpcHarness();
  registerIpcBridge({
    ipcMain: harness.ipcMain,
    shell: harness.shell,
    workerManager: manager,
    getWindow: harness.getWindow,
    storageBaseDir: tmpBase
  });

  await manager.start();

  // 1. SettingsStore update scrubs secrets
  const saveRes = await harness.invoke(IPC_CHANNELS.UPDATE_SETTINGS, {
    mode: 'architect',
    permissionMode: 'default',
    apiKey: 'pplx-secret-must-not-persist',
    maxReadLines: 300
  });
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.settings.mode, 'architect');
  assert.equal(saveRes.settings.maxReadLines, 300);
  assert.equal('apiKey' in saveRes.settings, false);

  // 2. Approval flow (__TEST_APPROVAL__)
  const startRes = await harness.invoke(IPC_CHANNELS.RUN_START, {
    prompt: '__TEST_APPROVAL__',
    mode: 'code',
    permissionMode: 'default'
  });
  assert.equal(startRes.ok, true);

  const approvalEvent = await new Promise((resolveEvt, rejectEvt) => {
    const timer = setTimeout(() => rejectEvt(new Error('Approval request timeout')), 5000);
    const check = () => {
      const found = harness.pushedEvents.find(
        (e) => e.kind === 'protocol' && e.envelope?.type === 'approval.request'
      );
      if (found) {
        clearTimeout(timer);
        resolveEvt(found.envelope);
      } else {
        setTimeout(check, 20);
      }
    };
    check();
  });

  assert.equal(approvalEvent.payload.operation, 'write_to_file');
  assert.ok(approvalEvent.payload.diff.includes('+++ b/example.txt'));

  const aprRes = await harness.invoke(IPC_CHANNELS.APPROVAL_RESPOND, {
    approvalId: approvalEvent.payload.approvalId,
    sessionId: approvalEvent.payload.sessionId,
    canonicalProjectRoot: approvalEvent.payload.canonicalProjectRoot,
    operation: approvalEvent.payload.operation,
    argsHash: approvalEvent.payload.argsHash,
    decision: 'yes'
  });
  assert.equal(aprRes.ok, true);

  await new Promise((resolveDone, rejectDone) => {
    const timer = setTimeout(() => rejectDone(new Error('Terminal timeout')), 5000);
    const check = () => {
      const found = harness.pushedEvents.find(
        (e) => e.kind === 'protocol' && e.envelope?.type === 'run.terminal' && e.envelope?.requestId === startRes.requestId
      );
      if (found) {
        clearTimeout(timer);
        assert.equal(found.envelope.payload.outcome, 'completed');
        resolveDone(undefined);
      } else {
        setTimeout(check, 20);
      }
    };
    check();
  });

  // 3. SessionJournal history
  const listRes = await harness.invoke(IPC_CHANNELS.LIST_SESSIONS);
  assert.equal(listRes.ok, true);
  assert.equal(listRes.sessions.length, 1);

  const loadRes = await harness.invoke(IPC_CHANNELS.LOAD_SESSION, {
    sessionId: listRes.sessions[0].sessionId
  });
  assert.equal(loadRes.ok, true);
  assert.ok(loadRes.events.length >= 2);

  // 4. External URL allowlist
  const badUrl = await harness.invoke(IPC_CHANNELS.OPEN_EXTERNAL, 'javascript:alert(1)');
  assert.equal(badUrl.ok, false);
  const goodUrl = await harness.invoke(IPC_CHANNELS.OPEN_EXTERNAL, 'https://perplexity.ai');
  assert.equal(goodUrl.ok, true);
  assert.deepEqual(harness.openedExternalUrls, ['https://perplexity.ai']);
});

test('Switching project invalidates pending approvals and rejects stale approval responses', async (t) => {
  const tmpBase = mkdtempSync(join(tmpdir(), 'perkilo-ui-switch-'));
  const projA = mkdtempSync(join(tmpdir(), 'perkilo-proj-1-'));
  const projB = mkdtempSync(join(tmpdir(), 'perkilo-proj-2-'));
  t.after(() => {
    rmSync(tmpBase, { recursive: true, force: true });
    rmSync(projA, { recursive: true, force: true });
    rmSync(projB, { recursive: true, force: true });
  });

  const manager = new WorkerManager({
    workerPath,
    canonicalProjectRoot: projA,
    forkProcess: nodeForkAdapter
  });
  t.after(() => manager.shutdown('app_exit'));

  const harness = createIpcHarness();
  registerIpcBridge({
    ipcMain: harness.ipcMain,
    shell: harness.shell,
    workerManager: manager,
    getWindow: harness.getWindow,
    storageBaseDir: tmpBase
  });

  await manager.start();
  await harness.invoke(IPC_CHANNELS.RUN_START, { prompt: '__TEST_APPROVAL__' });

  const approvalEvent = await new Promise((resolveEvt, rejectEvt) => {
    const timer = setTimeout(() => rejectEvt(new Error('Approval request timeout')), 5000);
    const check = () => {
      const found = harness.pushedEvents.find(
        (e) => e.kind === 'protocol' && e.envelope?.type === 'approval.request'
      );
      if (found) {
        clearTimeout(timer);
        resolveEvt(found.envelope);
      } else {
        setTimeout(check, 20);
      }
    };
    check();
  });

  const switchRes = await harness.invoke(IPC_CHANNELS.SWITCH_PROJECT, { projectRoot: projB });
  assert.equal(switchRes.ok, true);
  assert.equal(harness.pushedEvents.some((e) => e.kind === 'approvals-invalidated'), true);

  // Stale approval must be rejected
  const staleRes = await harness.invoke(IPC_CHANNELS.APPROVAL_RESPOND, {
    approvalId: approvalEvent.payload.approvalId,
    sessionId: approvalEvent.payload.sessionId,
    canonicalProjectRoot: approvalEvent.payload.canonicalProjectRoot,
    operation: approvalEvent.payload.operation,
    argsHash: approvalEvent.payload.argsHash,
    decision: 'yes'
  });
  assert.equal(staleRes.ok, false);
});

test('IPC bridge Wave 1: accounts (no secrets leak), models catalog, tri-state webSearch, and routing', async (t) => {
  const tmpBase = mkdtempSync(join(tmpdir(), 'perkilo-ipc-w1-base-'));
  const proj = mkdtempSync(join(tmpdir(), 'perkilo-ipc-w1-proj-'));
  const manager = new WorkerManager({ workerPath, canonicalProjectRoot: proj, forkProcess: nodeForkAdapter });

  t.after(async () => {
    await manager.shutdown('app_exit');
    rmSync(tmpBase, { recursive: true, force: true });
    rmSync(proj, { recursive: true, force: true });
  });

  const harness = createIpcHarness();
  const secretBackend = new InMemoryKeychainBackend();
  registerIpcBridge({
    ipcMain: harness.ipcMain,
    shell: harness.shell,
    workerManager: manager,
    getWindow: harness.getWindow,
    storageBaseDir: tmpBase,
    secretBackend
  });

  const TOKEN = 'synthetic-ipc-session-token-99999999';
  const addRes = await harness.invoke(IPC_CHANNELS.ACCOUNTS_ADD, {
    method: 'manual_entry',
    alias: 'Test IPC',
    credentials: { sessionToken: TOKEN }
  });
  assert.equal(addRes.ok, true);
  assert.equal(addRes.snapshot.accounts.length, 1);
  assert.equal(JSON.stringify(addRes).includes(TOKEN), false, 'IPC response must never contain sessionToken');

  // Удаление без подтверждения запрещено
  const unconfirmedRemove = await harness.invoke(IPC_CHANNELS.ACCOUNTS_REMOVE, {
    id: addRes.account.id,
    confirmed: false
  });
  assert.equal(unconfirmedRemove.ok, false);

  // Каталог моделей и выбор с трёхсостоянийным webSearch
  const mState = await harness.invoke(IPC_CHANNELS.MODELS_GET_STATE);
  assert.equal(mState.ok, true);
  assert.equal(mState.catalogStatus.source, 'bundled');
  assert.equal(mState.selection.webSearch, null);

  const wsTrue = await harness.invoke(IPC_CHANNELS.MODELS_UPDATE_SELECTION, {
    baseModelId: 'claude55sonnet',
    thinking: true,
    webSearch: true,
    computeMode: 'computer'
  });
  assert.equal(wsTrue.ok, true);
  assert.equal(wsTrue.selection.webSearch, true);
  assert.equal(wsTrue.effectiveRoute.route.modelId, 'pplx_asi_sonnet');

  const wsNull = await harness.invoke(IPC_CHANNELS.MODELS_UPDATE_SELECTION, { webSearch: null });
  assert.equal(wsNull.ok, true);
  assert.equal(wsNull.selection.webSearch, null, 'webSearch: null must not collapse to false');

  // Routing: preset -> resetRoles (enabled остаётся true)
  const presetRes = await harness.invoke(IPC_CHANNELS.MODELS_UPDATE_ROUTING, {
    action: 'applyPreset',
    presetId: 'balanced'
  });
  assert.equal(presetRes.ok, true);
  assert.equal(presetRes.routing.enabled, true);

  const resetRes = await harness.invoke(IPC_CHANNELS.MODELS_UPDATE_ROUTING, {
    action: 'resetRoles'
  });
  assert.equal(resetRes.ok, true);
  assert.equal(resetRes.routing.enabled, true, 'resetRoles must keep routing.enabled');
  assert.deepEqual(resetRes.routing.roles, {});

  // Проверка событий: ни одно событие не содержит секрета
  assert.equal(JSON.stringify(harness.pushedEvents).includes(TOKEN), false);
});
