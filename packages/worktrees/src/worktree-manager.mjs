import * as cp from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { computeContentHash } from '@perkilo/host-files';
import { enforceWorktreeToolCall, isInsideWorkspace } from '@perkilo/policy';

const OWNER_FILE = '.perkilo-worktree-owner.json';

/**
 * @param {string} cwd
 * @param {string[]} args
 * @returns {{ status: number, stdout: string, stderr: string }}
 */
function runGit(cwd, args) {
  const res = cp.spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout || '',
    stderr: res.stderr || (res.error ? res.error.message : ''),
  };
}

/**
 * @param {string | undefined} raw
 * @returns {string}
 */
export function sanitizeWorktreeName(raw) {
  const trimmed = (raw || '').trim();
  if (!trimmed || trimmed === 'true' || trimmed === '1') {
    const stamp = Date.now().toString(36).slice(-5);
    const rand = crypto.randomBytes(2).toString('hex');
    return `wt-${stamp}-${rand}`;
  }
  const cleaned = trimmed
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    throw new Error(`Invalid worktree name: '${raw}'.`);
  }
  return cleaned;
}

/**
 * Inspects the main Git checkout for repository validity and uncommitted changes.
 * @param {string} cwd
 */
export function inspectMainCheckoutDirty(cwd) {
  const top = runGit(cwd, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0 || !top.stdout.trim()) {
    return {
      isGitRepo: false,
      repoRoot: path.resolve(cwd),
      headCommit: '',
      dirty: false,
      dirtyFiles: [],
      warningMessage: 'Workspace is not a Git repository.',
    };
  }

  const repoRoot = fs.realpathSync(top.stdout.trim());
  const head = runGit(repoRoot, ['rev-parse', 'HEAD']);
  const status = runGit(repoRoot, ['status', '--porcelain']);
  const dirtyFiles = status.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.slice(2).trim());

  return {
    isGitRepo: true,
    repoRoot,
    headCommit: head.status === 0 ? head.stdout.trim() : '',
    dirty: dirtyFiles.length > 0,
    dirtyFiles,
    ...(dirtyFiles.length > 0
      ? { warningMessage: `Main checkout has ${dirtyFiles.length} uncommitted file(s).` }
      : {}),
  };
}

/**
 * @typedef {{
 *   worktreeId: string,
 *   name: string,
 *   taskId: string,
 *   worktreePath: string,
 *   mainRepoRoot: string,
 *   baseCommit: string,
 *   branchName: string,
 *   owner: 'perkilo',
 *   createdAt: number,
 * }} OwnedWorktreeHandle
 */

/**
 * Manages PerKilo-owned isolated Git worktrees, conflict/dirty-buffer checks,
 * and non-committing Apply / Discard lifecycle.
 */
export class WorktreeManager {
  constructor() {
    /** @type {Map<string, OwnedWorktreeHandle>} */
    this.handles = new Map();
  }

