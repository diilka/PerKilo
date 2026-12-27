'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const EVENT_CHANNEL = 'perkilo:event';
const VALID_MODES = new Set(['code', 'architect', 'ask', 'debug', 'orchestrator', 'review']);
const VALID_PERMISSION_MODES = new Set(['default', 'acceptEdits', 'plan', 'bypassPermissions']);
const VALID_DECISIONS = new Set(['yes', 'no', 'message']);

/**
 * Checks that a value is a non-null plain object.
 * @param {unknown} value
 * @returns {value is Record<string, unknown>}
 */
function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

contextBridge.exposeInMainWorld(
  'perkilo',
  Object.freeze({
    getState() {
      return ipcRenderer.invoke('perkilo:get-state');
    },
    startRun(input) {
      if (!isPlainObject(input) || typeof input.prompt !== 'string') {
        return Promise.reject(new TypeError('startRun expects { prompt: string }'));
      }
      const mode = typeof input.mode === 'string' && VALID_MODES.has(input.mode) ? input.mode : 'code';
      const permissionMode = typeof input.permissionMode === 'string' && VALID_PERMISSION_MODES.has(input.permissionMode)
        ? input.permissionMode
        : 'default';
      return ipcRenderer.invoke('perkilo:run-start', {
        prompt: input.prompt,
        mode,
        permissionMode,
        fullAuto: Boolean(input.fullAuto),
        autoApprove: isPlainObject(input.autoApprove) ? input.autoApprove : undefined
      });
    },
    cancelRun(requestId, reason) {
      if (typeof requestId !== 'string' || requestId.length === 0) {
        return Promise.reject(new TypeError('cancelRun expects a non-empty requestId'));
      }
      return ipcRenderer.invoke('perkilo:run-cancel', {
        requestId,
        reason: typeof reason === 'string' ? reason : 'User cancelled'
      });
    },
    respondApproval(input) {
      if (!isPlainObject(input) || typeof input.approvalId !== 'string' || !VALID_DECISIONS.has(String(input.decision))) {
        return Promise.reject(new TypeError('respondApproval expects { approvalId, operation, argsHash, decision }'));
      }
      return ipcRenderer.invoke('perkilo:approval-respond', {
        approvalId: input.approvalId,
        sessionId: typeof input.sessionId === 'string' ? input.sessionId : undefined,
        canonicalProjectRoot: typeof input.canonicalProjectRoot === 'string' ? input.canonicalProjectRoot : undefined,
        operation: typeof input.operation === 'string' ? input.operation : '',
        argsHash: typeof input.argsHash === 'string' ? input.argsHash : '',
        decision: input.decision,
        message: typeof input.message === 'string' ? input.message : undefined
      });
    },
    switchProject(input) {
      if (!isPlainObject(input)) {
        return Promise.reject(new TypeError('switchProject expects a plain object'));
      }
      return ipcRenderer.invoke('perkilo:switch-project', {
        projectRoot: typeof input.projectRoot === 'string' ? input.projectRoot : undefined,
        pickDirectory: Boolean(input.pickDirectory)
      });
    },
    listSessions() {
      return ipcRenderer.invoke('perkilo:list-sessions');
    },
    loadSession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return Promise.reject(new TypeError('loadSession expects a non-empty sessionId'));
      }
      return ipcRenderer.invoke('perkilo:load-session', { sessionId });
    },
    clearHistory() {
      return ipcRenderer.invoke('perkilo:clear-history');
    },
    getSettings() {
      return ipcRenderer.invoke('perkilo:get-settings');
    },
    updateSettings(patch) {
      if (!isPlainObject(patch)) {
        return Promise.reject(new TypeError('updateSettings expects a plain object'));
      }
      return ipcRenderer.invoke('perkilo:update-settings', patch);
    },
    restartWorker() {
      return ipcRenderer.invoke('perkilo:restart-worker');
    },
    openExternal(url) {
      if (typeof url !== 'string' || url.length === 0) {
        return Promise.reject(new TypeError('openExternal expects a non-empty URL string'));
      }
      return ipcRenderer.invoke('perkilo:open-external', url);
    },
    getAccountsSnapshot() {
      return ipcRenderer.invoke('perkilo:accounts-get-snapshot');
    },
    addAccount(input) {
      if (!isPlainObject(input) || typeof input.method !== 'string') {
        return Promise.reject(new TypeError('addAccount expects { method, ... }'));
      }
      return ipcRenderer.invoke('perkilo:accounts-add', {
        method: input.method,
        alias: typeof input.alias === 'string' ? input.alias : undefined,
        color: typeof input.color === 'string' ? input.color : undefined,
        accountId: typeof input.accountId === 'string' ? input.accountId : undefined,
        credentials: isPlainObject(input.credentials)
          ? {
              sessionToken: typeof input.credentials.sessionToken === 'string' ? input.credentials.sessionToken : '',
              csrfToken: typeof input.credentials.csrfToken === 'string' ? input.credentials.csrfToken : undefined,
              fullCookies: typeof input.credentials.fullCookies === 'string' ? input.credentials.fullCookies : undefined
            }
          : undefined
      });
    },
    toggleAccount(id) {
      if (typeof id !== 'string' || id.length === 0) {
        return Promise.reject(new TypeError('toggleAccount expects a non-empty id'));
      }
      return ipcRenderer.invoke('perkilo:accounts-toggle', { id });
    },
    removeAccount(id, confirmed) {
      if (typeof id !== 'string' || id.length === 0) {
        return Promise.reject(new TypeError('removeAccount expects a non-empty id'));
      }
      return ipcRenderer.invoke('perkilo:accounts-remove', { id, confirmed: confirmed === true });
    },
    setPreferredAccount(id) {
      if (id !== null && typeof id !== 'string') {
        return Promise.reject(new TypeError('setPreferredAccount expects string | null'));
      }
      return ipcRenderer.invoke('perkilo:accounts-set-preferred', { id });
    },
    setRotation(input) {
      if (!isPlainObject(input)) {
        return Promise.reject(new TypeError('setRotation expects a plain object'));
      }
      return ipcRenderer.invoke('perkilo:accounts-set-rotation', {
        strategy: typeof input.strategy === 'string' ? input.strategy : undefined,
        maxRequestsPerMinute: typeof input.maxRequestsPerMinute === 'number' ? input.maxRequestsPerMinute : undefined
      });
    },
    previewLegacyImport(input) {
      if (!isPlainObject(input)) {
        return Promise.reject(new TypeError('previewLegacyImport expects a plain object'));
      }
      return ipcRenderer.invoke('perkilo:accounts-preview-import', {
        sourcePath: typeof input.sourcePath === 'string' ? input.sourcePath : undefined,
        pickFile: Boolean(input.pickFile)
      });
    },
    runLegacyImport(input) {
      if (!isPlainObject(input) || typeof input.sourcePath !== 'string') {
        return Promise.reject(new TypeError('runLegacyImport expects { sourcePath, confirmed, expectedSha256 }'));
      }
      return ipcRenderer.invoke('perkilo:accounts-run-import', {
        sourcePath: input.sourcePath,
        confirmed: input.confirmed === true,
        expectedSha256: typeof input.expectedSha256 === 'string' ? input.expectedSha256 : undefined
      });
    },
    getModelsState() {
      return ipcRenderer.invoke('perkilo:models-get-state');
    },
    refreshModelCatalog() {
      return ipcRenderer.invoke('perkilo:models-refresh-catalog');
    },
    updateModelSelection(patch) {
      if (!isPlainObject(patch)) {
        return Promise.reject(new TypeError('updateModelSelection expects a plain object'));
      }
      return ipcRenderer.invoke('perkilo:models-update-selection', {
        baseModelId: typeof patch.baseModelId === 'string' ? patch.baseModelId : undefined,
        thinking: typeof patch.thinking === 'boolean' ? patch.thinking : undefined,
        webSearch: patch.webSearch === null ? null : (typeof patch.webSearch === 'boolean' ? patch.webSearch : undefined),
        computeMode: patch.computeMode === null ? null : (typeof patch.computeMode === 'string' ? patch.computeMode : undefined)
      });
    },
    updateModelRouting(patch) {
      if (!isPlainObject(patch) || typeof patch.action !== 'string') {
        return Promise.reject(new TypeError('updateModelRouting expects { action, ... }'));
      }
      return ipcRenderer.invoke('perkilo:models-update-routing', {
        action: patch.action,
        enabled: typeof patch.enabled === 'boolean' ? patch.enabled : undefined,
        presetId: typeof patch.presetId === 'string' ? patch.presetId : undefined,
        role: typeof patch.role === 'string' ? patch.role : undefined,
        rule: patch.rule === null ? null : (typeof patch.rule === 'string' || isPlainObject(patch.rule) ? patch.rule : undefined)
      });
    },
    getDocumentsState() {
      return ipcRenderer.invoke('perkilo:documents-get-state');
    },
    listWorkspaceFiles(path) {
      return ipcRenderer.invoke('perkilo:documents-list-files', {
        path: typeof path === 'string' ? path : '.'
      });
    },
    openDocument(input) {
      if (!isPlainObject(input) || typeof input.path !== 'string') {
        return Promise.reject(new TypeError('openDocument expects { path: string }'));
      }
      return ipcRenderer.invoke('perkilo:documents-open', {
        path: input.path,
        line: typeof input.line === 'number' ? input.line : undefined,
        column: typeof input.column === 'number' ? input.column : undefined
      });
    },
    setActiveDocument(path) {
      if (typeof path !== 'string' || path.length === 0) {
        return Promise.reject(new TypeError('setActiveDocument expects a non-empty path'));
      }
      return ipcRenderer.invoke('perkilo:documents-set-active', { path });
    },
    updateDocumentBuffer(input) {
      if (!isPlainObject(input) || typeof input.path !== 'string' || typeof input.content !== 'string') {
        return Promise.reject(new TypeError('updateDocumentBuffer expects { path, content }'));
      }
      return ipcRenderer.invoke('perkilo:documents-update-buffer', {
        path: input.path,
        content: input.content,
        expectedVersion: typeof input.expectedVersion === 'number' ? input.expectedVersion : undefined,
        selection: isPlainObject(input.selection) ? input.selection : undefined
      });
    },
    updateDocumentSelection(input) {
      if (!isPlainObject(input) || typeof input.path !== 'string') {
        return Promise.reject(new TypeError('updateDocumentSelection expects { path, startOffset, endOffset }'));
      }
      return ipcRenderer.invoke('perkilo:documents-update-selection', {
        path: input.path,
        startOffset: Number(input.startOffset ?? 0),
        endOffset: Number(input.endOffset ?? 0)
      });
    },
    saveDocument(input) {
      if (!isPlainObject(input) || typeof input.path !== 'string') {
        return Promise.reject(new TypeError('saveDocument expects { path }'));
      }
      return ipcRenderer.invoke('perkilo:documents-save', {
        path: input.path,
        expectedVersion: typeof input.expectedVersion === 'number' ? input.expectedVersion : undefined
      });
    },
    closeDocument(input) {
      if (!isPlainObject(input) || typeof input.path !== 'string') {
        return Promise.reject(new TypeError('closeDocument expects { path }'));
      }
      return ipcRenderer.invoke('perkilo:documents-close', {
        path: input.path,
        force: Boolean(input.force)
      });
    },
    runEditorAction(input) {
      if (!isPlainObject(input) || typeof input.kind !== 'string') {
        return Promise.reject(new TypeError('runEditorAction expects { kind }'));
      }
      return ipcRenderer.invoke('perkilo:editor-action', {
        kind: input.kind,
        path: typeof input.path === 'string' ? input.path : undefined
      });
    },
    insertCode(input) {
      if (!isPlainObject(input) || typeof input.snippet !== 'string') {
        return Promise.reject(new TypeError('insertCode expects { snippet }'));
      }
      return ipcRenderer.invoke('perkilo:editor-insert-code', {
        snippet: input.snippet,
        path: typeof input.path === 'string' ? input.path : undefined
      });
    },
    startQuickEdit(input) {
      if (!isPlainObject(input) || typeof input.instruction !== 'string') {
        return Promise.reject(new TypeError('startQuickEdit expects { instruction }'));
      }
      return ipcRenderer.invoke('perkilo:editor-quick-edit-start', {
        instruction: input.instruction,
        path: typeof input.path === 'string' ? input.path : undefined,
        selectionStartOffset: typeof input.selectionStartOffset === 'number' ? input.selectionStartOffset : undefined,
        selectionEndOffset: typeof input.selectionEndOffset === 'number' ? input.selectionEndOffset : undefined
      });
    },
    acceptQuickEdit(id) {
      return ipcRenderer.invoke('perkilo:editor-quick-edit-accept', {
        id: typeof id === 'string' ? id : undefined
      });
    },
    cancelQuickEdit() {
      return ipcRenderer.invoke('perkilo:editor-quick-edit-cancel');
    },
    generateCommitMessage() {
      return ipcRenderer.invoke('perkilo:editor-generate-commit-msg');
    },
    runCompletionCommand(input) {
      if (!isPlainObject(input) || typeof input.command !== 'string') {
        return Promise.reject(new TypeError('runCompletionCommand expects { command }'));
      }
      return ipcRenderer.invoke('perkilo:terminal-run-command', {
        command: input.command,
        cwd: typeof input.cwd === 'string' ? input.cwd : undefined
      });
    },
    cancelTerminalCommand(runId) {
      return ipcRenderer.invoke('perkilo:terminal-cancel-command', {
        runId: typeof runId === 'string' ? runId : ''
      });
    },
    queryLsp(input) {
      if (!isPlainObject(input) || typeof input.operation !== 'string' || typeof input.path !== 'string') {
        return Promise.reject(new TypeError('queryLsp expects { operation, path }'));
      }
      return ipcRenderer.invoke('perkilo:lsp-query', {
        operation: input.operation,
        path: input.path,
        line: typeof input.line === 'number' ? input.line : undefined,
        column: typeof input.column === 'number' ? input.column : undefined
      });
    },
    getLspCapabilities() {
      return ipcRenderer.invoke('perkilo:lsp-get-capabilities');
    },
    setLspTrust(trusted) {
      return ipcRenderer.invoke('perkilo:lsp-set-trust', { trusted: Boolean(trusted) });
    },
    getLspProblems() {
      return ipcRenderer.invoke('perkilo:lsp-get-problems');
    },
    inspectContext(input) {
      return ipcRenderer.invoke('perkilo:context-inspect', isPlainObject(input) ? input : {});
    },
    setContextItemExcluded(itemId, excluded, taskId) {
      if (typeof itemId !== 'string' || itemId.length === 0) {
        return Promise.reject(new TypeError('setContextItemExcluded expects itemId'));
      }
      return ipcRenderer.invoke('perkilo:context-set-excluded', {
        itemId,
        excluded: Boolean(excluded),
        taskId: typeof taskId === 'string' ? taskId : undefined
      });
    },
    enhancePrompt(text, mode) {
      if (typeof text !== 'string') {
        return Promise.reject(new TypeError('enhancePrompt expects text'));
      }
      return ipcRenderer.invoke('perkilo:context-enhance-prompt', {
        text,
        mode: typeof mode === 'string' ? mode : undefined
      });
    },
    cancelEnhancePrompt() {
      return ipcRenderer.invoke('perkilo:context-enhance-cancel');
    },
    searchHistory(query) {
      return ipcRenderer.invoke('perkilo:history-search', { query: typeof query === 'string' ? query : '' });
    },
    deleteHistorySession(sessionId) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return Promise.reject(new TypeError('deleteHistorySession expects sessionId'));
      }
      return ipcRenderer.invoke('perkilo:history-delete-session', { sessionId });
    },
    exportTask(sessionId, format) {
      if (typeof sessionId !== 'string' || sessionId.length === 0) {
        return Promise.reject(new TypeError('exportTask expects sessionId'));
      }
      return ipcRenderer.invoke('perkilo:history-export-task', { sessionId, format });
    },
    copyDiagnostics() {
      return ipcRenderer.invoke('perkilo:diagnostics-copy-bundle');
    },
    listCheckpoints(sessionId) {
      return ipcRenderer.invoke('perkilo:checkpoints-list', { sessionId });
    },
    previewRewind(checkpointId, sessionId) {
      return ipcRenderer.invoke('perkilo:checkpoints-preview-rewind', { checkpointId, sessionId });
    },
    executeRewind(input) {
      return ipcRenderer.invoke('perkilo:checkpoints-execute-rewind', isPlainObject(input) ? input : {});
    },
    getOrchestrationState() {
      return ipcRenderer.invoke('perkilo:orchestration-get-state');
    },
    switchOrchestrationMode(toMode, approved) {
      return ipcRenderer.invoke('perkilo:orchestration-switch-mode', { toMode, approved });
    },
    updateTodos(todos, taskId) {
      return ipcRenderer.invoke('perkilo:orchestration-update-todos', { todos, taskId });
    },
    cancelTaskTree(taskId) {
      return ipcRenderer.invoke('perkilo:orchestration-cancel-tree', { taskId });
    },
    getHooksJournal() {
      return ipcRenderer.invoke('perkilo:hooks-get-journal');
    },
    listWorktrees() {
      return ipcRenderer.invoke('perkilo:worktrees-list');
    },
    createWorktree(input) {
      return ipcRenderer.invoke('perkilo:worktrees-create', isPlainObject(input) ? input : {});
    },
    previewWorktree(worktreeId) {
      return ipcRenderer.invoke('perkilo:worktrees-preview', { worktreeId });
    },
    applyWorktree(input) {
      return ipcRenderer.invoke('perkilo:worktrees-apply', isPlainObject(input) ? input : {});
    },
    discardWorktree(worktreeId, confirmed) {
      return ipcRenderer.invoke('perkilo:worktrees-discard', { worktreeId, confirmed: confirmed === true });
    },
    onEvent(listener) {
      if (typeof listener !== 'function') {
        throw new TypeError('onEvent expects a function listener');
      }
      const wrapped = (_event, payload) => {
        listener(payload);
      };
      ipcRenderer.on(EVENT_CHANNEL, wrapped);
      return () => {
        ipcRenderer.removeListener(EVENT_CHANNEL, wrapped);
      };
    }
  })
);
