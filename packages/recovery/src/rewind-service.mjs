import * as fs from 'node:fs';
import { computeContentHash } from '@perkilo/host-files';
import { isInsideWorkspace, resolveWorkspacePath } from '@perkilo/policy';

/**
 * Preview & execution of checkpoint rewind with:
 * - Dirty buffer detection via DocumentService
 * - External disk modification detection
 * - Unknown command state warning (never auto-replays interrupted commands)
 * - Policy-enforced file writes via FileBroker
 * - Open buffer synchronization in DocumentService
 */
export class RewindService {
  /**
   * @param {{ checkpointManager: import('./checkpoint-manager.mjs').CheckpointManager }} deps
   */
  constructor(deps) {
    this.checkpointManager = deps.checkpointManager;
  }

  /**
   * Inspects conflicts before executing a rewind.
   * @param {{
   *   sessionId: string,
   *   checkpointId: string,
   *   projectRoot: string,
   *   documentService?: import('@perkilo/documents').DocumentService | null,
   * }} params
   */
  previewRewind(params) {
    const cp = this.checkpointManager.getCheckpoint(params.sessionId, params.checkpointId);
    if (!cp) {
      return { ok: false, error: 'Checkpoint not found' };
    }

    const docSnap = params.documentService ? params.documentService.getStateSnapshot() : { activePath: null, tabs: [] };
    /** @type {Map<string, any>} */
    const tabsByRel = new Map();
    for (const tab of docSnap.tabs) {
      tabsByRel.set(tab.relativePath, tab);
    }

    /** @type {string[]} */
    const dirtyConflicts = [];
    /** @type {string[]} */
    const externalConflicts = [];

    for (const file of cp.files) {
      const tab = tabsByRel.get(file.relativePath);
      if (tab && tab.dirty) {
        dirtyConflicts.push(file.relativePath);
      }

      const abs = resolveWorkspacePath(params.projectRoot, file.relativePath);
      if (isInsideWorkspace(params.projectRoot, abs) && file.postWriteHash) {
        if (fs.existsSync(abs)) {
          const currentHash = computeContentHash(fs.readFileSync(abs, 'utf8'));
          if (currentHash !== file.postWriteHash) {
            externalConflicts.push(file.relativePath);
          }
        } else {
          externalConflicts.push(file.relativePath);
        }
      }
    }

    const warnings = [];
    if (cp.unknownCommandState.hasUnconfirmed) {
      warnings.push(
        `Unconfirmed interrupted commands detected (${cp.unknownCommandState.commands.join(', ')}). Rewind will NOT replay them automatically.`
      );
    }
    if (cp.conversationBoundary.compacted) {
      warnings.push('Conversation was compacted prior to this checkpoint; rewind restores to the recorded summary boundary.');
    }

    return {
      ok: true,
      checkpointId: cp.checkpointId,
      turnIndex: cp.turnIndex,
      fileCount: cp.files.length,
      files: cp.files.map((f) => ({
        relativePath: f.relativePath,
        action: f.existedBefore ? 'restore' : 'remove',
      })),
      dirtyConflicts,
      externalConflicts,
      unknownCommandState: cp.unknownCommandState,
      conversationBoundary: cp.conversationBoundary,
      warnings,
      canProceedWithoutForce: dirtyConflicts.length === 0 && externalConflicts.length === 0,
    };
  }

  /**
   * Executes a confirmed rewind via FileBroker and synchronizes DocumentService buffers.
   *
   * @param {{
   *   sessionId: string,
   *   checkpointId: string,
   *   projectRoot: string,
   *   fileBroker: import('@perkilo/host-files').FileBroker,
   *   documentService?: import('@perkilo/documents').DocumentService | null,
   *   confirmed: boolean,
   *   allowOverwriteDirty?: boolean,
   *   allowOverwriteExternal?: boolean,
   *   isTaskBusy?: boolean,
   * }} params
   */
  async executeRewind(params) {
    if (params.isTaskBusy) {
      return { ok: false, error: 'Cannot rewind while task is actively running' };
    }
    if (params.confirmed !== true) {
      return { ok: false, error: 'Explicit user confirmation is required for rewind' };
    }

    const preview = this.previewRewind(params);
    if (!preview.ok) {
      return preview;
    }

    if ((preview.dirtyConflicts?.length ?? 0) > 0 && !params.allowOverwriteDirty) {
      return {
        ok: false,
        code: 'DIRTY_CONFLICT',
        error: `Refusing to overwrite dirty editor buffers: ${preview.dirtyConflicts?.join(', ')}`,
        dirtyConflicts: preview.dirtyConflicts,
      };
    }
    if ((preview.externalConflicts?.length ?? 0) > 0 && !params.allowOverwriteExternal) {
      return {
        ok: false,
        code: 'EXTERNAL_CONFLICT',
        error: `Refusing to overwrite externally modified files: ${preview.externalConflicts?.join(', ')}`,
        externalConflicts: preview.externalConflicts,
      };
    }

    const cp = this.checkpointManager.getCheckpoint(params.sessionId, params.checkpointId);
    if (!cp) {
      return { ok: false, error: 'Checkpoint not found' };
    }

    /** @type {string[]} */
    const restoredFiles = [];
    /** @type {string[]} */
    const removedFiles = [];
    /** @type {Array<{ relativePath: string, error: string }>} */
    const errors = [];

    for (const file of cp.files) {
      try {
        if (file.existedBefore) {
          const restoredText = file.previousContentBase64
            ? Buffer.from(file.previousContentBase64, 'base64').toString('utf8')
            : '';
          const editPreview = await params.fileBroker.previewEdit({
            operation: 'write_to_file',
            path: file.relativePath,
            content: restoredText,
            allowUnsavedOverwrite: Boolean(params.allowOverwriteDirty),
          });
          await params.fileBroker.applyEdit({ previewId: editPreview.previewId });
          restoredFiles.push(file.relativePath);

          if (params.documentService) {
            const snap = params.documentService.getStateSnapshot();
            const openTab = snap.tabs.find((t) => t.relativePath === file.relativePath);
            if (openTab) {
              params.documentService.updateBuffer({
                path: file.relativePath,
                content: restoredText,
              });
              await params.documentService.saveDocument({ path: file.relativePath });
            }
          }
        } else {
          // File was created after checkpoint -> remove it safely within workspace
          const abs = resolveWorkspacePath(params.projectRoot, file.relativePath);
          if (!isInsideWorkspace(params.projectRoot, abs)) {
            throw new Error(`Path outside workspace: ${file.relativePath}`);
          }
          if (fs.existsSync(abs)) {
            fs.rmSync(abs, { force: true });
          }
          removedFiles.push(file.relativePath);
          if (params.documentService) {
            const snap = params.documentService.getStateSnapshot();
            const openTab = snap.tabs.find((t) => t.relativePath === file.relativePath);
            if (openTab) {
              params.documentService.closeDocument({ path: file.relativePath, force: true });
            }
          }
        }
      } catch (err) {
        errors.push({
          relativePath: file.relativePath,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    return {
      ok: errors.length === 0,
      checkpointId: cp.checkpointId,
      restoredFiles,
      removedFiles,
      errors,
      conversationBoundary: cp.conversationBoundary,
      noReplaySideEffects: true,
    };
  }
}
