import { realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, dialog, ipcMain, session, shell, utilityProcess } from 'electron';
import { registerIpcBridge } from './ipc-bridge.mjs';
import { createElectronIsolatedLoginPort } from './isolated-login.mjs';
import { createHardenedWindow, installStrictCsp } from './window-policy.mjs';
import { WorkerManager } from './worker-manager.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const preloadPath = resolve(__dirname, '../preload/preload.cjs');
const rendererHtmlPath = resolve(__dirname, '../renderer/index.html');
const workerPath = resolve(__dirname, '../worker/worker.mjs');

const isSmokeTest = process.argv.includes('--smoke-test') || process.env.PERKILO_SMOKE_TEST === '1';
const rawProjectRoot = process.env.PERKILO_PROJECT_ROOT || process.cwd();
const canonicalProjectRoot = realpathSync(rawProjectRoot);

/** @type {BrowserWindow | null} */
let mainWindow = null;
let isQuitting = false;

const workerManager = new WorkerManager({
  workerPath,
  canonicalProjectRoot,
  forkProcess: (modulePath, args, options) => utilityProcess.fork(modulePath, args, options),
  workerEnv: {
    PERKILO_WORKER_USE_CORE: process.env.PERKILO_WORKER_USE_CORE
  }
});

/**
 * @param {'app_exit' | 'window_close' | 'project_switch' | 'restart'} reason
 */
async function shutdownAndQuit(reason) {
  if (isQuitting) return;
  isQuitting = true;
  try {
    await workerManager.shutdown(reason);
  } finally {
    app.quit();
  }
}

app.on('before-quit', (event) => {
  if (!isQuitting) {
    event.preventDefault();
    void shutdownAndQuit('app_exit');
  }
});

app.on('window-all-closed', () => {
  void shutdownAndQuit('window_close');
});

app.whenReady().then(async () => {
  installStrictCsp(session.defaultSession);

  registerIpcBridge({
    ipcMain,
    shell,
    dialog,
    workerManager,
    getWindow: () => mainWindow,
    isolatedLoginPort: createElectronIsolatedLoginPort({
      BrowserWindow,
      session,
      parent: mainWindow
    })
  });

  mainWindow = createHardenedWindow({
    BrowserWindow,
    preloadPath,
    rendererHtmlPath,
    show: !isSmokeTest,
    onExternalBlocked: (blockedUrl) => {
      console.warn(`[PerKilo] Blocked navigation/window open: ${blockedUrl}`);
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  await mainWindow.loadFile(rendererHtmlPath);

  try {
    await workerManager.start();
  } catch (err) {
    console.error('[PerKilo] Initial worker handshake failed:', err instanceof Error ? err.message : err);
  }

  if (isSmokeTest) {
    const state = workerManager.getState();
    console.log(JSON.stringify({ smoke: true, state }));
    await shutdownAndQuit('app_exit');
  }
}).catch(async (err) => {
  console.error('[PerKilo] Fatal startup error:', err);
  await shutdownAndQuit('app_exit');
  process.exitCode = 1;
});
