import {
  ContextInspectorState,
  assembleContext,
  enhancePrompt,
} from '@perkilo/context';
import {
  HistoryManager,
  buildDiagnosticBundle,
  serializeDiagnosticBundle,
} from '@perkilo/history';
import { HookEngine } from '@perkilo/hooks';
import {
  MODES,
  TaskOrchestrator,
} from '@perkilo/orchestration';
import { createSafeErrorPayload } from '@perkilo/protocol';
import { CheckpointManager, RewindService } from '@perkilo/recovery';
import { WorktreeManager } from '@perkilo/worktrees';
import { IPC_CHANNELS } from './constants.mjs';

/**
 * Registers Wave 3 IPC handlers:
 * - STEP-019: Context inspection, exclusions, enhancePrompt
 * - STEP-020: History search/delete/export, minimized diagnostics bundle, checkpoints & rewind
 * - STEP-023: 6 modes, TaskOrchestrator, subtasks & todos
 * - STEP-024: HookEngine journal & Git Worktrees (Apply / Discard)
 *
 * @param {{
 *   ipcMain: Electron.IpcMain,
 *   workerManager: import('./worker-manager.mjs').WorkerManager,
 *   settingsStore: import('@perkilo/storage').SettingsStore,
 *   storageBaseDir: string,
 *   getDocumentService: () => import('@perkilo/documents').DocumentService,
 *   getFileBroker: () => import('@perkilo/host-files').FileBroker,
 *   pushToRenderer: (channel: string, payload: unknown) => void,
 *   enhanceCompleteFn?: (req: any) => Promise<{ text: string }>,
 * }} deps
 */
