import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { DocumentService } from '@perkilo/documents';
import {
  HistoryManager,
  buildDiagnosticBundle,
  serializeDiagnosticBundle,
} from '@perkilo/history';
import { DocumentStore, FileBroker } from '@perkilo/host-files';
import { CheckpointManager, RewindService } from '@perkilo/recovery';
import { SessionJournal } from '@perkilo/storage';

/** @param {string} prefix */
function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** @returns {import('@perkilo/policy').BrokerPolicyContext} */
function makePolicyContext(overrides = {}) {
  return {
    mode: 'code',
    permissionMode: 'acceptEdits',
    autoApprove: {
      enabled: true,
      read: true,
      readOutsideWorkspace: false,
      write: true,
      execute: false,
      modeSwitch: false,
      subtasks: false,
      todo: false,
      retry: false,
      mcp: false,
      web: false,
    },
    fullAuto: false,
    ...overrides,
  };
}

test('HistoryManager handles empty history, search, corrupted files, active delete, and confirmed clear', async () => {
  const baseDir = makeTempDir('perkilo-hist-');
  const mgr = new HistoryManager({ baseDir });

  // Empty history
  const empty = mgr.listSessions();
  assert.equal(empty.total, 0);
  assert.equal(empty.sessions.length, 0);

  // Create two sessions + 1 corrupted file
  const j1 = new SessionJournal('sess-alpha', { baseDir });
  j1.snapshot({
    sessionId: 'sess-alpha',
    title: 'Refactor auth middleware',
    mode: 'code',
    projectRoot: '/repo/a',
    messages: [{ role: 'user', content: 'Refactor auth middleware' }],
  });

  const j2 = new SessionJournal('sess-beta', { baseDir });
  j2.snapshot({
    sessionId: 'sess-beta',
    title: 'Review database migration',
    mode: 'review',
    projectRoot: '/repo/b',
    messages: [{ role: 'user', content: 'Review migration' }],
  });

  fs.writeFileSync(path.join(mgr.dir, 'broken.json'), '{not-valid-json', 'utf8');

  const all = mgr.listSessions();
  assert.equal(all.total, 2);
  assert.equal(all.corruptedCount, 1);

  const search = mgr.listSessions({ query: 'auth' });
  assert.equal(search.total, 1);
  assert.equal(search.sessions[0].sessionId, 'sess-alpha');

  // Delete active session triggers abort callback
  let abortedId = null;
  const delRes = await mgr.deleteSession('sess-alpha', {
    activeSessionId: 'sess-alpha',
    onAbortActive: async (id) => {
      abortedId = id;
    },
  });
  assert.equal(delRes.ok, true);
  assert.equal(abortedId, 'sess-alpha');
  assert.equal(mgr.listSessions().total, 1);

  // Unconfirmed clear must fail
  const unconfirmed = await mgr.clearHistory({ confirmed: false });
  assert.equal(unconfirmed.ok, false);
  assert.equal(mgr.listSessions().total, 1);

  // Confirmed clear succeeds
  const cleared = await mgr.clearHistory({ confirmed: true });
  assert.equal(cleared.ok, true);
  assert.equal(mgr.listSessions().total, 0);

  fs.rmSync(baseDir, { recursive: true, force: true });
});

test('exportTask and copyDiagnostics are separated and diagnostics never leak secrets, prompts, code, or terminal output', () => {
  const baseDir = makeTempDir('perkilo-diag-');
  const mgr = new HistoryManager({ baseDir });

  const j = new SessionJournal('sess-export', { baseDir });
  j.snapshot({
    sessionId: 'sess-export',
    title: 'Exportable task',
    mode: 'code',
    projectRoot: '/repo/app',
    messages: [
      { role: 'user', content: 'SECRET_PROMPT_MARKER: fix Bearer sk-topsecret1234567890123456' },
      { role: 'assistant', content: 'SECRET_CODE_MARKER: function leak() {}' },
    ],
  });

  const exported = mgr.exportTask('sess-export', { format: 'markdown' });
  assert.equal(exported.ok, true);
  assert.match(exported.content || '', /SECRET_PROMPT_MARKER/);
  assert.doesNotMatch(exported.content || '', /sk-topsecret1234567890123456/);

  const bundle = buildDiagnosticBundle({
    appVersion: '0.1.0',
    permissionMode: 'acceptEdits',
    accountCount: 2,
    activeAccountPlans: ['pro'],
    task: {
      id: 'sess-export',
      mode: 'code',
      state: 'completed',
      requestCount: 3,
      routeLine: 'claude-sonnet',
    },
    stages: [
      {
        seq: 1,
        stage: 'execute_command',
        ok: true,
        exitCode: 0,
        decision: 'allow',
        reason: 'Bearer pplx-1234567890abcdef1234567890',
        // @ts-expect-error extra forbidden fields must be stripped by allowlist
        command: 'SECRET_TERMINAL_CMD_MARKER',
        stdout: 'SECRET_TERMINAL_OUTPUT_MARKER',
        prompt: 'SECRET_PROMPT_MARKER',
        code: 'SECRET_CODE_MARKER',
      },
    ],
  });

  const serialized = serializeDiagnosticBundle(bundle);
  assert.equal(bundle.redacted, true);
  assert.doesNotMatch(serialized, /pplx-1234567890abcdef1234567890/);
  assert.doesNotMatch(serialized, /SECRET_PROMPT_MARKER/);
  assert.doesNotMatch(serialized, /SECRET_CODE_MARKER/);
  assert.doesNotMatch(serialized, /SECRET_TERMINAL_CMD_MARKER/);
  assert.doesNotMatch(serialized, /SECRET_TERMINAL_OUTPUT_MARKER/);

  fs.rmSync(baseDir, { recursive: true, force: true });
});

