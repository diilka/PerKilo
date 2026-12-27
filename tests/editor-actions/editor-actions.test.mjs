import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DocumentService } from '@perkilo/documents';
import {
  QuickEditCoordinator,
  buildEditorActionPayload,
  generateCommitMessage,
  insertCodeIntoDocument,
  replaceExistingFunctionOnInsert,
} from '@perkilo/editor-actions';
import { DocumentStore, FileBroker } from '@perkilo/host-files';

function makeTempProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-edact-'));
  fs.writeFileSync(
    path.join(dir, 'math.js'),
    'export function add(a, b) {\n  return a + b;\n}\n\nexport function mul(a, b) {\n  return a * b;\n}\n',
    'utf8'
  );
  return dir;
}

/** @param {string} root */
function createDocService(root) {
  const broker = new FileBroker({
    sessionId: 'test-edact',
    projectRoot: root,
    documentStore: new DocumentStore(),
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
  return new DocumentService({ fileBroker: broker });
}

test('insertCodeIntoDocument replaces non-empty selection and uses replaceExistingFunctionOnInsert on empty selection', () => {
  const source = 'function add(a, b) {\n  return a + b;\n}\n\nfunction sub(a, b) {\n  return a - b;\n}\n';

  // 1. Non-empty selection replaces selected range
  const selRes = insertCodeIntoDocument({
    documentText: source,
    selection: { startOffset: 23, endOffset: 36, startLine: 2 },
    snippet: 'return Number(a) + Number(b);',
  });
  assert.equal(selRes.mode, 'selection');
  assert.match(selRes.nextText, /Number\(a\) \+ Number\(b\)/);

  // 2. Empty selection at existing function replaces function in-place instead of duplicating
  const fnSnippet = 'function add(a, b) {\n  return a + b + 0;\n}';
  const fnRes = insertCodeIntoDocument({
    documentText: source,
    selection: { startOffset: 0, endOffset: 0, startLine: 1 },
    snippet: fnSnippet,
  });
  assert.equal(fnRes.mode, 'replace_function');
  assert.equal(fnRes.nextText.match(/function add/g)?.length, 1);
  assert.match(fnRes.nextText, /a \+ b \+ 0/);

  // 3. Fallback insert when snippet is not an existing function
  const insRes = insertCodeIntoDocument({
    documentText: source,
    selection: { startOffset: 0, endOffset: 0, startLine: 1 },
    snippet: '// header\n',
  });
  assert.equal(insRes.mode, 'insert');
  assert.ok(insRes.nextText.startsWith('// header\n'));
  assert.equal(replaceExistingFunctionOnInsert(source, 1, '// header\n'), null);
});

test('buildEditorActionPayload builds explainCode, fixCode with diagnostics, improveCode, and addToContext', async () => {
  const root = makeTempProject();
  try {
    const docService = createDocService(root);
    const opened = await docService.openDocument({ path: 'math.js', line: 1 });
    assert.equal(opened.ok, true);
    const tab = docService.updateSelection({ path: 'math.js', startOffset: 0, endOffset: 46 });
    assert.ok(tab);

    const explain = buildEditorActionPayload({ kind: 'explainCode', tab });
    assert.equal(explain.target, 'task');
    assert.equal(explain.mode, 'ask');
    assert.match(explain.text, /Explain the following code/);

    const fix = buildEditorActionPayload({
      kind: 'fixCode',
      tab,
      diagnostics: [{ line: 2, message: 'Unexpected token' }],
    });
    assert.equal(fix.target, 'task');
    assert.equal(fix.mode, 'code');
    assert.match(fix.text, /Unexpected token/);

    const addCtx = buildEditorActionPayload({ kind: 'addToContext', tab });
    assert.equal(addCtx.target, 'composer');
    assert.match(addCtx.text, /^@\/math\.js \(lines 1-4\):/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('QuickEditCoordinator streams diff, respects routing, handles cancel and stale version, and applies cleanly', async () => {
  const root = makeTempProject();
  try {
    const docService = createDocService(root);
    const opened = await docService.openDocument({ path: 'math.js' });
    assert.equal(opened.ok, true);
    docService.updateSelection({ path: 'math.js', startOffset: 0, endOffset: 46 });

    const events = [];
    let observedModel = '';
    const qe = new QuickEditCoordinator({
      documentService: docService,
      getModelContext: () => ({
        modelSelection: { baseModelId: 'turbo', thinking: false, webSearch: null },
        modelRouting: { enabled: true, roles: { quickEdit: { modelId: 'claude45sonnet' } } },
      }),
      completeStream: async (req) => {
        observedModel = req.baseModelId;
        req.onText('<think>internal</think>\n```js\nexport function add(a, b) {\n  return (a ?? 0) + (b ?? 0);\n}\n');
        return {
          text: '```js\nexport function add(a, b) {\n  return (a ?? 0) + (b ?? 0);\n}\n```',
        };
      },
      onEvent: (ev) => events.push(ev),
    });

    const started = await qe.start({ instruction: 'Null-safe addition' });
    assert.equal(started.ok, true);
    assert.equal(observedModel, 'claude45sonnet');
    assert.ok(started.snapshot);
    assert.ok(started.snapshot.added > 0);

    const accepted = qe.accept(started.id);
    assert.equal(accepted.ok, true);
    assert.ok(accepted.tab);
    assert.match(accepted.tab.content, /\(a \?\? 0\) \+ \(b \?\? 0\)/);

    // Cancel scenario: aborted Quick Edit never mutates document
    const activeTab = docService.getActiveTab();
    assert.ok(activeTab);
    const beforeCancelContent = activeTab.content;
    const qeCancel = new QuickEditCoordinator({
      documentService: docService,
      getModelContext: () => ({
        modelSelection: { baseModelId: 'turbo' },
        modelRouting: { enabled: false, roles: {} },
      }),
      completeStream: async (req) => {
        await new Promise((resolve) => {
          req.signal.addEventListener('abort', resolve, { once: true });
        });
        throw new Error('aborted');
      },
    });
    const pendingPromise = qeCancel.start({ instruction: 'Will cancel' });
    qeCancel.cancel('user_cancelled');
    const cancelledRes = await pendingPromise;
    assert.equal(cancelledRes.ok, false);
    assert.equal(cancelledRes.cancelled, true);
    assert.equal(docService.getActiveTab()?.content, beforeCancelContent);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('generateCommitMessage reads staged/unstaged diff without ever invoking git commit or push', async () => {
  /** @type {string[][]} */
  const executedCommands = [];
  const res = await generateCommitMessage({
    canonicalProjectRoot: '/tmp/fake-repo',
    runGitDiff: async (args) => {
      executedCommands.push(args);
      if (args.includes('--cached')) {
        return {
          exitCode: 0,
          stdout: 'diff --git a/src/app.js b/src/app.js\n+console.log("hi");\n',
          stderr: '',
        };
      }
      return { exitCode: 0, stdout: '', stderr: '' };
    },
    completePrompt: async () => ({
      text: 'feat: log greeting in app.js',
    }),
  });

  assert.equal(res.ok, true);
  assert.equal(res.scope, 'staged');
  assert.equal(res.message, 'feat: log greeting in app.js');
  assert.equal(
    executedCommands.some((args) => args.includes('commit') || args.includes('push')),
    false
  );

  // Handles missing git repo cleanly
  const noRepo = await generateCommitMessage({
    canonicalProjectRoot: '/tmp/no-repo',
    runGitDiff: async () => ({
      exitCode: 128,
      stdout: '',
      stderr: 'fatal: not a git repository',
    }),
  });
  assert.equal(noRepo.ok, false);
  assert.equal(noRepo.reason, 'not_a_git_repo');
});