  /**
   * Re-export of Policy's strict worktree boundary check (`git -C`, symlinks, escapes).
   * @param {import('@perkilo/policy').GateToolCall} tool
   * @param {{ worktreeRoot: string, mainRepoRoot?: string }} isolation
   */
  enforceToolBoundary(tool, isolation) {
    const base = enforceWorktreeToolCall(tool, isolation, isolation.worktreeRoot);
    if (!base.ok) return base;
    if (tool.name === 'execute_command' && typeof tool.params?.command === 'string') {
      const gitCMatch = /\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|(\S+))/i.exec(tool.params.command);
      if (gitCMatch) {
        const targetDir = gitCMatch[1] || gitCMatch[2] || gitCMatch[3];
        const resolved = path.resolve(isolation.worktreeRoot, targetDir);
        if (!isInsideWorkspace(isolation.worktreeRoot, resolved)) {
          return {
            ok: false,
            reason: `Worktree isolation blocks 'git -C' outside '${isolation.worktreeRoot}'.`,
          };
        }
      }
    }
    return base;
  }

  /**
   * Creates an isolated PerKilo-owned Git worktree.
   * @param {{ projectRoot: string, taskId: string, name?: string }} params
   */
  createWorktree(params) {
    const inspection = inspectMainCheckoutDirty(params.projectRoot);
    if (!inspection.isGitRepo || !inspection.headCommit) {
      return {
        ok: false,
        error: inspection.warningMessage || 'Git repository with at least one commit is required for worktrees.',
      };
    }

    const name = sanitizeWorktreeName(params.name);
    const worktreesBase = path.join(inspection.repoRoot, '.perkilo', 'worktrees');
    fs.mkdirSync(worktreesBase, { recursive: true });
    const worktreePath = path.join(worktreesBase, name);
    if (fs.existsSync(worktreePath)) {
      return { ok: false, error: `Worktree path already exists: ${worktreePath}` };
    }

    const branchName = `perkilo/${name}`;
    const addRes = runGit(inspection.repoRoot, [
      'worktree',
      'add',
      '-b',
      branchName,
      worktreePath,
      inspection.headCommit,
    ]);
    if (addRes.status !== 0) {
      return {
        ok: false,
        error: addRes.stderr.trim() || 'git worktree add failed',
      };
    }

    const realWorktreePath = fs.realpathSync(worktreePath);
    /** @type {OwnedWorktreeHandle} */
    const handle = {
      worktreeId: name,
      name,
      taskId: params.taskId,
      worktreePath: realWorktreePath,
      mainRepoRoot: inspection.repoRoot,
      baseCommit: inspection.headCommit,
      branchName,
      owner: 'perkilo',
      createdAt: Date.now(),
    };

    fs.writeFileSync(
      path.join(realWorktreePath, OWNER_FILE),
      `${JSON.stringify(handle, null, 2)}\n`,
      'utf8'
    );
    this.handles.set(handle.worktreeId, handle);

    return {
      ok: true,
      handle,
      dirtyMainCheckout: inspection.dirty,
      dirtyMainFiles: inspection.dirtyFiles,
      warningMessage: inspection.warningMessage,
    };
  }

  /**
   * Lists worktrees created and owned by PerKilo (never touches foreign worktrees).
   * @param {string} projectRoot
   * @returns {OwnedWorktreeHandle[]}
   */
  listOwnedWorktrees(projectRoot) {
    const inspection = inspectMainCheckoutDirty(projectRoot);
    if (!inspection.isGitRepo) return [];
    const worktreesBase = path.join(inspection.repoRoot, '.perkilo', 'worktrees');
    if (!fs.existsSync(worktreesBase)) return [];

    /** @type {OwnedWorktreeHandle[]} */
    const out = [];
    for (const entry of fs.readdirSync(worktreesBase)) {
      const ownerPath = path.join(worktreesBase, entry, OWNER_FILE);
      if (!fs.existsSync(ownerPath)) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(ownerPath, 'utf8'));
        if (parsed && parsed.owner === 'perkilo' && typeof parsed.worktreeId === 'string') {
          this.handles.set(parsed.worktreeId, parsed);
          out.push(parsed);
        }
      } catch {
        // Ignore malformed owner file
      }
    }
    return out;
  }

  /**
   * Previews changed files, unified diff, main-tree conflicts, and DocumentService dirty conflicts.
   * @param {{
   *   worktreeId: string,
   *   documentService?: import('@perkilo/documents').DocumentService | null,
   * }} params
   */
  previewWorktreeResult(params) {
    const handle = this.handles.get(params.worktreeId);
    if (!handle || !fs.existsSync(handle.worktreePath)) {
      return { ok: false, error: `Owned worktree '${params.worktreeId}' not found` };
    }

    const statusRes = runGit(handle.worktreePath, ['status', '--porcelain']);
    const changedFiles = [];
    for (const rawLine of statusRes.stdout.split(/\r?\n/)) {
      if (!rawLine.trim()) continue;
      const code = rawLine.slice(0, 2);
      const rel = rawLine.slice(3).trim();
      if (!rel || rel === OWNER_FILE) continue;
      const kind = code.includes('D') ? 'deleted' : (code.includes('?') || code.includes('A') ? 'added' : 'modified');
      changedFiles.push({ relativePath: rel, status: kind });
    }

    const diffRes = runGit(handle.worktreePath, ['diff', '--', '.', `:(exclude)${OWNER_FILE}`]);

    const docSnap = params.documentService ? params.documentService.getStateSnapshot() : { activePath: null, tabs: [] };
    const dirtyTabs = new Set(docSnap.tabs.filter((t) => t.dirty).map((t) => t.relativePath));

    /** @type {string[]} */
    const dirtyConflicts = [];
    /** @type {string[]} */
    const mainTreeConflicts = [];

    for (const f of changedFiles) {
      if (dirtyTabs.has(f.relativePath)) {
        dirtyConflicts.push(f.relativePath);
      }
      // Check if file in mainRepoRoot changed since baseCommit
      const baseShow = runGit(handle.mainRepoRoot, ['show', `${handle.baseCommit}:${f.relativePath}`]);
      const mainAbs = path.join(handle.mainRepoRoot, f.relativePath);
      const mainExists = fs.existsSync(mainAbs);
      if (baseShow.status === 0) {
        const baseHash = computeContentHash(baseShow.stdout);
        const mainHash = mainExists ? computeContentHash(fs.readFileSync(mainAbs, 'utf8')) : null;
        if (mainHash !== baseHash) {
          mainTreeConflicts.push(f.relativePath);
        }
      } else if (mainExists && f.status === 'added') {
        mainTreeConflicts.push(f.relativePath);
      }
    }

    return {
      ok: true,
      worktreeId: handle.worktreeId,
      taskId: handle.taskId,
      worktreePath: handle.worktreePath,
      changedFiles,
      unifiedDiff: diffRes.stdout,
      dirtyConflicts,
      mainTreeConflicts,
      canApplyCleanly: dirtyConflicts.length === 0 && mainTreeConflicts.length === 0,
    };
  }

  /**
   * Applies worktree changes into mainRepoRoot via FileBroker without auto-commit or auto-push.
   * Refuses if dirty buffers or main-tree conflicts exist unless explicitly allowed.
   *
   * @param {{
   *   worktreeId: string,
   *   fileBroker: import('@perkilo/host-files').FileBroker,
   *   documentService?: import('@perkilo/documents').DocumentService | null,
   *   confirmed: boolean,
   *   allowOverwriteDirty?: boolean,
   *   allowOverwriteConflicts?: boolean,
   * }} params
   */
  async applyWorktree(params) {
    if (params.confirmed !== true) {
      return { ok: false, error: 'Explicit confirmation required to apply worktree changes' };
    }
    const handle = this.handles.get(params.worktreeId);
    if (!handle || !fs.existsSync(handle.worktreePath)) {
      return { ok: false, error: `Owned worktree '${params.worktreeId}' not found` };
    }

    const preview = this.previewWorktreeResult({
      worktreeId: params.worktreeId,
      documentService: params.documentService,
    });
    if (!preview.ok) return preview;

    if ((preview.dirtyConflicts?.length ?? 0) > 0 && !params.allowOverwriteDirty) {
      return {
        ok: false,
        code: 'DIRTY_CONFLICT',
        error: `Dirty editor buffers conflict with worktree apply: ${preview.dirtyConflicts?.join(', ')}`,
        dirtyConflicts: preview.dirtyConflicts,
      };
    }
    if ((preview.mainTreeConflicts?.length ?? 0) > 0 && !params.allowOverwriteConflicts) {
      return {
        ok: false,
        code: 'MAIN_TREE_CONFLICT',
        error: `Main working tree changed since worktree base commit: ${preview.mainTreeConflicts?.join(', ')}`,
        mainTreeConflicts: preview.mainTreeConflicts,
      };
    }

    /** @type {string[]} */
    const appliedFiles = [];
    /** @type {Array<{ relativePath: string, error: string }>} */
    const errors = [];

    for (const f of preview.changedFiles || []) {
      try {
        const wtAbs = path.join(handle.worktreePath, f.relativePath);
        if (f.status === 'deleted') {
          const mainAbs = path.join(handle.mainRepoRoot, f.relativePath);
          if (isInsideWorkspace(handle.mainRepoRoot, mainAbs) && fs.existsSync(mainAbs)) {
            fs.rmSync(mainAbs, { force: true });
          }
          if (params.documentService) {
            const snap = params.documentService.getStateSnapshot();
            if (snap.tabs.some((t) => t.relativePath === f.relativePath)) {
              params.documentService.closeDocument({ path: f.relativePath, force: true });
            }
          }
          appliedFiles.push(f.relativePath);
        } else {
          const content = fs.readFileSync(wtAbs, 'utf8');
          const editPreview = await params.fileBroker.previewEdit({
            operation: 'write_to_file',
            path: f.relativePath,
            content,
            allowUnsavedOverwrite: Boolean(params.allowOverwriteDirty),
          });
          await params.fileBroker.applyEdit({ previewId: editPreview.previewId });
          if (params.documentService) {
            const snap = params.documentService.getStateSnapshot();
            if (snap.tabs.some((t) => t.relativePath === f.relativePath)) {
              params.documentService.updateBuffer({ path: f.relativePath, content });
              await params.documentService.saveDocument({ path: f.relativePath });
            }
          }
          appliedFiles.push(f.relativePath);
        }
      } catch (err) {
        errors.push({
          relativePath: f.relativePath,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      ok: errors.length === 0,
      worktreeId: handle.worktreeId,
      appliedFiles,
      errors,
      autoCommitted: false,
      autoPushed: false,
    };
  }

  /**
   * Discards ONLY a PerKilo-owned worktree after explicit confirmation.
   * Never removes foreign worktrees.
   *
   * @param {{ worktreeId: string, projectRoot?: string, confirmed: boolean }} params
   */
  discardWorktree(params) {
    if (params.confirmed !== true) {
      return { ok: false, error: 'Explicit confirmation required to discard worktree' };
    }
    const handle = this.handles.get(params.worktreeId);
    if (!handle) {
      return { ok: false, error: `Refusing to discard unknown or non-PerKilo worktree '${params.worktreeId}'` };
    }
    const ownerFile = path.join(handle.worktreePath, OWNER_FILE);
    if (!fs.existsSync(ownerFile)) {
      return { ok: false, error: `Refusing to discard worktree without PerKilo ownership marker` };
    }

    const rmRes = runGit(handle.mainRepoRoot, ['worktree', 'remove', '--force', handle.worktreePath]);
    if (rmRes.status !== 0 && fs.existsSync(handle.worktreePath)) {
      return { ok: false, error: rmRes.stderr.trim() || 'git worktree remove failed' };
    }
    runGit(handle.mainRepoRoot, ['branch', '-D', handle.branchName]);
    this.handles.delete(params.worktreeId);

    return {
      ok: true,
      worktreeId: params.worktreeId,
      discarded: true,
    };
  }
}
