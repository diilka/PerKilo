import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { evaluateBrokerPolicy } from '@perkilo/policy';
import {
  DocumentStore,
  FILE_ERROR_CODES,
  FileBroker,
  FileBrokerError,
  MAX_READ_FILE_BYTES,
} from '@perkilo/host-files';
import { computeArgsHash } from '@perkilo/protocol';

function baseAutoApprove(overrides = {}) {
  return {
    enabled: false,
    read: false,
    readOutsideWorkspace: false,
    write: false,
    execute: false,
    modeSwitch: false,
    subtasks: false,
    todo: false,
    retry: false,
    mcp: false,
    web: false,
    ...overrides,
  };
}

function basePolicy(overrides = {}) {
  return {
    mode: /** @type {const} */ ('code'),
    permissionMode: /** @type {const} */ ('default'),
    autoApprove: baseAutoApprove(),
    fullAuto: false,
    allow: [],
    ask: [],
    deny: [],
    protectSecrets: true,
    ...overrides,
  };
}

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-step005-'));
  const projectA = path.join(root, 'project-a');
  const projectB = path.join(root, 'project-b');
  const extraDir = path.join(root, 'extra-allowed');
  const outsideDir = path.join(root, 'outside');
  const fakeHome = path.join(root, 'fake-home');

  fs.mkdirSync(projectA, { recursive: true });
  fs.mkdirSync(projectB, { recursive: true });
  fs.mkdirSync(extraDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.mkdirSync(fakeHome, { recursive: true });

  return {
    root,
    projectA: fs.realpathSync(projectA),
    projectB: fs.realpathSync(projectB),
    extraDir: fs.realpathSync(extraDir),
    outsideDir: fs.realpathSync(outsideDir),
    fakeHome: fs.realpathSync(fakeHome),
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
    },
  };
}

test('traversal, absolute path, and symlink: Class A (forbidden/unapproved) vs Class B (explicitly allowed)', async () => {
  const env = makeTempEnv();
  try {
    const outsideFile = path.join(env.outsideDir, 'secret-outside.txt');
    const extraFile = path.join(env.extraDir, 'shared.txt');
    fs.writeFileSync(outsideFile, 'OUTSIDE_DATA\n', 'utf8');
    fs.writeFileSync(extraFile, 'EXTRA_DATA\n', 'utf8');

    // Symlink inside projectA pointing outside (unapproved)
    const escapeLink = path.join(env.projectA, 'escape-link.txt');
    fs.symlinkSync(outsideFile, escapeLink);

    // Symlinked directory inside projectA pointing outside
    const escapeDirLink = path.join(env.projectA, 'escape-dir');
    fs.symlinkSync(env.outsideDir, escapeDirLink);

    // Symlink inside projectA pointing to extraDir (which IS in additionalDirectories)
    const allowedLink = path.join(env.projectA, 'allowed-extra.txt');
    fs.symlinkSync(extraFile, allowedLink);

    const broker = new FileBroker({
      sessionId: 'sess-1',
      projectRoot: env.projectA,
      additionalDirectories: [env.extraDir],
      policyContext: basePolicy({
        permissionMode: 'acceptEdits',
        autoApprove: baseAutoApprove({ enabled: true, read: true, write: true }),
        home: env.fakeHome,
      }),
    });

    // Class A1: parent traversal outside root -> requires approval (not auto-approved)
    const travRes = await broker.readFile({ path: '../outside/secret-outside.txt' });
    assert.equal(travRes.status, 'approval_required');

    // Class A2: absolute path outside root -> requires approval
    const absOutsideRes = await broker.readFile({ path: outsideFile });
    assert.equal(absOutsideRes.status, 'approval_required');

    // Class A3: symlink escape -> requires approval
    const symRes = await broker.readFile({ path: 'escape-link.txt' });
    assert.equal(symRes.status, 'approval_required');

    // Class A4: new file under symlinked directory -> still detected as outside workspace
    const nestedPreview = await broker.previewEdit({
      path: 'escape-dir/nested/new.txt',
      operation: 'write_to_file',
      content: 'pwned\n',
    });
    assert.equal(nestedPreview.status, 'approval_required');

    // Class A5: listFiles / searchFiles do not follow symlinks escaping allowed roots
    const listRes = await broker.listFiles({ path: '.', recursive: true });
    assert.equal(listRes.ok, true);
    assert.ok(listRes.entries);
    assert.equal(listRes.entries.includes('escape-dir/secret-outside.txt'), false);

    // Class B1: additionalDirectories works via absolute path without extra prompt
    const extraRead = await broker.readFile({ path: extraFile });
    assert.equal(extraRead.ok, true);
    assert.ok(extraRead.text);
    assert.match(extraRead.text, /EXTRA_DATA/);

    // Class B2: symlink pointing to additionalDirectories works seamlessly
    const allowedLinkRead = await broker.readFile({ path: 'allowed-extra.txt' });
    assert.equal(allowedLinkRead.ok, true);
    assert.ok(allowedLinkRead.text);
    assert.match(allowedLinkRead.text, /EXTRA_DATA/);

    // Class B3: explicit allow rule with absolute path (//...) permits read & edit outside root
    broker.updatePolicyContext({
      allow: [`Read(//${outsideFile.replace(/^\//, '')})`, `Edit(//${outsideFile.replace(/^\//, '')})`],
    });
    const explicitRead = await broker.readFile({ path: outsideFile });
    assert.equal(explicitRead.ok, true);
    assert.ok(explicitRead.text);
    assert.match(explicitRead.text, /OUTSIDE_DATA/);

    const explicitPreview = await broker.previewEdit({
      path: outsideFile,
      operation: 'write_to_file',
      content: 'UPDATED_EXPLICIT\n',
    });
    assert.equal(explicitPreview.status, 'ready');
    const explicitApply = await broker.applyEdit({ previewId: explicitPreview.previewId });
    assert.equal(explicitApply.ok, true);
    assert.equal(fs.readFileSync(outsideFile, 'utf8'), 'UPDATED_EXPLICIT\n');
  } finally {
    env.cleanup();
  }
});