export function registerWave3Bridge(deps) {
  const {
    ipcMain,
    workerManager,
    settingsStore,
    storageBaseDir,
    getDocumentService,
    getFileBroker,
    pushToRenderer,
  } = deps;

  const inspectorState = new ContextInspectorState();
  const historyManager = new HistoryManager({ baseDir: storageBaseDir });
  const checkpointManager = new CheckpointManager({ baseDir: storageBaseDir });
  const rewindService = new RewindService({ checkpointManager });
  const worktreeManager = new WorktreeManager();
  const orchestrator = new TaskOrchestrator({
    onEvent: (ev) => {
      pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'orchestration-event', event: ev });
    },
  });
  orchestrator.startRootTask('desktop-root', 'code', 'PerKilo Desktop Session');

  let hookEngine = new HookEngine({
    projectRoot: workerManager.canonicalProjectRoot || process.cwd(),
    trusted: false,
    onAuditEvent: (ev) => {
      pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'hook-audit', event: ev });
    },
  });

  /** @type {AbortController | null} */
  let enhanceAbortController = null;

  // --- STEP-019: Context Inspector & Enhance Prompt ---
  ipcMain.handle(IPC_CHANNELS.CONTEXT_INSPECT, async (_ev, raw = {}) => {
    try {
      const taskId = typeof raw?.taskId === 'string' && raw.taskId ? raw.taskId : 'desktop-root';
      const userText = typeof raw?.userText === 'string' ? raw.userText : '';
      const projectRoot = workerManager.canonicalProjectRoot || process.cwd();
      const assembled = await assembleContext({
        taskId,
        projectRoot,
        userText,
        baseSystemPrompt: 'PerKilo Desktop Agent',
        documentService: getDocumentService(),
        fileBroker: getFileBroker(),
        inspectorState,
      });
      return { ok: true, report: assembled.report };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INTERNAL',
          message: err instanceof Error ? err.message : 'Context inspection failed',
          retriable: false,
          requestId: 'ipc-context-inspect',
        }),
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.CONTEXT_SET_EXCLUDED, (_ev, raw = {}) => {
    const taskId = typeof raw?.taskId === 'string' && raw.taskId ? raw.taskId : 'desktop-root';
    const itemId = typeof raw?.itemId === 'string' ? raw.itemId : '';
    const excluded = Boolean(raw?.excluded);
    if (!itemId) {
      return { ok: false, error: 'itemId is required' };
    }
    const res = inspectorState.setContextItemExcluded(taskId, itemId, excluded);
    return { ok: true, ...res };
  });

  ipcMain.handle(IPC_CHANNELS.CONTEXT_ENHANCE_PROMPT, async (_ev, raw = {}) => {
    const text = typeof raw?.text === 'string' ? raw.text : '';
    const mode = typeof raw?.mode === 'string' ? raw.mode : orchestrator.currentMode;
    if (enhanceAbortController) {
      enhanceAbortController.abort();
    }
    enhanceAbortController = new AbortController();
    const signal = enhanceAbortController.signal;

    const completeFn = deps.enhanceCompleteFn ?? (async ({ prompt }) => {
      // Deterministic local refinement fallback when no live provider is attached
      const cleaned = text.trim();
      if (!cleaned) return { text: '' };
      const hint = mode === 'review'
        ? 'Review uncommitted changes and report findings by severity with file paths and line numbers:'
        : mode === 'architect'
          ? 'Design a clear step-by-step architectural plan in Markdown for:'
          : 'Implement with tests and verify via lint/typecheck:';
      void prompt;
      return { text: `${hint}\n${cleaned}` };
    });

    const res = await enhancePrompt({
      text,
      mode,
      projectRoot: workerManager.canonicalProjectRoot || process.cwd(),
      completeFn,
      signal,
    });
    if (enhanceAbortController?.signal === signal) {
      enhanceAbortController = null;
    }
    return res;
  });

  ipcMain.handle(IPC_CHANNELS.CONTEXT_ENHANCE_CANCEL, () => {
    if (enhanceAbortController) {
      enhanceAbortController.abort();
      enhanceAbortController = null;
    }
    return { ok: true };
  });

  // --- STEP-020: History, Export, Diagnostics, Checkpoints & Rewind ---
  ipcMain.handle(IPC_CHANNELS.HISTORY_SEARCH, (_ev, raw = {}) => {
    const query = typeof raw?.query === 'string' ? raw.query : '';
    return { ok: true, ...historyManager.listSessions({ query }) };
  });

  ipcMain.handle(IPC_CHANNELS.HISTORY_DELETE_SESSION, async (_ev, raw = {}) => {
    const sessionId = typeof raw?.sessionId === 'string' ? raw.sessionId : '';
    if (!sessionId) return { ok: false, error: 'sessionId is required' };
    const state = workerManager.getState();
    const activeId = state.sessionId || null;
    return historyManager.deleteSession(sessionId, {
      activeSessionId: activeId,
      onAbortActive: async () => {
        if (state.status === 'running') {
          await workerManager.cancelRun('Deleted active session');
        }
      },
    });
  });

  ipcMain.handle(IPC_CHANNELS.HISTORY_EXPORT_TASK, (_ev, raw = {}) => {
    const sessionId = typeof raw?.sessionId === 'string' ? raw.sessionId : '';
    const format = raw?.format === 'json' ? 'json' : 'markdown';
    if (!sessionId) return { ok: false, error: 'sessionId is required' };
    return historyManager.exportTask(sessionId, { format });
  });

  ipcMain.handle(IPC_CHANNELS.DIAGNOSTICS_COPY_BUNDLE, () => {
    const settings = settingsStore.load({ recoverToDefaults: true }).settings;
    const state = workerManager.getState();
    const bundle = buildDiagnosticBundle({
      appVersion: '0.1.0',
      protocolVersion: String(state.protocolVersion || '1.0.0'),
      permissionMode: String(settings.permissionMode || 'default'),
      protectSecrets: true,
      stopOnFallback: Boolean(settings.stopOnFallback),
      computeMode: String(settings.computeMode || 'auto'),
      hookEventCount: hookEngine.journal.length,
      task: {
        id: state.sessionId || 'desktop-root',
        mode: orchestrator.currentMode,
        state: state.status || 'ready',
      },
    });
    return {
      ok: true,
      bundle,
      serialized: serializeDiagnosticBundle(bundle),
    };
  });

  ipcMain.handle(IPC_CHANNELS.CHECKPOINTS_LIST, (_ev, raw = {}) => {
    const sessionId = typeof raw?.sessionId === 'string' && raw.sessionId
      ? raw.sessionId
      : (workerManager.getState().sessionId || 'desktop-root');
    return { ok: true, checkpoints: checkpointManager.listCheckpoints(sessionId) };
  });

  ipcMain.handle(IPC_CHANNELS.CHECKPOINTS_PREVIEW_REWIND, (_ev, raw = {}) => {
    const sessionId = typeof raw?.sessionId === 'string' && raw.sessionId
      ? raw.sessionId
      : (workerManager.getState().sessionId || 'desktop-root');
    const checkpointId = typeof raw?.checkpointId === 'string' ? raw.checkpointId : '';
    return rewindService.previewRewind({
      sessionId,
      checkpointId,
      projectRoot: workerManager.canonicalProjectRoot || process.cwd(),
      documentService: getDocumentService(),
    });
  });

  ipcMain.handle(IPC_CHANNELS.CHECKPOINTS_EXECUTE_REWIND, async (_ev, raw = {}) => {
    const sessionId = typeof raw?.sessionId === 'string' && raw.sessionId
      ? raw.sessionId
      : (workerManager.getState().sessionId || 'desktop-root');
    const checkpointId = typeof raw?.checkpointId === 'string' ? raw.checkpointId : '';
    return rewindService.executeRewind({
      sessionId,
      checkpointId,
      projectRoot: workerManager.canonicalProjectRoot || process.cwd(),
      fileBroker: getFileBroker(),
      documentService: getDocumentService(),
      confirmed: raw?.confirmed === true,
      allowOverwriteDirty: Boolean(raw?.allowOverwriteDirty),
      allowOverwriteExternal: Boolean(raw?.allowOverwriteExternal),
      isTaskBusy: workerManager.getState().status === 'running',
    });
  });

  // --- STEP-023: Modes, Orchestration & Todos ---
  ipcMain.handle(IPC_CHANNELS.ORCHESTRATION_GET_STATE, () => ({
    ok: true,
    modes: MODES,
    ...orchestrator.getTreeSnapshot('desktop-root'),
  }));

  ipcMain.handle(IPC_CHANNELS.ORCHESTRATION_SWITCH_MODE, (_ev, raw = {}) => {
    const toMode = typeof raw?.toMode === 'string' ? raw.toMode : 'code';
    return orchestrator.switchMode({
      fromMode: orchestrator.currentMode,
      toMode,
      approved: raw?.approved !== false,
    });
  });

  ipcMain.handle(IPC_CHANNELS.ORCHESTRATION_UPDATE_TODOS, (_ev, raw = {}) => {
    const taskId = typeof raw?.taskId === 'string' && raw.taskId ? raw.taskId : 'desktop-root';
    const todos = orchestrator.updateTodoList(taskId, Array.isArray(raw?.todos) ? raw.todos : []);
    return { ok: true, todos };
  });

  ipcMain.handle(IPC_CHANNELS.ORCHESTRATION_CANCEL_TREE, (_ev, raw = {}) => {
    const taskId = typeof raw?.taskId === 'string' && raw.taskId ? raw.taskId : 'desktop-root';
    const cancelledIds = orchestrator.cancelTaskTree(taskId, 'Cancelled from UI');
    return { ok: true, cancelledIds };
  });

  // --- STEP-024: Hooks & Git Worktrees ---
  ipcMain.handle(IPC_CHANNELS.HOOKS_GET_JOURNAL, () => ({
    ok: true,
    trusted: hookEngine.trusted,
    journal: hookEngine.journal,
  }));

  ipcMain.handle(IPC_CHANNELS.WORKTREES_LIST, () => {
    const projectRoot = workerManager.canonicalProjectRoot || process.cwd();
    return { ok: true, worktrees: worktreeManager.listOwnedWorktrees(projectRoot) };
  });

  ipcMain.handle(IPC_CHANNELS.WORKTREES_CREATE, (_ev, raw = {}) => {
    const projectRoot = workerManager.canonicalProjectRoot || process.cwd();
    return worktreeManager.createWorktree({
      projectRoot,
      taskId: typeof raw?.taskId === 'string' && raw.taskId ? raw.taskId : 'desktop-root',
      name: typeof raw?.name === 'string' ? raw.name : undefined,
    });
  });

  ipcMain.handle(IPC_CHANNELS.WORKTREES_PREVIEW, (_ev, raw = {}) => {
    const worktreeId = typeof raw?.worktreeId === 'string' ? raw.worktreeId : '';
    return worktreeManager.previewWorktreeResult({
      worktreeId,
      documentService: getDocumentService(),
    });
  });

  ipcMain.handle(IPC_CHANNELS.WORKTREES_APPLY, async (_ev, raw = {}) => {
    const worktreeId = typeof raw?.worktreeId === 'string' ? raw.worktreeId : '';
    return worktreeManager.applyWorktree({
      worktreeId,
      fileBroker: getFileBroker(),
      documentService: getDocumentService(),
      confirmed: raw?.confirmed === true,
      allowOverwriteDirty: Boolean(raw?.allowOverwriteDirty),
      allowOverwriteConflicts: Boolean(raw?.allowOverwriteConflicts),
    });
  });

  ipcMain.handle(IPC_CHANNELS.WORKTREES_DISCARD, (_ev, raw = {}) => {
    const worktreeId = typeof raw?.worktreeId === 'string' ? raw.worktreeId : '';
    return worktreeManager.discardWorktree({
      worktreeId,
      confirmed: raw?.confirmed === true,
    });
  });

  return {
    /** @param {string} newRoot */
    onProjectSwitched(newRoot) {
      hookEngine = new HookEngine({
        projectRoot: newRoot,
        trusted: false,
        onAuditEvent: (ev) => {
          pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'hook-audit', event: ev });
        },
      });
    },
  };
}
