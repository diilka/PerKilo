/* global Event, HTMLInputElement, HTMLSelectElement, HTMLTextAreaElement */
import { formatUiNumber, getModeLabel, onLanguageChange, t } from './i18n.js';

/**
 * Wave 3 UI controller (STEP-019 Context Inspector & Enhance, STEP-020 History Search / Export /
 * Diagnostics / Checkpoints, STEP-023 Modes / Todo & Subtasks card, STEP-024 Worktrees & Hooks).
 *
 * Strictly uses safe DOM construction (createElement + textContent, no inline style attributes).
 *
 * @param {{ showToast: (msg: string) => void }} deps
 */
export function initWave3Ui({ showToast }) {
  const toggleContextBtn = document.getElementById('toggle-context-popover-btn');
  const closeContextBtn = document.getElementById('close-context-popover-btn');
  const refreshContextBtn = document.getElementById('refresh-context-btn');
  const contextPopover = document.getElementById('context-popover');
  const contextUsageBadge = document.getElementById('context-usage-badge');
  const contextItemsList = document.getElementById('context-items-list');
  const tokenCounterText = document.getElementById('token-counter-text');
  const tokenMeterFill = document.getElementById('token-meter-fill');

  const promptInput = document.getElementById('prompt-input');
  const enhanceBtn = document.getElementById('enhance-prompt-btn');
  const enhanceCancelBtn = document.getElementById('enhance-cancel-btn');
  const modeSelect = document.getElementById('mode-select');

  const todoCard = document.getElementById('todo-progress-card');
  const toggleTodoCardBtn = document.getElementById('toggle-todo-card-btn');
  const todoCardBody = document.getElementById('todo-card-body');
  const todoCardSummary = document.getElementById('todo-card-summary');
  const todoItemsList = document.getElementById('todo-items-list');
  const subtasksList = document.getElementById('subtasks-list');
  const cancelTaskTreeBtn = document.getElementById('cancel-task-tree-btn');

  const historySearchInput = document.getElementById('history-search-input');
  const exportTaskBtn = document.getElementById('export-task-btn');
  const copyDiagnosticsBtn = document.getElementById('copy-diagnostics-btn');
  const checkpointsList = document.getElementById('checkpoints-list');
  const refreshCheckpointsBtn = document.getElementById('refresh-checkpoints-btn');

  const railGitBtn = document.getElementById('rail-stage-git');
  const worktreesDrawer = document.getElementById('worktrees-drawer');
  const closeWorktreesBtn = document.getElementById('close-worktrees-drawer-btn');
  const createWorktreeBtn = document.getElementById('create-worktree-btn');
  const worktreesList = document.getElementById('worktrees-list');
  const hooksTrustBadge = document.getElementById('hooks-trust-badge');
  const hooksJournalList = document.getElementById('hooks-journal-list');

  let selectedSessionId = null;
  let lastTokenChars = 0;
  let lastMaxPromptChars = 512000;

  /**
   * @param {number} totalChars
   * @param {number} maxPromptChars
   */
  function updateTokenMeter(totalChars, maxPromptChars) {
    lastTokenChars = totalChars || 0;
    lastMaxPromptChars = maxPromptChars || 512000;
    const estTokens = Math.round(lastTokenChars / 4);
    const maxTokens = Math.max(1000, Math.round(lastMaxPromptChars / 4));
    const ratio = Math.min(1, Math.max(0, estTokens / maxTokens));
    if (tokenCounterText) {
      tokenCounterText.textContent = '';
      const strong = document.createElement('strong');
      strong.textContent = formatUiNumber(estTokens);
      tokenCounterText.append(strong, ` / ${formatUiNumber(maxTokens)} ${t('island.tokensUnit')}`);
    }
    if (tokenMeterFill) {
      tokenMeterFill.dataset.level = ratio >= 0.85 ? 'high' : ratio >= 0.6 ? 'mid' : 'low';
    }
    if (contextUsageBadge) {
      contextUsageBadge.textContent = `${Math.round(ratio * 100)}%`;
    }
  }

  async function refreshContextInspector() {
    if (!window.perkilo?.inspectContext) return;
    const userText = promptInput instanceof HTMLTextAreaElement ? promptInput.value : '';
    const res = await window.perkilo.inspectContext({ userText });
    if (!res?.ok || !res.report) return;

    const { report } = res;
    updateTokenMeter(report.totalChars, report.maxPromptChars);

    if (!contextItemsList) return;
    contextItemsList.textContent = '';
    for (const item of report.items || []) {
      const li = document.createElement('li');
      li.className = 'context-item-row';

      const meta = document.createElement('div');
      meta.className = 'context-item-meta';

      const title = document.createElement('span');
      title.className = 'context-item-label';
      title.textContent = `${item.label} (${formatUiNumber(item.chars)} ${t('context.charsUnit')})`;

      const sub = document.createElement('span');
      sub.className = 'context-item-reason';
      sub.textContent = `${item.status} · ${item.reason}`;

      meta.append(title, sub);
      li.append(meta);

      if (item.canExclude) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-glass btn-xs';
        btn.textContent = item.excluded ? t('context.include') : t('context.exclude');
        btn.addEventListener('click', async () => {
          await window.perkilo.setContextItemExcluded(item.id, !item.excluded, report.taskId);
          await refreshContextInspector();
        });
        li.append(btn);
      }

      contextItemsList.append(li);
    }
  }

  toggleContextBtn?.addEventListener('click', () => {
    if (!contextPopover) return;
    const willOpen = contextPopover.classList.contains('hidden');
    contextPopover.classList.toggle('hidden', !willOpen);
    toggleContextBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (willOpen) {
      void refreshContextInspector();
    }
  });

  closeContextBtn?.addEventListener('click', () => {
    contextPopover?.classList.add('hidden');
    toggleContextBtn?.setAttribute('aria-expanded', 'false');
  });

  refreshContextBtn?.addEventListener('click', () => {
    void refreshContextInspector();
  });

  // --- STEP-019: Enhance Prompt ---
  enhanceBtn?.addEventListener('click', async () => {
    if (!(promptInput instanceof HTMLTextAreaElement)) return;
    const original = promptInput.value;
    if (!original.trim()) {
      showToast(t('toast.enterPromptToEnhance'));
      promptInput.focus();
      return;
    }
    enhanceBtn.classList.add('hidden');
    enhanceCancelBtn?.classList.remove('hidden');

    const mode = modeSelect instanceof HTMLSelectElement ? modeSelect.value : 'code';
    const res = await window.perkilo.enhancePrompt(original, mode);

    enhanceCancelBtn?.classList.add('hidden');
    enhanceBtn.classList.remove('hidden');

    if (res?.ok && res.enhanced) {
      promptInput.value = res.text;
      promptInput.dispatchEvent(new Event('input'));
      showToast(t('toast.promptEnhanced'));
    } else {
      promptInput.value = res?.originalText ?? original;
      showToast(res?.cancelled ? t('toast.enhanceCancelled') : (res?.error || t('toast.enhanceFailed')));
    }
  });

  enhanceCancelBtn?.addEventListener('click', () => {
    void window.perkilo.cancelEnhancePrompt();
  });

  // --- STEP-020: History Search, Export, Diagnostics, Checkpoints ---
  historySearchInput?.addEventListener('input', async () => {
    if (!(historySearchInput instanceof HTMLInputElement)) return;
    const res = await window.perkilo.searchHistory(historySearchInput.value);
    if (!res?.ok) return;
    const listEl = document.getElementById('history-list');
    if (!listEl) return;
    listEl.textContent = '';
    for (const s of res.sessions || []) {
      const li = document.createElement('li');
      li.className = 'history-item';

      const selectBtn = document.createElement('button');
      selectBtn.type = 'button';
      selectBtn.className = 'history-item-btn';
      selectBtn.textContent = `${s.title || s.sessionId} (${getModeLabel(s.mode)})`;
      selectBtn.addEventListener('click', () => {
        selectedSessionId = s.sessionId;
        void refreshCheckpoints();
      });

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'btn-icon-xs';
      delBtn.title = t('history.deleteTitle');
      delBtn.textContent = '✕';
      delBtn.addEventListener('click', async () => {
        await window.perkilo.deleteHistorySession(s.sessionId);
        historySearchInput.dispatchEvent(new Event('input'));
        showToast(t('toast.historyDeleted'));
      });

      li.append(selectBtn, delBtn);
      listEl.append(li);
    }
  });

  exportTaskBtn?.addEventListener('click', async () => {
    const targetId = selectedSessionId || 'desktop-root';
    const res = await window.perkilo.exportTask(targetId, 'markdown');
    if (!res?.ok) {
      showToast(res?.error || t('toast.selectTaskToExport'));
      return;
    }
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(res.content);
    }
    showToast(t('toast.taskExported', { file: res.filename }));
  });

  copyDiagnosticsBtn?.addEventListener('click', async () => {
    const res = await window.perkilo.copyDiagnostics();
    if (res?.ok && res.serialized) {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(res.serialized);
      }
      showToast(t('toast.diagnosticsCopied'));
    }
  });

  async function refreshCheckpoints() {
    if (!checkpointsList || !window.perkilo?.listCheckpoints) return;
    const res = await window.perkilo.listCheckpoints(selectedSessionId || undefined);
    checkpointsList.textContent = '';
    const cps = res?.checkpoints || [];
    if (cps.length === 0) {
      const li = document.createElement('li');
      li.className = 'checkpoint-empty';
      li.textContent = t('checkpoints.empty');
      checkpointsList.append(li);
      return;
    }
    for (const cp of cps) {
      const li = document.createElement('li');
      li.className = 'checkpoint-row';
      const label = document.createElement('span');
      label.textContent = `${cp.label} (${cp.files?.length || 0} ${t('checkpoints.filesShort')})`;
      const rewindBtn = document.createElement('button');
      rewindBtn.type = 'button';
      rewindBtn.className = 'btn btn-glass btn-xs';
      rewindBtn.textContent = t('checkpoints.rewindBtn');
      rewindBtn.addEventListener('click', async () => {
        const preview = await window.perkilo.previewRewind(cp.checkpointId, cp.sessionId);
        if (!preview?.ok) {
          showToast(preview?.error || t('toast.rewindPreviewFailed'));
          return;
        }
        const exec = await window.perkilo.executeRewind({
          checkpointId: cp.checkpointId,
          sessionId: cp.sessionId,
          confirmed: true,
        });
        showToast(
          exec?.ok
            ? t('toast.rewindDone', { count: exec.restoredFiles?.length || 0 })
            : (exec?.error || t('toast.rewindConflict'))
        );
      });
      li.append(label, rewindBtn);
      checkpointsList.append(li);
    }
  }

  refreshCheckpointsBtn?.addEventListener('click', () => {
    void refreshCheckpoints();
  });

  // --- STEP-023: Mode switching & Todo/Subtasks card ---
  modeSelect?.addEventListener('change', async () => {
    if (!(modeSelect instanceof HTMLSelectElement)) return;
    await window.perkilo.switchOrchestrationMode(modeSelect.value, true);
  });

  toggleTodoCardBtn?.addEventListener('click', () => {
    if (!todoCardBody || !toggleTodoCardBtn) return;
    const collapsed = todoCardBody.classList.toggle('hidden');
    toggleTodoCardBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  });

  cancelTaskTreeBtn?.addEventListener('click', async () => {
    await window.perkilo.cancelTaskTree('desktop-root');
    showToast(t('toast.taskTreeCancelled'));
  });

  async function refreshOrchestration() {
    if (!window.perkilo?.getOrchestrationState) return;
    const state = await window.perkilo.getOrchestrationState();
    if (!state?.ok) return;

    const todos = state.todos || [];
    const subNodes = (state.nodes || []).filter((n) => n.parentTaskId !== null);
    const hasItems = todos.length > 0 || subNodes.length > 0;
    todoCard?.classList.toggle('hidden', !hasItems);
    if (!hasItems) return;

    const doneCount = todos.filter((item) => item.status === 'completed').length;
    if (todoCardSummary) {
      todoCardSummary.textContent = t('todo.summaryFormat', {
        done: doneCount,
        total: todos.length,
        sub: subNodes.length,
      });
    }
    const hasRunning = subNodes.some((n) => n.status === 'running');
    cancelTaskTreeBtn?.classList.toggle('hidden', !hasRunning);

    if (todoItemsList) {
      todoItemsList.textContent = '';
      for (const item of todos) {
        const li = document.createElement('li');
        li.className = 'todo-item-row';
        li.textContent = `[${item.status}] ${item.content}`;
        todoItemsList.append(li);
      }
    }
    if (subtasksList) {
      subtasksList.textContent = '';
      for (const n of subNodes) {
        const li = document.createElement('li');
        li.className = 'subtask-item-row';
        li.textContent = `${getModeLabel(n.mode)}: ${n.title} (${n.status})`;
        subtasksList.append(li);
      }
    }
  }

  // --- STEP-024: Worktrees & Hooks Drawer ---
  async function refreshWorktreesAndHooks() {
    const [wtRes, hkRes] = await Promise.all([
      window.perkilo.listWorktrees(),
      window.perkilo.getHooksJournal(),
    ]);

    if (hooksTrustBadge && hkRes?.ok) {
      hooksTrustBadge.textContent = hkRes.trusted ? t('worktrees.trusted') : t('worktrees.untrusted');
    }
    if (hooksJournalList && hkRes?.ok) {
      hooksJournalList.textContent = '';
      for (const ev of (hkRes.journal || []).slice(-20)) {
        const li = document.createElement('li');
        li.className = 'hook-journal-row';
        li.textContent = `${ev.event || 'hook'} · ${ev.status || `exit=${ev.exitCode}`} · ${ev.reason || ''}`;
        hooksJournalList.append(li);
      }
    }

    if (worktreesList && wtRes?.ok) {
      worktreesList.textContent = '';
      const wts = wtRes.worktrees || [];
      if (wts.length === 0) {
        const empty = document.createElement('p');
        empty.className = 'worktrees-empty';
        empty.textContent = t('worktrees.empty');
        worktreesList.append(empty);
        return;
      }
      for (const wt of wts) {
        const card = document.createElement('div');
        card.className = 'worktree-card matte-surface';

        const title = document.createElement('div');
        title.className = 'worktree-card-title';
        title.textContent = `${wt.name} (${wt.branchName})`;

        const actions = document.createElement('div');
        actions.className = 'worktree-card-actions';

        const applyBtn = document.createElement('button');
        applyBtn.type = 'button';
        applyBtn.className = 'btn btn-opal-subtle btn-xs';
        applyBtn.textContent = t('worktrees.applyBtn');
        applyBtn.addEventListener('click', async () => {
          const res = await window.perkilo.applyWorktree({ worktreeId: wt.worktreeId, confirmed: true });
          showToast(
            res?.ok
              ? t('toast.worktreeApplied', { name: wt.name })
              : (res?.error || t('toast.worktreeApplyConflict'))
          );
          await refreshWorktreesAndHooks();
        });

        const discardBtn = document.createElement('button');
        discardBtn.type = 'button';
        discardBtn.className = 'btn btn-danger btn-xs';
        discardBtn.textContent = t('worktrees.discardBtn');
        discardBtn.addEventListener('click', async () => {
          const res = await window.perkilo.discardWorktree(wt.worktreeId, true);
          showToast(
            res?.ok
              ? t('toast.worktreeDiscarded', { name: wt.name })
              : (res?.error || t('toast.worktreeDiscardFailed'))
          );
          await refreshWorktreesAndHooks();
        });

        actions.append(applyBtn, discardBtn);
        card.append(title, actions);
        worktreesList.append(card);
      }
    }
  }

  railGitBtn?.addEventListener('click', () => {
    if (!worktreesDrawer) return;
    const willOpen = worktreesDrawer.classList.contains('hidden');
    worktreesDrawer.classList.toggle('hidden', !willOpen);
    railGitBtn.classList.toggle('is-active', willOpen);
    railGitBtn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    if (willOpen) {
      void refreshWorktreesAndHooks();
    }
  });

  closeWorktreesBtn?.addEventListener('click', () => {
    worktreesDrawer?.classList.add('hidden');
    railGitBtn?.classList.remove('is-active');
    railGitBtn?.setAttribute('aria-expanded', 'false');
  });

  createWorktreeBtn?.addEventListener('click', async () => {
    const res = await window.perkilo.createWorktree({ taskId: 'desktop-root' });
    showToast(
      res?.ok
        ? t('toast.worktreeCreated', { name: res.handle?.name ?? '' })
        : (res?.error || t('toast.worktreeCreateFailed'))
    );
    await refreshWorktreesAndHooks();
  });

  onLanguageChange(() => {
    updateTokenMeter(lastTokenChars, lastMaxPromptChars);
    if (contextPopover && !contextPopover.classList.contains('hidden')) {
      void refreshContextInspector();
    }
    if (worktreesDrawer && !worktreesDrawer.classList.contains('hidden')) {
      void refreshWorktreesAndHooks();
    }
    void refreshOrchestration();
    void refreshCheckpoints();
  });

  // Subscribe to orchestration & hook push events
  window.perkilo?.onEvent?.((ev) => {
    if (ev?.kind === 'orchestration-event') {
      void refreshOrchestration();
    } else if (ev?.kind === 'hook-audit') {
      void refreshWorktreesAndHooks();
    }
  });

  void refreshContextInspector();
  void refreshOrchestration();
}
