import { DocumentService } from '@perkilo/documents';
import {
  QuickEditCoordinator,
  buildEditorActionPayload,
  generateCommitMessage,
  insertCodeIntoDocument,
} from '@perkilo/editor-actions';
import { DocumentStore, FileBroker } from '@perkilo/host-files';
import { ProcessBroker } from '@perkilo/host-processes';
import { LspManager, projectDefinesLspServers } from '@perkilo/language-services';
import { createSafeErrorPayload } from '@perkilo/protocol';
import { IPC_CHANNELS } from './constants.mjs';

/**
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isSafePlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Registers Wave 2 IPC handlers (Documents/CodeMirror, Editor Actions & Quick Edit,
 * Terminal runCompletionCommand, and LSP/Diagnostics) on top of FileBroker & ProcessBroker.
 *
 * @param {{
 *   ipcMain: Electron.IpcMain,
 *   workerManager: import('./worker-manager.mjs').WorkerManager,
 *   settingsStore: import('@perkilo/storage').SettingsStore,
 *   pushToRenderer: (channel: string, payload: unknown) => void,
 *   quickEditCompleteFn?: (req: any) => Promise<{ text: string }>,
 * }} deps
 */
export function registerWave2Bridge(deps) {
  const { ipcMain, workerManager, settingsStore, pushToRenderer } = deps;

  /** @type {FileBroker} */
  let fileBroker;
  /** @type {DocumentService} */
  let documentService;
  /** @type {ProcessBroker} */
  let processBroker;
  /** @type {LspManager} */
  let lspManager;
  /** @type {QuickEditCoordinator} */
  let quickEditCoordinator;
  /** @type {Map<string, AbortController>} */
  const activeTerminalRuns = new Map();

  const getInitialRoot = () => workerManager.canonicalProjectRoot || process.cwd();

  /** @returns {import('@perkilo/policy').BrokerPolicyContext} */
  const getEditorPolicyContext = () => {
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
  };

  /**
   * @param {string} root
   */
  const initForProject = (root) => {
    const documentStore = new DocumentStore();
    fileBroker = new FileBroker({
      sessionId: `editor-${Date.now()}`,
      projectRoot: root,
      policyContext: getEditorPolicyContext(),
      documentStore,
    });

    documentService = new DocumentService({
      fileBroker,
      onEvent: (ev) => {
        pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'document-event', event: ev });
      },
    });

    processBroker = new ProcessBroker({
      canonicalProjectRoot: root,
      getPolicyContext: () => ({
        mode: 'code',
        permissionMode: 'bypassPermissions',
        autoApprove: {
          enabled: true,
          read: true,
          readOutsideWorkspace: false,
          write: false,
          execute: true,
          modeSwitch: false,
          subtasks: false,
          todo: false,
          retry: false,
          mcp: false,
          web: false,
        },
        fullAuto: false,
      }),
    });

    const settings = settingsStore.load({ recoverToDefaults: true }).settings;
    lspManager = new LspManager({
      canonicalProjectRoot: root,
      documentService,
      trustProject: Boolean(settings.trustedLsp),
    });

    const completeStream =
      deps.quickEditCompleteFn ??
      (async (req) => {
        // Offline/local deterministic fallback when no live subscription transport is bound
        const selectedMatch = /<<<SELECTED_CODE\n([\s\S]*?)\nSELECTED_CODE>>>/.exec(req.fullPrompt);
        const selected = selectedMatch ? selectedMatch[1] : '';
        const text = `\`\`\`\n${selected}\n\`\`\``;
        req.onText?.(text);
        return { text };
      });

    quickEditCoordinator = new QuickEditCoordinator({
      documentService,
      completeStream,
      getModelContext: () => {
        const current = settingsStore.load({ recoverToDefaults: true }).settings;
        return {
          modelSelection: isSafePlainObject(current.modelSelection) ? current.modelSelection : { baseModelId: 'turbo' },
          modelRouting: isSafePlainObject(current.modelRouting) ? current.modelRouting : { enabled: false, roles: {} },
        };
      },
      onEvent: (ev) => {
        pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'quick-edit-event', event: ev });
      },
    });
  };

  initForProject(getInitialRoot());

  // ---------------------------------------------------------------------------
  // Documents & Editor Stage (STEP-016)
  // ---------------------------------------------------------------------------

  ipcMain.handle(IPC_CHANNELS.DOCUMENTS_GET_STATE, () => ({
    ok: true,
    state: documentService.getStateSnapshot(),
  }));

  ipcMain.handle(IPC_CHANNELS.DOCUMENTS_LIST_FILES, async (_event, rawInput) => {
    const dirPath = isSafePlainObject(rawInput) && typeof rawInput.path === 'string' ? rawInput.path : '.';
    try {
      const res = await documentService.listWorkspaceFiles({ path: dirPath, recursive: true });
      return { ok: true, files: res.entries ?? [] };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_PERMISSION_DENIED',
          message: err instanceof Error ? err.message : 'Failed to list workspace files',
          retriable: false,
          requestId: 'ipc-docs-list',
        }),
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.DOCUMENTS_OPEN, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.path !== 'string') {
      return { ok: false, error: { code: 'ERR_MALFORMED_MESSAGE', message: 'openDocument requires { path }' } };
    }
    const res = await documentService.openDocument({
      path: rawInput.path,
      line: typeof rawInput.line === 'number' ? rawInput.line : undefined,
      column: typeof rawInput.column === 'number' ? rawInput.column : undefined,
    });
    if (res.ok && res.tab) {
      void lspManager.query({ operation: 'diagnosticsPreview', path: res.tab.path }).then((diagRes) => {
        if (diagRes.ok) {
          pushToRenderer(IPC_CHANNELS.EVENT_PUSH, {
            kind: 'lsp-diagnostics',
            path: res.tab?.path,
            diagnostics: lspManager.getAllDiagnostics(),
          });
        }
      });
    }
    return { ...res, state: documentService.getStateSnapshot() };
  });

  ipcMain.handle(IPC_CHANNELS.DOCUMENTS_SET_ACTIVE, (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.path !== 'string') {
      return { ok: false, error: { code: 'ERR_MALFORMED_MESSAGE', message: 'setActiveDocument requires { path }' } };
    }
    const tab = documentService.setActiveDocument(rawInput.path);
    return { ok: Boolean(tab), tab, state: documentService.getStateSnapshot() };
  });

  ipcMain.handle(IPC_CHANNELS.DOCUMENTS_UPDATE_BUFFER, (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.path !== 'string' || typeof rawInput.content !== 'string') {
      return {
        ok: false,
        error: { code: 'ERR_MALFORMED_MESSAGE', message: 'updateDocumentBuffer requires { path, content }' },
      };
    }
    const res = documentService.updateBuffer({
      path: rawInput.path,
      content: rawInput.content,
      expectedVersion: typeof rawInput.expectedVersion === 'number' ? rawInput.expectedVersion : undefined,
      selection: isSafePlainObject(rawInput.selection) ? /** @type {any} */ (rawInput.selection) : undefined,
    });
    return { ...res, state: documentService.getStateSnapshot() };
  });

  ipcMain.handle(IPC_CHANNELS.DOCUMENTS_UPDATE_SELECTION, (_event, rawInput) => {
    if (
      !isSafePlainObject(rawInput) ||
      typeof rawInput.path !== 'string' ||
      typeof rawInput.startOffset !== 'number' ||
      typeof rawInput.endOffset !== 'number'
    ) {
      return {
        ok: false,
        error: {
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'updateDocumentSelection requires { path, startOffset, endOffset }',
        },
      };
    }
    const tab = documentService.updateSelection({
      path: rawInput.path,
      startOffset: rawInput.startOffset,
      endOffset: rawInput.endOffset,
    });
    return { ok: Boolean(tab), tab };
  });

  ipcMain.handle(IPC_CHANNELS.DOCUMENTS_SAVE, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.path !== 'string') {
      return { ok: false, error: { code: 'ERR_MALFORMED_MESSAGE', message: 'saveDocument requires { path }' } };
    }
    const res = await documentService.saveDocument({
      path: rawInput.path,
      expectedVersion: typeof rawInput.expectedVersion === 'number' ? rawInput.expectedVersion : undefined,
    });
    if (res.ok && res.tab) {
      void lspManager.query({ operation: 'diagnosticsPreview', path: res.tab.path }).then((diagRes) => {
        if (diagRes.ok) {
          pushToRenderer(IPC_CHANNELS.EVENT_PUSH, {
            kind: 'lsp-diagnostics',
            path: res.tab?.path,
            diagnostics: lspManager.getAllDiagnostics(),
          });
        }
      });
    }
    return { ...res, state: documentService.getStateSnapshot() };
  });

  ipcMain.handle(IPC_CHANNELS.DOCUMENTS_CLOSE, (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.path !== 'string') {
      return { ok: false, error: { code: 'ERR_MALFORMED_MESSAGE', message: 'closeDocument requires { path }' } };
    }
    const res = documentService.closeDocument({
      path: rawInput.path,
      force: Boolean(rawInput.force),
    });
    if (res.ok) {
      lspManager.closeDocument(rawInput.path);
    }
    return { ...res, state: documentService.getStateSnapshot() };
  });

  // ---------------------------------------------------------------------------
  // Editor Actions, insertCode, Quick Edit, Commit Message (STEP-017)
  // ---------------------------------------------------------------------------

  ipcMain.handle(IPC_CHANNELS.EDITOR_ACTION, (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.kind !== 'string') {
      return { ok: false, error: { code: 'ERR_MALFORMED_MESSAGE', message: 'editorAction requires { kind }' } };
    }
    const tab = typeof rawInput.path === 'string'
      ? documentService.getTab(rawInput.path)
      : documentService.getActiveTab();
    if (!tab) {
      return { ok: false, error: { code: 'ERR_NO_ACTIVE_DOCUMENT', message: 'Open a document first.' } };
    }
    const diags = lspManager
      .getAllDiagnostics()
      .filter((d) => d.path === tab.path);
    const payload = buildEditorActionPayload({
      kind: /** @type {any} */ (rawInput.kind),
      tab,
      diagnostics: diags,
    });
    return { ok: true, action: payload };
  });

  ipcMain.handle(IPC_CHANNELS.EDITOR_INSERT_CODE, (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.snippet !== 'string') {
      return { ok: false, error: { code: 'ERR_MALFORMED_MESSAGE', message: 'insertCode requires { snippet }' } };
    }
    const tab = typeof rawInput.path === 'string'
      ? documentService.getTab(rawInput.path)
      : documentService.getActiveTab();
    if (!tab) {
      return { ok: false, error: { code: 'ERR_NO_ACTIVE_DOCUMENT', message: 'Open a document before inserting code.' } };
    }
    const inserted = insertCodeIntoDocument({
      documentText: tab.content,
      selection: tab.selection,
      snippet: rawInput.snippet,
    });
    const updated = documentService.updateBuffer({
      path: tab.path,
      content: inserted.nextText,
      expectedVersion: tab.version,
    });
    return {
      ...updated,
      mode: inserted.mode,
      replaced: inserted.replaced,
      state: documentService.getStateSnapshot(),
    };
  });

  ipcMain.handle(IPC_CHANNELS.EDITOR_QUICK_EDIT_START, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.instruction !== 'string') {
      return { ok: false, error: { code: 'ERR_MALFORMED_MESSAGE', message: 'startQuickEdit requires { instruction }' } };
    }
    return quickEditCoordinator.start({
      path: typeof rawInput.path === 'string' ? rawInput.path : undefined,
      instruction: rawInput.instruction,
      selectionStartOffset: typeof rawInput.selectionStartOffset === 'number' ? rawInput.selectionStartOffset : undefined,
      selectionEndOffset: typeof rawInput.selectionEndOffset === 'number' ? rawInput.selectionEndOffset : undefined,
    });
  });

  ipcMain.handle(IPC_CHANNELS.EDITOR_QUICK_EDIT_ACCEPT, (_event, rawInput) => {
    const id = isSafePlainObject(rawInput) && typeof rawInput.id === 'string' ? rawInput.id : undefined;
    const res = quickEditCoordinator.accept(id);
    return { ...res, state: documentService.getStateSnapshot() };
  });

  ipcMain.handle(IPC_CHANNELS.EDITOR_QUICK_EDIT_CANCEL, () => quickEditCoordinator.cancel('user_cancelled'));

  ipcMain.handle(IPC_CHANNELS.EDITOR_GENERATE_COMMIT_MSG, async () => {
    const current = settingsStore.load({ recoverToDefaults: true }).settings;
    return generateCommitMessage({
      canonicalProjectRoot: getInitialRoot(),
      modelSelection: isSafePlainObject(current.modelSelection) ? current.modelSelection : undefined,
      modelRouting: isSafePlainObject(current.modelRouting) ? current.modelRouting : undefined,
    });
  });

  // ---------------------------------------------------------------------------
  // Terminal runCompletionCommand (P-009.3)
  // ---------------------------------------------------------------------------

  ipcMain.handle(IPC_CHANNELS.TERMINAL_RUN_COMMAND, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.command !== 'string' || !rawInput.command.trim()) {
      return { ok: false, error: { code: 'ERR_INVALID_COMMAND', message: 'Command must be non-empty.' } };
    }
    const runId = `term-${Date.now()}`;
    const controller = new AbortController();
    activeTerminalRuns.set(runId, controller);

    pushToRenderer(IPC_CHANNELS.EVENT_PUSH, {
      kind: 'terminal-event',
      event: { type: 'started', runId, command: rawInput.command.trim(), cwd: getInitialRoot() },
    });

    try {
      const result = await processBroker.executeCommand({
        runId,
        command: rawInput.command.trim(),
        cwd: typeof rawInput.cwd === 'string' ? rawInput.cwd : undefined,
        signal: controller.signal,
        onOutput: (chunk) => {
          pushToRenderer(IPC_CHANNELS.EVENT_PUSH, {
            kind: 'terminal-event',
            event: { type: 'output', runId, chunk },
          });
        },
      });
      pushToRenderer(IPC_CHANNELS.EVENT_PUSH, {
        kind: 'terminal-event',
        event: {
          type: 'exited',
          runId,
          exitCode: result.exitCode,
          aborted: result.aborted,
          timedOut: result.timedOut,
        },
      });
      return { ok: true, runId, exitCode: result.exitCode, output: result.output };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      pushToRenderer(IPC_CHANNELS.EVENT_PUSH, {
        kind: 'terminal-event',
        event: { type: 'error', runId, message },
      });
      return { ok: false, runId, error: { code: 'ERR_COMMAND_FAILED', message } };
    } finally {
      activeTerminalRuns.delete(runId);
    }
  });

  ipcMain.handle(IPC_CHANNELS.TERMINAL_CANCEL_COMMAND, (_event, rawInput) => {
    const runId = isSafePlainObject(rawInput) && typeof rawInput.runId === 'string' ? rawInput.runId : '';
    const controller = activeTerminalRuns.get(runId);
    if (controller) {
      controller.abort();
      return { ok: true, cancelled: true };
    }
    return { ok: true, cancelled: false };
  });

  // ---------------------------------------------------------------------------
  // LSP & Diagnostics (STEP-018)
  // ---------------------------------------------------------------------------

  ipcMain.handle(IPC_CHANNELS.LSP_GET_CAPABILITIES, () => ({
    ok: true,
    trusted: lspManager.trustProject,
    projectHasLspConfig: projectDefinesLspServers(getInitialRoot()),
    capabilities: lspManager.getCapabilities(),
  }));

  ipcMain.handle(IPC_CHANNELS.LSP_SET_TRUST, async (_event, rawInput) => {
    const trusted = Boolean(isSafePlainObject(rawInput) && rawInput.trusted);
    const current = settingsStore.load({ recoverToDefaults: true }).settings;
    settingsStore.save({ ...current, trustedLsp: trusted });
    await lspManager.setProjectTrusted(trusted);
    return {
      ok: true,
      trusted: lspManager.trustProject,
      capabilities: lspManager.getCapabilities(),
    };
  });

  ipcMain.handle(IPC_CHANNELS.LSP_QUERY, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.operation !== 'string' || typeof rawInput.path !== 'string') {
      return { ok: false, error: { code: 'ERR_MALFORMED_MESSAGE', message: 'lspQuery requires { operation, path }' } };
    }
    const res = await lspManager.query({
      operation: /** @type {any} */ (rawInput.operation),
      path: rawInput.path,
      line: typeof rawInput.line === 'number' ? rawInput.line : undefined,
      column: typeof rawInput.column === 'number' ? rawInput.column : undefined,
    });
    if (res.ok && rawInput.operation === 'diagnosticsPreview') {
      pushToRenderer(IPC_CHANNELS.EVENT_PUSH, {
        kind: 'lsp-diagnostics',
        path: rawInput.path,
        diagnostics: lspManager.getAllDiagnostics(),
      });
    }
    return res;
  });

  ipcMain.handle(IPC_CHANNELS.LSP_GET_PROBLEMS, () => ({
    ok: true,
    diagnostics: lspManager.getAllDiagnostics(),
  }));

  return {
    getDocumentService: () => documentService,
    getFileBroker: () => fileBroker,
    /** @param {string} newRoot */
    async onProjectSwitched(newRoot) {
      for (const ctrl of activeTerminalRuns.values()) {
        ctrl.abort();
      }
      activeTerminalRuns.clear();
      await Promise.allSettled([lspManager.dispose(), processBroker.dispose()]);
      initForProject(newRoot);
      pushToRenderer(IPC_CHANNELS.EVENT_PUSH, {
        kind: 'documents-state',
        state: documentService.getStateSnapshot(),
      });
    },
    async dispose() {
      for (const ctrl of activeTerminalRuns.values()) {
        ctrl.abort();
      }
      activeTerminalRuns.clear();
      await Promise.allSettled([lspManager.dispose(), processBroker.dispose()]);
    },
  };
}
