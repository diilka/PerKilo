import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DocumentService } from '@perkilo/documents';
import { DocumentStore, FileBroker, FILE_ERROR_CODES } from '@perkilo/host-files';

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-docs-'));
  fs.writeFileSync(path.join(dir, 'app.js'), 'function greet() {\n  return "hello";\n}\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'notes.md'), '# Notes\nLine 2\nLine 3\n', 'utf8');
  fs.writeFileSync(path.join(dir, '.env'), 'SECRET_KEY=topsecret\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'binary.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  return dir;
}

/** @param {string} root */
function createService(root) {
  const store = new DocumentStore();
  const broker = new FileBroker({
    sessionId: 'test-docs',
    projectRoot: root,
    documentStore: store,
    policyContext: {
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
    },
  });
  /** @type {any[]} */
  const events = [];
  const service = new DocumentService({
    fileBroker: broker,
    onEvent: (ev) => events.push(ev),
  });
  return { store, broker, service, events };
}

test('DocumentService opens files, switches tabs, navigates to line, and tracks selection', async () => {
  const root = makeTempProject();
  try {
    const { service } = createService(root);

    const r1 = await service.openDocument({ path: 'app.js', line: 2, column: 3 });
    assert.equal(r1.ok, true);
    assert.equal(r1.tab?.name, 'app.js');
    assert.equal(r1.tab?.languageId, 'javascript');
    assert.equal(r1.tab?.selection.startLine, 2);
    assert.equal(r1.tab?.selection.startColumn, 3);

    const r2 = await service.openDocument({ path: 'notes.md', line: 3 });
    assert.equal(r2.ok, true);
    assert.equal(service.getStateSnapshot().tabs.length, 2);
    assert.equal(service.getActiveTab()?.name, 'notes.md');

    const switched = service.setActiveDocument('app.js');
    assert.equal(switched?.name, 'app.js');
    assert.equal(service.getActiveTab()?.name, 'app.js');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('DocumentService preserves dirty buffers, enforces expectedVersion, and saves atomically via FileBroker', async () => {
  const root = makeTempProject();
  try {
    const { service } = createService(root);
    const opened = await service.openDocument({ path: 'app.js' });
    assert.equal(opened.ok, true);
    assert.ok(opened.tab);
    const v1 = opened.tab.version;

    // Stale version update must fail
    const staleRes = service.updateBuffer({
      path: 'app.js',
      content: 'stale',
      expectedVersion: v1 + 99,
    });
    assert.equal(staleRes.ok, false);
    assert.equal(staleRes.error?.code, FILE_ERROR_CODES.ERR_STALE_DOCUMENT);

    // Valid buffer edit sets dirty: true and increments version
    const editRes = service.updateBuffer({
      path: 'app.js',
      content: 'function greet() {\n  return "updated";\n}\n',
      expectedVersion: v1,
    });
    assert.equal(editRes.ok, true);
    assert.equal(editRes.tab?.dirty, true);
    assert.equal(editRes.tab?.version, v1 + 1);

    // Re-opening the same file must NOT overwrite the dirty buffer from disk
    const reopen = await service.openDocument({ path: 'app.js', line: 1 });
    assert.equal(reopen.ok, true);
    assert.ok(reopen.tab);
    assert.match(reopen.tab.content, /updated/);
    assert.equal(reopen.tab.dirty, true);

    // Closing dirty tab without force requires confirmation
    const closeAttempt = service.closeDocument({ path: 'app.js', force: false });
    assert.equal(closeAttempt.ok, false);
    assert.equal(closeAttempt.reason, 'dirty_confirm_required');

    // Save atomically and verify disk content
    const saved = await service.saveDocument({ path: 'app.js', expectedVersion: editRes.tab?.version });
    assert.equal(saved.ok, true);
    assert.equal(saved.tab?.dirty, false);
    const onDisk = fs.readFileSync(path.join(root, 'app.js'), 'utf8');
    assert.match(onDisk, /updated/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('DocumentService does not overwrite dirty buffer on external disk edit and flags diskConflict', async () => {
  const root = makeTempProject();
  try {
    const { service } = createService(root);
    const opened2 = await service.openDocument({ path: 'app.js' });
    assert.equal(opened2.ok, true);
    assert.ok(opened2.tab);

    service.updateBuffer({
      path: 'app.js',
      content: 'unsaved user edit\n',
      expectedVersion: opened2.tab.version,
    });

    // External disk modification
    fs.writeFileSync(path.join(root, 'app.js'), 'external disk edit\n', 'utf8');
    const syncRes = await service.syncFromDisk('app.js');
    assert.equal(syncRes.updated, false);
    assert.equal(syncRes.conflict, true);
    assert.equal(syncRes.tab?.content, 'unsaved user edit\n');
    assert.equal(syncRes.tab?.diskConflict, true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('DocumentService enforces FileBroker security: blocks .env secrets, binary files, and symlink escapes', async () => {
  const root = makeTempProject();
  const outsideFile = path.join(os.tmpdir(), `outside-${Date.now()}.txt`);
  fs.writeFileSync(outsideFile, 'outside secret', 'utf8');
  fs.symlinkSync(outsideFile, path.join(root, 'escape.txt'));

  try {
    const { service } = createService(root);

    const envRes = await service.openDocument({ path: '.env' });
    assert.equal(envRes.ok, false);

    const binRes = await service.openDocument({ path: 'binary.png' });
    assert.equal(binRes.ok, false);

    const symRes = await service.openDocument({ path: 'escape.txt' });
    assert.equal(symRes.ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(outsideFile, { force: true });
  }
});

test('DocumentService exports and restores open tab state cleanly', async () => {
  const root = makeTempProject();
  try {
    const { service } = createService(root);
    await service.openDocument({ path: 'app.js', line: 2 });
    await service.openDocument({ path: 'notes.md', line: 1 });
    const restorable = service.getRestorableState();
    assert.equal(restorable.openFiles.length, 2);

    const { service: service2 } = createService(root);
    await service2.restoreState(restorable);
    const snap = service2.getStateSnapshot();
    assert.equal(snap.tabs.length, 2);
    assert.equal(snap.activePath, restorable.activePath);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