test('TOCTOU guard: symlink target swap between previewEdit and applyEdit is blocked without writing', async () => {
  const env = makeTempEnv();
  try {
    const safeFile = path.join(env.projectA, 'safe.txt');
    const outsideTarget = path.join(env.outsideDir, 'do-not-touch.txt');
    fs.writeFileSync(safeFile, 'line1\n', 'utf8');
    fs.writeFileSync(outsideTarget, 'ORIGINAL_OUTSIDE\n', 'utf8');

    const linkPath = path.join(env.projectA, 'target.txt');
    fs.symlinkSync(safeFile, linkPath);

    const broker = new FileBroker({
      sessionId: 'sess-toctou',
      projectRoot: env.projectA,
      policyContext: basePolicy({ permissionMode: 'acceptEdits', home: env.fakeHome }),
    });

    const preview = await broker.previewEdit({
      path: 'target.txt',
      operation: 'write_to_file',
      content: 'OVERWRITTEN\n',
    });
    assert.equal(preview.status, 'ready');

    // Attacker swaps symlink target after preview but before apply
    fs.unlinkSync(linkPath);
    fs.symlinkSync(outsideTarget, linkPath);

    await assert.rejects(
      () => broker.applyEdit({ previewId: preview.previewId }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_SYMLINK_ESCAPE
    );

    assert.equal(fs.readFileSync(outsideTarget, 'utf8'), 'ORIGINAL_OUTSIDE\n');
  } finally {
    env.cleanup();
  }
});

test('OS permission denied (EACCES): fails explicitly and leaves no temp file', async () => {
  const env = makeTempEnv();
  const roDir = path.join(env.projectA, 'readonly-dir');
  try {
    fs.mkdirSync(roDir, { recursive: true });
    const target = path.join(roDir, 'file.txt');
    fs.writeFileSync(target, 'initial\n', 'utf8');
    fs.chmodSync(roDir, 0o555);

    const broker = new FileBroker({
      sessionId: 'sess-eacces',
      projectRoot: env.projectA,
      policyContext: basePolicy({ permissionMode: 'acceptEdits', home: env.fakeHome }),
    });

    const preview = await broker.previewEdit({
      path: 'readonly-dir/file.txt',
      operation: 'write_to_file',
      content: 'new-content\n',
    });
    assert.equal(preview.status, 'ready');

    await assert.rejects(
      () => broker.applyEdit({ previewId: preview.previewId }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_OS_PERMISSION_DENIED
    );

    fs.chmodSync(roDir, 0o755);
    const entries = fs.readdirSync(roDir);
    assert.deepEqual(entries, ['file.txt']);
    assert.equal(fs.readFileSync(target, 'utf8'), 'initial\n');
  } finally {
    fs.chmodSync(roDir, 0o755);
    env.cleanup();
  }
});

test('stale diff: modifying file after previewEdit rejects applyEdit with ERR_STALE_DOCUMENT', async () => {
  const env = makeTempEnv();
  try {
    const filePath = path.join(env.projectA, 'app.js');
    fs.writeFileSync(filePath, 'const a = 1;\nconst b = 2;\n', 'utf8');

    const broker = new FileBroker({
      sessionId: 'sess-stale',
      projectRoot: env.projectA,
      policyContext: basePolicy({ permissionMode: 'acceptEdits', home: env.fakeHome }),
    });

    const preview = await broker.previewEdit({
      path: 'app.js',
      operation: 'apply_diff',
      diff: '<<<<<<< SEARCH\nconst a = 1;\n=======\nconst a = 10;\n>>>>>>> REPLACE',
    });
    assert.equal(preview.status, 'ready');

    // External modification happens before applyEdit
    fs.writeFileSync(filePath, 'const a = 999;\nconst b = 2;\n', 'utf8');

    await assert.rejects(
      () => broker.applyEdit({ previewId: preview.previewId }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_STALE_DOCUMENT
    );

    assert.equal(fs.readFileSync(filePath, 'utf8'), 'const a = 999;\nconst b = 2;\n');
  } finally {
    env.cleanup();
  }
});

test('unsaved document & checkpoints: DocumentStore acts as single source of truth', async () => {
  const env = makeTempEnv();
  try {
    const filePath = path.join(env.projectA, 'notes.md');
    fs.writeFileSync(filePath, 'disk line\n', 'utf8');

    const store = new DocumentStore();
    store.openDocument(filePath, 'disk line\n');
    store.setUnsavedContent(filePath, 'unsaved buffer line\n');

    const broker = new FileBroker({
      sessionId: 'sess-doc',
      projectRoot: env.projectA,
      documentStore: store,
      policyContext: basePolicy({
        permissionMode: 'acceptEdits',
        autoApprove: baseAutoApprove({ enabled: true, read: true }),
        home: env.fakeHome,
      }),
    });

    // readFile sees the unsaved buffer from DocumentStore
    const readRes = await broker.readFile({ path: 'notes.md' });
    assert.equal(readRes.ok, true);
    assert.equal(readRes.dirty, true);
    assert.equal(readRes.source, 'open-document');
    assert.match(readRes.text, /unsaved buffer line/);

    // previewEdit without allowUnsavedOverwrite refuses to clobber unsaved buffer
    await assert.rejects(
      () =>
        broker.previewEdit({
          path: 'notes.md',
          operation: 'write_to_file',
          content: 'replaced\n',
        }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_UNSAVED_DOCUMENT
    );

    // With allowUnsavedOverwrite, diff is computed against unsaved buffer and saved atomically
    const preview = await broker.previewEdit({
      path: 'notes.md',
      operation: 'replace_in_file',
      search: 'unsaved buffer',
      replace: 'committed',
      allowUnsavedOverwrite: true,
    });
    assert.equal(preview.status, 'ready');
    const applied = await broker.applyEdit({ previewId: preview.previewId });
    assert.equal(applied.ok, true);
    assert.equal(applied.checkpoint.seq, 1);
    assert.equal(applied.checkpoint.beforeContent, 'unsaved buffer line\n');
    assert.equal(applied.checkpoint.afterContent, 'committed line\n');
    assert.equal(fs.readFileSync(filePath, 'utf8'), 'committed line\n');
    assert.equal(store.getDocument(filePath)?.dirty, false);
  } finally {
    env.cleanup();
  }
});

test('switchProject invalidates pending approvals and previews', async () => {
  const env = makeTempEnv();
  try {
    const fileA = path.join(env.projectA, 'index.ts');
    fs.writeFileSync(fileA, 'export const v = 1;\n', 'utf8');

    const broker = new FileBroker({
      sessionId: 'sess-switch',
      projectRoot: env.projectA,
      policyContext: basePolicy({ permissionMode: 'default', home: env.fakeHome }),
    });

    const preview = await broker.previewEdit({
      path: 'index.ts',
      operation: 'write_to_file',
      content: 'export const v = 2;\n',
    });
    assert.equal(preview.status, 'approval_required');
    assert.ok(preview.approvalRequest);

    const aprSwitch = preview.approvalRequest;
    assert.ok(aprSwitch);

    const switched = broker.switchProject(env.projectB);
    assert.equal(switched.invalidatedApprovals, 1);
    assert.equal(switched.invalidatedPreviews, 1);

    await assert.rejects(
      () =>
        broker.applyEdit({
          previewId: preview.previewId,
          approvalResponse: {
            approvalId: aprSwitch.approvalId,
            sessionId: 'sess-switch',
            canonicalProjectRoot: env.projectA,
            operation: 'write_to_file',
            argsHash: aprSwitch.argsHash,
            decision: 'yes',
          },
        }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_INVALID_APPROVAL
    );
  } finally {
    env.cleanup();
  }
});

test('protected-config:, secrets, manual, autoApprove, plan, and Full Auto semantics', async () => {
  const env = makeTempEnv();
  try {
    const settingsDir = path.join(env.projectA, '.perplexicode');
    fs.mkdirSync(settingsDir, { recursive: true });
    const protectedFile = path.join(settingsDir, 'settings.json');
    fs.writeFileSync(protectedFile, '{"ok":true}\n', 'utf8');

    const envSecret = path.join(env.projectA, '.env');
    const envTemplate = path.join(env.projectA, '.env.example');
    const normalFile = path.join(env.projectA, 'main.ts');
    fs.writeFileSync(envSecret, 'SECRET=123\n', 'utf8');
    fs.writeFileSync(envTemplate, 'SECRET=placeholder\n', 'utf8');
    fs.writeFileSync(normalFile, 'console.log(1);\n', 'utf8');

    // 1. protected-config: requires manual ask even under acceptEdits + autoApprove.write + PreToolUse allow hook
    const hookAllowDecision = evaluateBrokerPolicy(
      basePolicy({
        permissionMode: 'acceptEdits',
        autoApprove: baseAutoApprove({ enabled: true, write: true }),
        hookResult: { permission: 'allow' },
        home: env.fakeHome,
      }),
      { name: 'write_to_file', params: { path: '.perplexicode/settings.json' } },
      env.projectA
    );
    assert.equal(hookAllowDecision.decision, 'ask');
    assert.match(hookAllowDecision.source, /^protected-config:/);

    // 2. Full Auto refuses protected-config:, secrets:, and permissions.ask: without waiting
    const broker = new FileBroker({
      sessionId: 'sess-modes',
      projectRoot: env.projectA,
      policyContext: basePolicy({
        fullAuto: true,
        ask: ['Edit(locked.ts)'],
        home: env.fakeHome,
      }),
    });

    await assert.rejects(
      () =>
        broker.previewEdit({
          path: '.perplexicode/settings.json',
          operation: 'write_to_file',
          content: '{"hacked":true}\n',
        }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_PERMISSION_DENIED
    );

    await assert.rejects(
      () => broker.readFile({ path: '.env' }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_PERMISSION_DENIED
    );

    await assert.rejects(
      () =>
        broker.previewEdit({
          path: 'locked.ts',
          operation: 'write_to_file',
          content: 'x\n',
        }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_PERMISSION_DENIED
    );

    // .env.example template is readable even with protectSecrets: true
    const tplRead = await broker.readFile({ path: '.env.example' });
    assert.equal(tplRead.ok, true);

    // Normal file in Full Auto succeeds without waiting
    const faPreview = await broker.previewEdit({
      path: 'main.ts',
      operation: 'write_to_file',
      content: 'console.log(2);\n',
    });
    assert.equal(faPreview.status, 'ready');
    const faApply = await broker.applyEdit({ previewId: faPreview.previewId });
    assert.equal(faApply.ok, true);

    // 3. Plan mode denies edits but allows reads (with autoApprove.read or Read allow rule)
    broker.updatePolicyContext({
      fullAuto: false,
      permissionMode: 'plan',
      autoApprove: baseAutoApprove({ enabled: true, read: true }),
    });
    await assert.rejects(
      () =>
        broker.previewEdit({
          path: 'main.ts',
          operation: 'write_to_file',
          content: 'console.log(3);\n',
        }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_PERMISSION_DENIED
    );
    const planRead = await broker.readFile({ path: 'main.ts' });
    assert.equal(planRead.ok, true);

    // 4. Manual mode requires one-time approval with exact argsHash; reuse is rejected
    broker.updatePolicyContext({ permissionMode: 'default', autoApprove: baseAutoApprove({ enabled: false }) });
    const manualPreview = await broker.previewEdit({
      path: 'main.ts',
      operation: 'write_to_file',
      content: 'console.log(4);\n',
    });
    assert.equal(manualPreview.status, 'approval_required');
    const apr = manualPreview.approvalRequest;
    assert.ok(apr);
    assert.equal(
      apr.argsHash,
      computeArgsHash('write_to_file', {
        path: 'main.ts',
        realPath: fs.realpathSync(normalFile),
        baseHash: manualPreview.baseHash,
        nextHash: manualPreview.nextHash,
      })
    );

    const manualApply = await broker.applyEdit({
      previewId: manualPreview.previewId,
      approvalResponse: {
        approvalId: apr.approvalId,
        sessionId: 'sess-modes',
        canonicalProjectRoot: env.projectA,
        operation: 'write_to_file',
        argsHash: apr.argsHash,
        decision: 'yes',
      },
    });
    assert.equal(manualApply.ok, true);
    assert.equal(fs.readFileSync(normalFile, 'utf8'), 'console.log(4);\n');
  } finally {
    env.cleanup();
  }
});

test('binary and large file limits are enforced', async () => {
  const env = makeTempEnv();
  try {
    const pngPath = path.join(env.projectA, 'image.png');
    const nullBinPath = path.join(env.projectA, 'blob.txt');
    const hugePath = path.join(env.projectA, 'huge.txt');

    fs.writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    fs.writeFileSync(nullBinPath, Buffer.from([0x61, 0x00, 0x62]));
    fs.writeFileSync(hugePath, Buffer.alloc(MAX_READ_FILE_BYTES + 16, 0x61));

    const broker = new FileBroker({
      sessionId: 'sess-limits',
      projectRoot: env.projectA,
      policyContext: basePolicy({ permissionMode: 'bypassPermissions', home: env.fakeHome }),
    });

    await assert.rejects(
      () => broker.readFile({ path: 'image.png' }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_BINARY_FILE
    );
    await assert.rejects(
      () => broker.readFile({ path: 'blob.txt' }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_BINARY_FILE
    );
    await assert.rejects(
      () => broker.readFile({ path: 'huge.txt' }),
      (err) => err instanceof FileBrokerError && err.code === FILE_ERROR_CODES.ERR_FILE_TOO_LARGE
    );
  } finally {
    env.cleanup();
  }
});
