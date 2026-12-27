import assert from 'node:assert/strict';
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import { DocumentService } from '@perkilo/documents';
import { DocumentStore, FileBroker } from '@perkilo/host-files';
import { WorktreeManager } from '@perkilo/worktrees';

/** @param {string} prefix */
function makeTempDir(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/**
 * @param {string} cwd
 * @param {string[]} args
 */
function git(cwd, args) {
  const res = cp.spawnSync('git', args, { cwd, encoding: 'utf8' });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr}`);
  }
  return res.stdout.trim();
}

/** @returns {import('@perkilo/policy').BrokerPolicyContext} */
function makePolicyContext() {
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
  };
}

test('WorktreeManager handles non-git directories gracefully', () => {
  const dir = makeTempDir('perkilo-nongit-');
  const mgr = new WorktreeManager();
  const res = mgr.createWorktree({ projectRoot: dir, taskId: 't-nongit' });
  assert.equal(res.ok, false);
  assert.match(res.error || '', /Git repository/i);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('WorktreeManager creates isolated worktree, checks conflicts/dirty buffers, applies without auto-commit, and discards only owned', async () => {
  const repo = makeTempDir('perkilo-wt-repo-');
  git(repo, ['init']);
  git(repo, ['config', 'user.email', 'test@perkilo.local']);
  git(repo, ['config', 'user.name', 'PerKilo Test']);
  fs.writeFileSync(path.join(repo, 'index.mjs'), 'export const x = 1;\n', 'utf8');
  git(repo, ['add', '.']);
  git(repo, ['commit', '-m', 'init']);
  const headBefore = git(repo, ['rev-parse', 'HEAD']);

  const store = new DocumentStore();
  const fileBroker = new FileBroker({
    sessionId: 'wt-test',
    projectRoot: repo,
    policyContext: makePolicyContext(),
    documentStore: store,
  });
  const docService = new DocumentService({ fileBroker });
  await docService.openDocument({ path: 'index.mjs' });

  const mgr = new WorktreeManager();
  const created = mgr.createWorktree({ projectRoot: repo, taskId: 'task-wt-1', name: 'feat-1' });
  assert.equal(created.ok, true);
  assert.ok(created.handle);

  // Enforce worktree boundary blocks git -C to main repo
  const boundary = mgr.enforceToolBoundary(
    { name: 'execute_command', params: { command: `git -C "${repo}" status` } },
    { worktreeRoot: created.handle.worktreePath, mainRepoRoot: repo }
  );
  assert.equal(boundary.ok, false);

  // Modify file inside worktree
  fs.writeFileSync(path.join(created.handle.worktreePath, 'index.mjs'), 'export const x = 2;\n', 'utf8');

  // Dirty buffer in main DocumentService blocks unforced apply
  docService.updateBuffer({ path: 'index.mjs', content: 'export const x = 99;\n' });
  const dirtyApply = /** @type {any} */ (await mgr.applyWorktree({
    worktreeId: created.handle.worktreeId,
    fileBroker,
    documentService: docService,
    confirmed: true,
  }));
  assert.equal(dirtyApply.ok, false);
  assert.equal(dirtyApply.code, 'DIRTY_CONFLICT');

  // Apply with allowOverwriteDirty succeeds, syncs DocumentService, and does NOT auto-commit
  const applied = /** @type {any} */ (await mgr.applyWorktree({
    worktreeId: created.handle.worktreeId,
    fileBroker,
    documentService: docService,
    confirmed: true,
    allowOverwriteDirty: true,
  }));
  assert.equal(applied.ok, true);
  assert.equal(applied.autoCommitted, false);
  assert.equal(applied.autoPushed, false);
  assert.equal(fs.readFileSync(path.join(repo, 'index.mjs'), 'utf8'), 'export const x = 2;\n');
  assert.equal(docService.getActiveTab()?.content, 'export const x = 2;\n');
  assert.equal(git(repo, ['rev-parse', 'HEAD']), headBefore);

  // Foreign worktree cannot be discarded
  const foreignDiscard = mgr.discardWorktree({ worktreeId: 'foreign-wt', confirmed: true });
  assert.equal(foreignDiscard.ok, false);

  // Unconfirmed discard refused
  const unconfirmedDiscard = mgr.discardWorktree({ worktreeId: created.handle.worktreeId, confirmed: false });
  assert.equal(unconfirmedDiscard.ok, false);

  // Confirmed discard removes owned worktree
  const discarded = mgr.discardWorktree({ worktreeId: created.handle.worktreeId, confirmed: true });
  assert.equal(discarded.ok, true);
  assert.equal(fs.existsSync(created.handle.worktreePath), false);

  fs.rmSync(repo, { recursive: true, force: true });
});
