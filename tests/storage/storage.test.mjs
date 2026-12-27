import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { containsSecretLeak } from '@perkilo/protocol';
import {
  AccountMetaStore,
  atomicWriteFileSync,
  getDefaultBaseDir,
  hasSecretFieldName,
  restoreInterruptedSession,
  SessionJournal,
  SettingsStore,
  STORAGE_ERROR_CODES,
  StorageError,
} from '@perkilo/storage';

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-storage-test-'));
}

test('getDefaultBaseDir points to Application Support/PerKilo on macOS and respects baseDir override', () => {
  const defaultDir = getDefaultBaseDir();
  if (process.platform === 'darwin') {
    assert.ok(defaultDir.endsWith(path.join('Library', 'Application Support', 'PerKilo')));
  }

  const tempDir = makeTempDir();
  try {
    const settings = new SettingsStore({ baseDir: tempDir });
    assert.equal(settings.baseDir, tempDir);
    settings.save({ theme: 'dark' });
    assert.ok(fs.existsSync(path.join(tempDir, 'settings.json')));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('atomicWriteFileSync preserves existing file on write failure and cleans up temp file', () => {
  const tempDir = makeTempDir();
  try {
    const settings = new SettingsStore({ baseDir: tempDir });
    settings.save({ theme: 'light', fontSize: 14 });
    const before = fs.readFileSync(settings.filePath, 'utf8');

    // Attempt atomic write to a non-existent nested path where target is a directory -> fails at rename
    const dirTarget = path.join(tempDir, 'dir-target');
    fs.mkdirSync(dirTarget);
    assert.throws(
      () => atomicWriteFileSync(dirTarget, '{"broken":true}'),
      (err) => err instanceof StorageError && err.code === STORAGE_ERROR_CODES.ERR_IO_FAILED
    );

    const leftovers = fs.readdirSync(tempDir).filter((name) => name.includes('.tmp.'));
    assert.equal(leftovers.length, 0);
    assert.equal(fs.readFileSync(settings.filePath, 'utf8'), before);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('explicit schema migrations upgrade settings v1 -> v2 atomically', () => {
  const tempDir = makeTempDir();
  try {
    const v1Store = new SettingsStore({ baseDir: tempDir, targetVersion: 1 });
    v1Store.save({ mode: 'code', legacyFlag: true });

    const v2Store = new SettingsStore({
      baseDir: tempDir,
      targetVersion: 2,
      migrations: {
        1: (doc) => {
          const prev = /** @type {Record<string, unknown>} */ (doc.settings ?? {});
          return {
            ...doc,
            settings: {
              ...prev,
              migratedFromV1: true,
            },
          };
        },
      },
    });

    const loaded = v2Store.load();
    assert.equal(loaded.migrated, true);
    assert.equal(loaded.schemaVersion, 2);
    assert.equal(loaded.settings.migratedFromV1, true);
    assert.equal(loaded.settings.mode, 'code');

    const persisted = JSON.parse(fs.readFileSync(v2Store.filePath, 'utf8'));
    assert.equal(persisted.schemaVersion, 2);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('corrupted settings and unsupported future schemaVersion are quarantined without silent loss', () => {
  const tempDir = makeTempDir();
  try {
    const store = new SettingsStore({ baseDir: tempDir });
    fs.writeFileSync(store.filePath, '{"schemaVersion": 999, "settings": {}}', 'utf8');

    assert.throws(
      () => store.load(),
      (err) =>
        err instanceof StorageError &&
        err.code === STORAGE_ERROR_CODES.ERR_UNSUPPORTED_SCHEMA_VERSION &&
        typeof err.quarantinedPath === 'string' &&
        fs.existsSync(err.quarantinedPath)
    );

    // Invalid JSON with recoverToDefaults: true still quarantines & records diagnostic
    fs.writeFileSync(store.filePath, '{broken json', 'utf8');
    const recovered = store.load({ recoverToDefaults: true });
    assert.equal(recovered.diagnostics.length, 2);
    assert.ok(fs.existsSync(recovered.diagnostics[1].quarantinedPath));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('session journal handles truncation/corrupted JSONL lines by quarantining without losing valid events', () => {
  const tempDir = makeTempDir();
  try {
    const journal = new SessionJournal('sess-trunc-1', { baseDir: tempDir });
    journal.snapshot({ title: 'Test', status: 'running', workspace: '/tmp/ws' });
    journal.append({ type: 'session_start' });
    journal.append({ type: 'request_start' });

    // Simulate crash during write: append a torn/truncated JSON line
    fs.appendFileSync(journal.logPath, '{"type":"tool_start","tool":"edit_fi\n', 'utf8');

    const loaded = SessionJournal.loadEvents('sess-trunc-1', { baseDir: tempDir });
    assert.equal(loaded.events.length, 2);
    assert.equal(loaded.corruptedCount, 1);
    assert.equal(loaded.diagnostics.length, 1);
    assert.equal(loaded.diagnostics[0].lineNumber, 3);
    assert.ok(loaded.quarantinedPath && fs.existsSync(loaded.quarantinedPath));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('interrupted session recovery marks unconfirmed commands without auto-replay', () => {
  const tempDir = makeTempDir();
  try {
    const journal = new SessionJournal('sess-crash-1', { baseDir: tempDir });
    journal.snapshot({ title: 'Deploy task', status: 'running', workspace: '/tmp/ws' });
    journal.append({ type: 'session_start' });
    journal.append({ type: 'command_start', command: 'npm run build' });
    journal.append({ type: 'command_end', command: 'npm run build', exitCode: 0 });
    journal.append({ type: 'command_start', command: 'rm -rf dist && deploy.sh' });

    const firstRecovery = restoreInterruptedSession('sess-crash-1', { baseDir: tempDir });
    assert.equal(firstRecovery.interrupted, true);
    assert.equal(firstRecovery.autoReplayed, false);
    assert.deepEqual(firstRecovery.interruptedWork.unknownCommands, ['rm -rf dist && deploy.sh']);
    assert.ok(firstRecovery.resumeNote?.includes('outcome not confirmed'));

    // Second recovery should not duplicate command_unconfirmed or auto-replay
    const secondRecovery = restoreInterruptedSession('sess-crash-1', { baseDir: tempDir });
    const unconfirmedEvents = secondRecovery.events.filter((e) => e.type === 'command_unconfirmed');
    assert.equal(unconfirmedEvents.length, 1);
    assert.equal(secondRecovery.autoReplayed, false);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('secrets are rejected from settings/account-meta and redacted in session journal & export', () => {
  const tempDir = makeTempDir();
  try {
    const settings = new SettingsStore({ baseDir: tempDir });
    assert.throws(
      () => settings.save({ sessionToken: 'secret-tok-123' }),
      (err) => err instanceof StorageError && err.code === STORAGE_ERROR_CODES.ERR_SECRET_FIELD_FORBIDDEN
    );

    const accounts = new AccountMetaStore({ baseDir: tempDir });
    assert.throws(
      () => accounts.save([{ id: 'acc1', alias: 'Main', sessionToken: 'leak' }]),
      (err) => err instanceof StorageError && err.code === STORAGE_ERROR_CODES.ERR_SECRET_FIELD_FORBIDDEN
    );

    accounts.save([{ id: 'acc1', alias: 'Main', status: 'active', queriestoday: 3 }]);
    const loadedAccounts = accounts.load();
    assert.equal(loadedAccounts.accounts.length, 1);
    assert.equal(hasSecretFieldName(loadedAccounts), false);

    const journal = new SessionJournal('sess-redact-1', { baseDir: tempDir });
    journal.snapshot({
      title: 'Auth debug Bearer sk-1234567890abcdef123456',
      status: 'completed',
      workspace: '/tmp/ws',
    });
    journal.append({
      type: 'tool_start',
      tool: 'web_fetch',
      params: {
        Authorization: 'Bearer super-secret-token-value',
        url: 'https://example.com',
        cookieHeader: '__Secure-next-auth.session-token=very-secret-cookie-value;',
      },
    });

    const exported = SessionJournal.exportSession('sess-redact-1', { baseDir: tempDir });
    const exportedJson = JSON.stringify(exported);
    assert.equal(containsSecretLeak(exportedJson), false);
    assert.ok(!exportedJson.includes('super-secret-token-value'));
    assert.ok(!exportedJson.includes('very-secret-cookie-value'));
    assert.ok(!exportedJson.includes('sk-1234567890abcdef123456'));
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('explicit user confirmation is required to delete session or clear history', () => {
  const tempDir = makeTempDir();
  try {
    const journal = new SessionJournal('sess-del-1', { baseDir: tempDir });
    journal.snapshot({ title: 'To delete', status: 'completed', workspace: '/tmp/ws' });
    journal.append({ type: 'session_start' });

    assert.throws(
      () => SessionJournal.deleteSession('sess-del-1', { confirmed: false, baseDir: tempDir }),
      (err) => err instanceof StorageError && err.code === STORAGE_ERROR_CODES.ERR_CONFIRMATION_REQUIRED
    );
    assert.ok(fs.existsSync(journal.snapshotPath));

    const delRes = SessionJournal.deleteSession('sess-del-1', { confirmed: true, baseDir: tempDir });
    assert.equal(delRes.deleted, true);
    assert.equal(fs.existsSync(journal.snapshotPath), false);
    assert.equal(fs.existsSync(journal.logPath), false);

    assert.throws(
      () => SessionJournal.clearAllHistory({ confirmed: false, baseDir: tempDir }),
      (err) => err instanceof StorageError && err.code === STORAGE_ERROR_CODES.ERR_CONFIRMATION_REQUIRED
    );
    const clearRes = SessionJournal.clearAllHistory({ confirmed: true, baseDir: tempDir });
    assert.equal(clearRes.cleared, true);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
