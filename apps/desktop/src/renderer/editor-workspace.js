import { CodeMirrorStage } from './editor/cm-stage.js';
import { onLanguageChange, t } from './i18n.js';

/**
 * Initializes Wave 2 UI subsystems:
 * - Right Split Editor Stage (`</>`) powered by CodeMirror 6 in ShadowRoot
 * - Editor actions (`explainCode`, `fixCode`, `improveCode`, `addToContext`, `generateCommitMessage`)
 * - Streaming Inline Quick Edit (`Cmd+I`)
 * - Bottom Drawer (`>_` / `Cmd+J`) for LSP Problems & Terminal `runCompletionCommand`
 *
 * @param {{
 *   api: typeof window.perkilo,
 *   showToast: (msg: string) => void,
 *   promptInput: HTMLTextAreaElement | null,
 *   modeSelect: HTMLSelectElement | null,
 *   onSelectMode?: (mode: string) => Promise<void> | void,
 *   startPromptRun: (prompt: string) => Promise<void>,
 * }} ctx
 */
export function initEditorWorkspace(ctx) {
  const { api, showToast, promptInput, modeSelect, onSelectMode, startPromptRun } = ctx;

  const railEditorBtn = document.getElementById('rail-stage-editor');
  const railTerminalBtn = document.getElementById('rail-stage-terminal');
  const splitEditorStage = document.getElementById('split-editor-stage');
  const closeEditorStageBtn = document.getElementById('close-editor-stage-btn');
  const editorTabsList = document.getElementById('editor-tabs-list');
  const editorFileSelect = document.getElementById('editor-file-select');
  const editorEmptyState = document.getElementById('editor-empty-state');
  const cmEditorMount = document.getElementById('cm-editor-mount');
  const editorStatusCursor = document.getElementById('editor-status-cursor');
  const editorStatusMeta = document.getElementById('editor-status-meta');

  const editorSaveBtn = document.getElementById('editor-save-btn');
  const editorUndoBtn = document.getElementById('editor-undo-btn');
  const editorRedoBtn = document.getElementById('editor-redo-btn');
  const editorQuickEditBtn = document.getElementById('editor-quick-edit-btn');
  const editorCommitMsgBtn = document.getElementById('editor-commit-msg-btn');

  const quickEditOverlay = document.getElementById('quick-edit-overlay');
  const quickEditCloseBtn = document.getElementById('quick-edit-close-btn');
  const quickEditForm = document.getElementById('quick-edit-form');
  const quickEditInput = document.getElementById('quick-edit-input');
  const quickEditDiffBox = document.getElementById('quick-edit-diff-box');
  const quickEditDiffPre = document.getElementById('quick-edit-diff-pre');
  const quickEditMeta = document.getElementById('quick-edit-meta');
  const quickEditAcceptBtn = document.getElementById('quick-edit-accept-btn');
  const quickEditCancelBtn = document.getElementById('quick-edit-cancel-btn');

  const bottomDrawer = document.getElementById('bottom-drawer');
  const closeBottomDrawerBtn = document.getElementById('close-bottom-drawer-btn');
  const drawerTabProblems = document.getElementById('drawer-tab-problems');
  const drawerTabTerminal = document.getElementById('drawer-tab-terminal');
  const drawerPaneProblems = document.getElementById('drawer-pane-problems');
  const drawerPaneTerminal = document.getElementById('drawer-pane-terminal');
  const lspTrustToggle = document.getElementById('lsp-trust-toggle');
  const lspCapabilitiesBar = document.getElementById('lsp-capabilities-bar');
  const lspProblemsList = document.getElementById('lsp-problems-list');
  const problemsCountBadge = document.getElementById('problems-count-badge');

  const terminalCmdInput = document.getElementById('terminal-cmd-input');
  const terminalRunBtn = document.getElementById('terminal-run-btn');
  const terminalStopBtn = document.getElementById('terminal-stop-btn');
  const terminalOutputPre = document.getElementById('terminal-output-pre');

  /** @type {{ activePath: string | null, tabs: any[] }} */
  let docsState = { activePath: null, tabs: [] };
  /** @type {any[]} */
  let lspDiagnostics = [];
  /** @type {string | null} */
  let activeQuickEditId = null;
  /** @type {string | null} */
  let activeTerminalRunId = null;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let bufferSyncTimer = null;

  /** @type {CodeMirrorStage | null} */
  const cmStage = cmEditorMount
    ? new CodeMirrorStage({
        mountEl: cmEditorMount,
        onChange: (docText, sel) => {
          const active = getActiveTab();
          if (!active) return;
          active.content = docText;
          active.dirty = true;
          active.selection = { ...active.selection, ...sel };
          renderTabs();
          if (bufferSyncTimer) clearTimeout(bufferSyncTimer);
          bufferSyncTimer = setTimeout(() => {
            void syncBufferToMain(active.path, docText, active.version, sel);
          }, 120);
        },
        onSelectionChange: (sel) => {
          const active = getActiveTab();
          if (!active) return;
          void api.updateDocumentSelection({
            path: active.path,
            startOffset: sel.startOffset,
            endOffset: sel.endOffset,
          }).then((res) => {
            if (res?.ok && res.tab && editorStatusCursor) {
              editorStatusCursor.textContent = t('editor.cursorFormat', {
                line: res.tab.selection.startLine,
                col: res.tab.selection.startColumn,
              });
            }
          });
        },
        onSaveRequested: () => void saveActiveDocument(),
        onQuickEditRequested: () => openQuickEditOverlay(),
      })
    : null;

  function getActiveTab() {
    if (!docsState.activePath) return null;
    return docsState.tabs.find((tab) => tab.path === docsState.activePath) || null;
  }

  /**
   * @param {string} path
   * @param {string} content
   * @param {number} expectedVersion
   * @param {{ startOffset: number, endOffset: number }} sel
   */
  async function syncBufferToMain(path, content, expectedVersion, sel) {
    const res = await api.updateDocumentBuffer({
      path,
      content,
      expectedVersion,
      selection: sel,
    });
    if (res?.state) {
      docsState = res.state;
      renderEditorState({ skipCmReset: true });
    }
  }

  /**
   * @param {boolean} [forceOpen]
   */
  async function toggleEditorStage(forceOpen) {
    if (!splitEditorStage) return;
    const isHidden = splitEditorStage.classList.contains('hidden');
    const shouldOpen = forceOpen !== undefined ? forceOpen : isHidden;
    splitEditorStage.classList.toggle('hidden', !shouldOpen);
    railEditorBtn?.classList.toggle('is-active', shouldOpen);
    railEditorBtn?.setAttribute('aria-expanded', String(shouldOpen));
    if (shouldOpen) {
      await refreshWorkspaceFiles();
      const res = await api.getDocumentsState();
      if (res?.ok) {
        docsState = res.state;
        renderEditorState();
      }
      cmStage?.focus();
    }
  }

  /**
   * @param {boolean} [forceOpen]
   * @param {'problems' | 'terminal'} [tab]
   */
  async function toggleBottomDrawer(forceOpen, tab) {
    if (!bottomDrawer) return;
    const isHidden = bottomDrawer.classList.contains('hidden');
    const shouldOpen = forceOpen !== undefined ? forceOpen : isHidden;
    bottomDrawer.classList.toggle('hidden', !shouldOpen);
    railTerminalBtn?.classList.toggle('is-active', shouldOpen);
    railTerminalBtn?.setAttribute('aria-expanded', String(shouldOpen));
    if (tab) {
      switchDrawerTab(tab);
    }
    if (shouldOpen) {
      await refreshLspCapabilities();
      await refreshLspProblems();
    }
  }

  /**
   * @param {'problems' | 'terminal'} tab
   */
  function switchDrawerTab(tab) {
    const isProblems = tab === 'problems';
    drawerTabProblems?.classList.toggle('is-active', isProblems);
    drawerTabTerminal?.classList.toggle('is-active', !isProblems);
    drawerTabProblems?.setAttribute('aria-selected', String(isProblems));
    drawerTabTerminal?.setAttribute('aria-selected', String(!isProblems));
    drawerPaneProblems?.classList.toggle('hidden', !isProblems);
    drawerPaneTerminal?.classList.toggle('hidden', isProblems);
  }

  async function refreshWorkspaceFiles() {
    if (!(editorFileSelect instanceof HTMLSelectElement)) return;
    const res = await api.listWorkspaceFiles('.');
    if (!res?.ok || !Array.isArray(res.files)) return;
    const currentVal = editorFileSelect.value;
    editorFileSelect.textContent = '';
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = t('editor.openFilePlaceholder');
    editorFileSelect.appendChild(placeholder);
    for (const file of res.files.slice(0, 120)) {
      const opt = document.createElement('option');
      const rel = typeof file === 'string' ? file : (file.relativePath || file.path || file.name);
      if (!rel) continue;
      opt.value = rel;
      opt.textContent = rel;
      editorFileSelect.appendChild(opt);
    }
    if (currentVal) editorFileSelect.value = currentVal;
  }

  function renderTabs() {
    if (!editorTabsList) return;
    editorTabsList.textContent = '';
    for (const tab of docsState.tabs) {
      const pill = document.createElement('div');
      pill.className = `editor-tab-pill${tab.path === docsState.activePath ? ' is-active' : ''}`;
      pill.setAttribute('role', 'tab');
      pill.setAttribute('aria-selected', String(tab.path === docsState.activePath));

      const label = document.createElement('span');
      label.textContent = tab.name;
      label.addEventListener('click', () => {
        void api.setActiveDocument(tab.path).then((res) => {
          if (res?.state) {
            docsState = res.state;
            renderEditorState();
          }
        });
      });
      pill.appendChild(label);

      if (tab.dirty) {
        const dot = document.createElement('span');
        dot.className = 'editor-tab-dirty';
        dot.textContent = '●';
        dot.title = t('editor.unsavedDotTitle');
        pill.appendChild(dot);
      }

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'editor-tab-close';
      closeBtn.textContent = '✕';
      closeBtn.title = t('editor.closeTabTitle');
      closeBtn.addEventListener('click', async (e) => {
        e.stopPropagation();
        let res = await api.closeDocument({ path: tab.path, force: false });
        if (!res?.ok && res?.reason === 'dirty_confirm_required') {
          const confirmed = window.confirm(t('editor.confirmCloseDirty', { name: tab.name }));
          if (!confirmed) return;
          res = await api.closeDocument({ path: tab.path, force: true });
        }
        if (res?.state) {
          docsState = res.state;
          renderEditorState();
        }
      });
      pill.appendChild(closeBtn);
      editorTabsList.appendChild(pill);
    }
  }

  /**
   * @param {{ skipCmReset?: boolean }} [opts]
   */
  function renderEditorState(opts = {}) {
    renderTabs();
    const active = getActiveTab();
    if (!active) {
      editorEmptyState?.classList.remove('hidden');
      cmEditorMount?.classList.add('hidden');
      cmStage?.clear();
      if (editorStatusCursor) editorStatusCursor.textContent = t('editor.cursorFormat', { line: 1, col: 1 });
      if (editorStatusMeta) editorStatusMeta.textContent = 'plaintext · v0';
      return;
    }

    editorEmptyState?.classList.add('hidden');
    cmEditorMount?.classList.remove('hidden');
    if (!opts.skipCmReset) {
      cmStage?.setDocument(active);
    }
    if (editorStatusCursor) {
      editorStatusCursor.textContent = t('editor.cursorFormat', {
        line: active.selection?.startLine ?? 1,
        col: active.selection?.startColumn ?? 1,
      });
    }
    if (editorStatusMeta) {
      editorStatusMeta.textContent = `${active.languageId} · v${active.version}${active.dirty ? ` · ${t('editor.dirtyTag')}` : ''}`;
    }
  }

  /**
   * @param {string} path
   * @param {number} [line]
   * @param {number} [column]
   */
  async function openFileInEditor(path, line, column) {
    await toggleEditorStage(true);
    const res = await api.openDocument({ path, line, column });
    if (res?.ok && res.state) {
      docsState = res.state;
      renderEditorState();
      cmStage?.focus();
    } else {
      showToast(res?.error?.message ?? t('toast.openFileFailed', { path }));
    }
  }

  async function saveActiveDocument() {
    const active = getActiveTab();
    if (!active) return;
    if (bufferSyncTimer) {
      clearTimeout(bufferSyncTimer);
      bufferSyncTimer = null;
      await syncBufferToMain(active.path, active.content, active.version, active.selection);
    }
    const fresh = getActiveTab();
    const res = await api.saveDocument({
      path: active.path,
      expectedVersion: fresh?.version ?? active.version,
    });
    if (res?.ok && res.state) {
      docsState = res.state;
      renderEditorState({ skipCmReset: true });
      showToast(t('toast.fileSaved', { name: active.name }));
    } else {
      showToast(res?.error?.message ?? t('toast.fileSaveFailed'));
    }
  }

  function openQuickEditOverlay() {
    const active = getActiveTab();
    if (!active) {
      showToast(t('toast.openFileFirst'));
      return;
    }
    quickEditOverlay?.classList.remove('hidden');
    quickEditDiffBox?.classList.add('hidden');
    if (quickEditInput instanceof HTMLInputElement) {
      quickEditInput.value = '';
      quickEditInput.focus();
    }
  }

  function closeQuickEditOverlay() {
    quickEditOverlay?.classList.add('hidden');
    quickEditDiffBox?.classList.add('hidden');
    activeQuickEditId = null;
  }

  async function refreshLspCapabilities() {
    const res = await api.getLspCapabilities();
    if (!res?.ok) return;
    if (lspTrustToggle instanceof HTMLInputElement) {
      lspTrustToggle.checked = Boolean(res.trusted);
    }
    if (lspCapabilitiesBar) {
      lspCapabilitiesBar.textContent = '';
      for (const cap of res.capabilities ?? []) {
        const pill = document.createElement('span');
        pill.className = `lsp-cap-pill${cap.available ? ' is-available' : ''}`;
        pill.textContent = `${cap.id}: ${cap.available ? cap.name : t('drawer.lspNotInstalled')}`;
        lspCapabilitiesBar.appendChild(pill);
      }
    }
  }

  async function refreshLspProblems() {
    const res = await api.getLspProblems();
    if (res?.ok && Array.isArray(res.diagnostics)) {
      lspDiagnostics = res.diagnostics;
      renderProblems();
    }
  }

  function renderProblems() {
    if (problemsCountBadge) {
      problemsCountBadge.textContent = String(lspDiagnostics.length);
    }
    if (!lspProblemsList) return;
    lspProblemsList.textContent = '';
    if (lspDiagnostics.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'lsp-problem-item';
      empty.textContent = t('drawer.noProblems');
      lspProblemsList.appendChild(empty);
      return;
    }
    for (const d of lspDiagnostics) {
      const li = document.createElement('li');
      li.className = 'lsp-problem-item';

      const sev = document.createElement('span');
      sev.className = d.severityCode === 1 ? 'lsp-severity-error' : 'lsp-severity-warning';
      sev.textContent = d.severity || 'Error';

      const loc = document.createElement('code');
      loc.textContent = `${d.relativePath || d.path}:${d.line}:${d.column}`;

      const msg = document.createElement('span');
      msg.textContent = d.message;

      li.append(sev, loc, msg);
      li.addEventListener('click', () => {
        void openFileInEditor(d.path, d.line, d.column);
      });
      lspProblemsList.appendChild(li);
    }
  }

  // Wire UI Events
  railEditorBtn?.addEventListener('click', () => void toggleEditorStage());
  closeEditorStageBtn?.addEventListener('click', () => void toggleEditorStage(false));
  railTerminalBtn?.addEventListener('click', () => void toggleBottomDrawer());
  closeBottomDrawerBtn?.addEventListener('click', () => void toggleBottomDrawer(false));

  drawerTabProblems?.addEventListener('click', () => switchDrawerTab('problems'));
  drawerTabTerminal?.addEventListener('click', () => switchDrawerTab('terminal'));

  lspTrustToggle?.addEventListener('change', async () => {
    if (!(lspTrustToggle instanceof HTMLInputElement)) return;
    const res = await api.setLspTrust(lspTrustToggle.checked);
    if (res?.ok) {
      await refreshLspCapabilities();
      showToast(res.trusted ? t('toast.lspTrustOn') : t('toast.lspTrustOff'));
    }
  });

  editorFileSelect?.addEventListener('change', () => {
    if (editorFileSelect instanceof HTMLSelectElement && editorFileSelect.value) {
      void openFileInEditor(editorFileSelect.value);
    }
  });

  editorSaveBtn?.addEventListener('click', () => void saveActiveDocument());
  editorUndoBtn?.addEventListener('click', () => cmStage?.undo());
  editorRedoBtn?.addEventListener('click', () => cmStage?.redo());
  editorQuickEditBtn?.addEventListener('click', () => openQuickEditOverlay());
  quickEditCloseBtn?.addEventListener('click', () => {
    void api.cancelQuickEdit();
    closeQuickEditOverlay();
  });

  quickEditForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!(quickEditInput instanceof HTMLInputElement)) return;
    const instruction = quickEditInput.value.trim();
    if (!instruction) return;
    const active = getActiveTab();
    if (!active) return;
    if (quickEditDiffPre) quickEditDiffPre.textContent = t('editor.qeGenerating');
    quickEditDiffBox?.classList.remove('hidden');
    const res = await api.startQuickEdit({
      path: active.path,
      instruction,
    });
    if (res?.ok && res.snapshot) {
      activeQuickEditId = res.id;
      if (quickEditDiffPre) {
        quickEditDiffPre.textContent = res.snapshot.unifiedPreviewLines.join('\n') || res.snapshot.replacementCode;
      }
      if (quickEditMeta) {
        quickEditMeta.textContent = `${res.modelUsed ?? ''} · +${res.snapshot.added} -${res.snapshot.removed}`;
      }
    } else if (!res?.cancelled) {
      showToast(res?.error?.message ?? t('toast.quickEditFailed'));
    }
  });

  quickEditAcceptBtn?.addEventListener('click', async () => {
    const res = await api.acceptQuickEdit(activeQuickEditId ?? undefined);
    if (res?.ok && res.state) {
      docsState = res.state;
      renderEditorState();
      closeQuickEditOverlay();
      showToast(t('toast.quickEditApplied'));
    } else {
      showToast(res?.error?.message ?? t('toast.quickEditApplyFailed'));
    }
  });

  quickEditCancelBtn?.addEventListener('click', async () => {
    await api.cancelQuickEdit();
    closeQuickEditOverlay();
  });

  for (const btn of document.querySelectorAll('[data-editor-action]')) {
    btn.addEventListener('click', async () => {
      if (!(btn instanceof HTMLElement)) return;
      const kind = btn.dataset.editorAction;
      if (!kind) return;
      const res = await api.runEditorAction({ kind });
      if (!res?.ok || !res.action) {
        showToast(res?.error?.message ?? t('toast.openFileFirst'));
        return;
      }
      if (res.action.target === 'composer' && promptInput) {
        promptInput.value = promptInput.value ? `${promptInput.value}\n\n${res.action.text}` : res.action.text;
        promptInput.focus();
        showToast(t('toast.addedToContext'));
      } else if (res.action.target === 'task') {
        if (res.action.mode) {
          if (onSelectMode) {
            await onSelectMode(res.action.mode);
          } else if (modeSelect) {
            modeSelect.value = res.action.mode;
          }
        }
        await startPromptRun(res.action.text);
      }
    });
  }

  editorCommitMsgBtn?.addEventListener('click', async () => {
    const res = await api.generateCommitMessage();
    if (res?.ok && res.message) {
      if (promptInput) {
        promptInput.value = res.message;
      }
      showToast(t('toast.commitMsgGenerated', { scope: res.scope }));
    } else {
      showToast(res?.error ?? t('toast.commitMsgFailed'));
    }
  });

  terminalRunBtn?.addEventListener('click', async () => {
    if (!(terminalCmdInput instanceof HTMLInputElement)) return;
    const cmd = terminalCmdInput.value.trim();
    if (!cmd) return;
    if (terminalOutputPre) terminalOutputPre.textContent = `$ ${cmd}\n`;
    terminalStopBtn?.classList.remove('hidden');
    const res = await api.runCompletionCommand({ command: cmd });
    terminalStopBtn?.classList.add('hidden');
    activeTerminalRunId = null;
    if (!res?.ok && res?.error?.message) {
      showToast(res.error.message);
    }
  });

  terminalStopBtn?.addEventListener('click', async () => {
    if (activeTerminalRunId) {
      await api.cancelTerminalCommand(activeTerminalRunId);
    }
  });

  window.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') {
      e.preventDefault();
      void toggleBottomDrawer();
    } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i') {
      if (splitEditorStage && !splitEditorStage.classList.contains('hidden')) {
        e.preventDefault();
        openQuickEditOverlay();
      }
    }
  });

  onLanguageChange(() => {
    renderEditorState({ skipCmReset: true });
    renderProblems();
    if (splitEditorStage && !splitEditorStage.classList.contains('hidden')) {
      void refreshWorkspaceFiles();
    }
    if (bottomDrawer && !bottomDrawer.classList.contains('hidden')) {
      void refreshLspCapabilities();
    }
  });

  return {
    openFileInEditor,
    openQuickEditOverlay,
    toggleEditorStage,
    toggleBottomDrawer,
    handleEvent(event) {
      if (!event) return;
      if (event.kind === 'documents-state' && event.state) {
        docsState = event.state;
        renderEditorState();
      } else if (event.kind === 'lsp-diagnostics' && Array.isArray(event.diagnostics)) {
        lspDiagnostics = event.diagnostics;
        renderProblems();
      } else if (event.kind === 'quick-edit-event' && event.event) {
        const qe = event.event;
        if (qe.type === 'quickEdit.preview' || qe.type === 'quickEdit.ready') {
          if (quickEditDiffPre) {
            quickEditDiffPre.textContent = (qe.unifiedPreviewLines || []).join('\n') || qe.replacementCode || '';
          }
          if (quickEditMeta) {
            quickEditMeta.textContent = `+${qe.added ?? 0} -${qe.removed ?? 0}`;
          }
        }
      } else if (event.kind === 'terminal-event' && event.event) {
        const te = event.event;
        if (te.type === 'started') {
          activeTerminalRunId = te.runId;
          terminalStopBtn?.classList.remove('hidden');
        } else if (te.type === 'output' && terminalOutputPre) {
          terminalOutputPre.textContent += te.chunk || '';
          terminalOutputPre.scrollTop = terminalOutputPre.scrollHeight;
        } else if (te.type === 'exited' || te.type === 'error') {
          activeTerminalRunId = null;
          terminalStopBtn?.classList.add('hidden');
          if (terminalOutputPre) {
            terminalOutputPre.textContent += `\n[${t('drawer.exitCode')}: ${te.exitCode ?? 'error'}]`;
          }
        }
      }
    },
  };
}
