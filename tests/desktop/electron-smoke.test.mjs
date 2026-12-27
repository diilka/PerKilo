import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const __dirname = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(__dirname, '../..');
const electronBin = resolve(appDir, 'node_modules/.bin/electron');
const mainEntry = resolve(appDir, 'apps/desktop/src/main/index.mjs');

/**
 * Checks whether a process with the given PID is still alive.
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

test('Electron launches BrowserWindow, completes utilityProcess handshake, and leaves no orphan worker', async () => {
  const { stdout } = await execFileAsync(electronBin, [mainEntry, '--smoke-test'], {
    cwd: appDir,
    env: {
      ...process.env,
      PERKILO_SMOKE_TEST: '1',
      PERKILO_PROJECT_ROOT: appDir
    },
    timeout: 20000
  });

  const smokeLine = stdout
    .split('\n')
    .map((line) => line.trim())
    .find((line) => line.startsWith('{') && line.includes('"smoke":true'));

  assert.ok(smokeLine, `Expected JSON smoke output in stdout, got:\n${stdout}`);
  const parsed = JSON.parse(smokeLine);

  assert.equal(parsed.smoke, true);
  assert.equal(parsed.state.status, 'ready');
  assert.equal(parsed.state.protocolVersion, '1.0');
  assert.equal(typeof parsed.state.workerPid, 'number');
  assert.ok(parsed.state.workerPid > 0);

  // Give OS a brief moment to reap the exited utilityProcess.
  await new Promise((r) => setTimeout(r, 150));
  assert.equal(isPidAlive(parsed.state.workerPid), false, 'Worker process should not remain alive after Electron exits');
});