test('CheckpointManager and RewindService detect dirty/external conflicts, sync DocumentService, and avoid command replay', async () => {
  const baseDir = makeTempDir('perkilo-rec-base-');
  const projectRoot = makeTempDir('perkilo-rec-proj-');
  const targetRel = 'src/app.mjs';
  fs.mkdirSync(path.join(projectRoot, 'src'), { recursive: true });
  fs.writeFileSync(path.join(projectRoot, targetRel), 'export const v = 1;\n', 'utf8');

  const store = new DocumentStore();
  const fileBroker = new FileBroker({
    sessionId: 'rec-test',
    projectRoot,
    policyContext: makePolicyContext(),
    documentStore: store,
  });
  const docService = new DocumentService({ fileBroker });
  await docService.openDocument({ path: targetRel });

  const cpMgr = new CheckpointManager({ baseDir });
  const rewind = new RewindService({ checkpointManager: cpMgr });

  // Simulate write to v2 and checkpoint recording v1 -> v2
  const editPreview = await fileBroker.previewEdit({
    operation: 'write_to_file',
    path: targetRel,
    content: 'export const v = 2;\n',
  });
  await fileBroker.applyEdit({ previewId: editPreview.previewId });
  docService.updateBuffer({ path: targetRel, content: 'export const v = 2;\n' });
  await docService.saveDocument({ path: targetRel });

  const cp = cpMgr.createCheckpoint({
    sessionId: 'rec-test',
    turnIndex: 1,
    conversationBoundary: { messageCount: 2, compacted: false },
    unknownCommandState: { hasUnconfirmed: true, commands: ['npm run migrate'] },
    files: [
      {
        relativePath: targetRel,
        existedBefore: true,
        previousContent: 'export const v = 1;\n',
        postWriteContent: 'export const v = 2;\n',
      },
    ],
  });

  // Make buffer dirty -> preview must flag dirtyConflicts and refuse unforced rewind
  docService.updateBuffer({ path: targetRel, content: 'export const v = 999;\n' });
  const dirtyPreview = rewind.previewRewind({
    sessionId: 'rec-test',
    checkpointId: cp.checkpointId,
    projectRoot,
    documentService: docService,
  });
  assert.equal(dirtyPreview.ok, true);
  assert.deepEqual(dirtyPreview.dirtyConflicts, [targetRel]);
  assert.equal(dirtyPreview.warnings.length, 1);

  const blockedRewind = await rewind.executeRewind({
    sessionId: 'rec-test',
    checkpointId: cp.checkpointId,
    projectRoot,
    fileBroker,
    documentService: docService,
    confirmed: true,
  });
  /** @type {any} */
  const blocked = blockedRewind;
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'DIRTY_CONFLICT');

  // Force overwrite dirty -> restores disk & syncs DocumentService buffer to v1
  const executed = /** @type {any} */ (await rewind.executeRewind({
    sessionId: 'rec-test',
    checkpointId: cp.checkpointId,
    projectRoot,
    fileBroker,
    documentService: docService,
    confirmed: true,
    allowOverwriteDirty: true,
  }));
  assert.equal(executed.ok, true);
  assert.equal(executed.noReplaySideEffects, true);
  assert.equal(fs.readFileSync(path.join(projectRoot, targetRel), 'utf8'), 'export const v = 1;\n');
  const activeTab = docService.getActiveTab();
  assert.equal(activeTab?.content, 'export const v = 1;\n');
  assert.equal(activeTab?.dirty, false);

  fs.rmSync(baseDir, { recursive: true, force: true });
  fs.rmSync(projectRoot, { recursive: true, force: true });
});
