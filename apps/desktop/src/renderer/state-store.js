const SECRET_FIELD_PATTERN = /(token|cookie|secret|password|apikey|api_key|authorization)/i;

/**
 * Strips any accidental secret-like keys from objects stored in renderer state.
 * @param {unknown} value
 * @returns {any}
 */
export function sanitizeForUi(value) {
  if (Array.isArray(value)) {
    return value.map(sanitizeForUi);
  }
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_FIELD_PATTERN.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeForUi(v);
      }
    }
    return out;
  }
  return value;
}

/**
 * Creates a pure UI state store for chat, streaming, approvals, history, and settings.
 */
export function createUiStore() {
  /** @type {{
   *   workerState: {
   *     status: string,
   *     sessionId: string,
   *     workerPid: number | null,
   *     canonicalProjectRoot: string,
   *     activeRequestId: string | null,
   *     lastError: string | null
   *   },
   *   activeTab: 'chat' | 'history' | 'settings',
   *   messages: Array<{
   *     id: string,
   *     requestId: string,
   *     role: 'user' | 'assistant' | 'reasoning' | 'system' | 'error',
   *     text: string,
   *     lastSeq?: number,
   *     retriable?: boolean
   *   }>,
   *   pendingApprovals: Array<Record<string, any>>,
   *   staleInvalidatedCount: number,
   *   lastPrompt: string | null,
   *   canManualRetry: boolean,
   *   sessions: Array<Record<string, any>>,
   *   selectedSession: { sessionId: string, snapshot: any, events: any[] } | null,
   *   settings: Record<string, any>,
   *   accountsSnapshot: Record<string, any> | null,
   *   loginMethods: Record<string, any> | null,
   *   modelsState: Record<string, any> | null
   * }} */
  const state = {
    workerState: {
      status: 'starting',
      sessionId: '',
      workerPid: null,
      canonicalProjectRoot: '—',
      activeRequestId: null,
      lastError: null
    },
    activeTab: 'chat',
    messages: [],
    pendingApprovals: [],
    staleInvalidatedCount: 0,
    lastPrompt: null,
    canManualRetry: false,
    sessions: [],
    selectedSession: null,
    settings: {
      mode: 'code',
      permissionMode: 'default',
      fullAuto: false,
      language: 'ru',
      maxReadLines: 200,
      commandTimeoutSec: 30,
      autoApprove: {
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
        web: false
      }
    },
    accountsSnapshot: /** @type {Record<string, any> | null} */ (null),
    loginMethods: /** @type {Record<string, any> | null} */ (null),
    modelsState: /** @type {Record<string, any> | null} */ (null)
  };

  /**
   * @param {string} reason
   */
  function invalidateApprovals(reason) {
    if (state.pendingApprovals.length === 0) return;
    state.staleInvalidatedCount += state.pendingApprovals.length;
    state.pendingApprovals = [];
    state.messages.push({
      id: `sys-inv-${Date.now()}-${state.messages.length}`,
      requestId: 'system',
      role: 'system',
      text: `Ожидающие подтверждения сброшены (${reason}). Повторное использование заблокировано.`
    });
  }

  return {
    getState() {
      return state;
    },

    /** @param {'chat' | 'history' | 'settings'} tab */
    setActiveTab(tab) {
      state.activeTab = tab;
    },

    /** @param {string} prompt @param {string} requestId */
    addUserRun(prompt, requestId) {
      state.lastPrompt = prompt;
      state.canManualRetry = false;
      state.messages.push({
        id: `user-${requestId}`,
        requestId,
        role: 'user',
        text: prompt
      });
    },

    /** @param {Record<string, any>} nextWorkerState */
    applyWorkerState(nextWorkerState) {
      if (!nextWorkerState) return;
      const prevRoot = state.workerState.canonicalProjectRoot;
      const prevSession = state.workerState.sessionId;
      const sanitized = sanitizeForUi(nextWorkerState);

      if (
        (prevRoot !== '—' && sanitized.canonicalProjectRoot && sanitized.canonicalProjectRoot !== prevRoot)
        || (prevSession && sanitized.sessionId && sanitized.sessionId !== prevSession)
      ) {
        invalidateApprovals('смена проекта или сессии');
      }

      if (sanitized.status === 'crashed') {
        invalidateApprovals('аварийное завершение worker');
      }

      state.workerState = {
        ...state.workerState,
        ...sanitized
      };
    },

    /** @param {Record<string, any>} event */
    handleDesktopEvent(event) {
      if (!event || typeof event !== 'object') return;
      if (event.kind === 'state') {
        this.applyWorkerState(event.state);
        return;
      }
      if (event.kind === 'accounts-changed') {
        state.accountsSnapshot = sanitizeForUi(event.snapshot ?? null);
        return;
      }
      if (event.kind === 'approvals-invalidated') {
        invalidateApprovals(event.info?.reason ?? 'invalidated');
        return;
      }
      if (event.kind === 'crash') {
        invalidateApprovals('worker crash');
        state.canManualRetry = Boolean(state.lastPrompt);
        state.messages.push({
          id: `err-crash-${Date.now()}`,
          requestId: event.info?.requestId ?? 'crash',
          role: 'error',
          text: 'Процесс worker завершился аварийно. Незавершённые команды не повторяются автоматически.',
          retriable: Boolean(state.lastPrompt)
        });
        return;
      }
      if (event.kind === 'error') {
        const err = sanitizeForUi(event.error ?? {});
        state.canManualRetry = Boolean(state.lastPrompt);
        state.messages.push({
          id: `err-${Date.now()}-${state.messages.length}`,
          requestId: String(err.requestId ?? 'error'),
          role: 'error',
          text: `${err.code ?? 'ERR'}: ${err.message ?? 'Неизвестная ошибка'}`,
          retriable: Boolean(err.retriable)
        });
        return;
      }
      if (event.kind === 'protocol' && event.envelope) {
        this.handleProtocolEnvelope(event.envelope);
      }
    },

    /** @param {Record<string, any>} rawEnvelope */
    handleProtocolEnvelope(rawEnvelope) {
      const env = sanitizeForUi(rawEnvelope);
      const reqId = String(env.requestId ?? 'unknown');

      if (env.type === 'stream.event') {
        const payload = env.payload ?? {};
        const seq = Number(payload.seq ?? 0);
        const kind = String(payload.kind ?? 'text');
        const msgId = `stream-${reqId}-${kind}`;
        const existing = state.messages.find((m) => m.id === msgId);

        // Enforce monotonic sequence ordering in UI
        if (existing && typeof existing.lastSeq === 'number' && seq <= existing.lastSeq) {
          return;
        }

        const chunkText = typeof payload.delta === 'string'
          ? payload.delta
          : (typeof payload.text === 'string'
            ? payload.text
            : (typeof payload.data?.text === 'string' ? payload.data.text : JSON.stringify(payload.data ?? '')));

        if (existing) {
          existing.text = payload.partial === false && typeof payload.text === 'string'
            ? payload.text
            : `${existing.text}${existing.text && !payload.delta ? '\n' : ''}${chunkText}`;
          existing.lastSeq = seq;
        } else {
          state.messages.push({
            id: msgId,
            requestId: reqId,
            role: kind === 'reasoning' ? 'reasoning' : 'assistant',
            text: chunkText,
            lastSeq: seq
          });
        }
        return;
      }

      if (env.type === 'approval.request') {
        const payload = env.payload ?? {};
        if (
          payload.sessionId !== state.workerState.sessionId
          || payload.canonicalProjectRoot !== state.workerState.canonicalProjectRoot
        ) {
          // Ignore stale approval request from mismatched project/session.
          return;
        }
        if (!state.pendingApprovals.some((a) => a.approvalId === payload.approvalId)) {
          state.pendingApprovals.push({ ...payload, requestId: reqId });
        }
        return;
      }

      if (env.type === 'run.terminal') {
        const payload = env.payload ?? {};
        state.pendingApprovals = state.pendingApprovals.filter((a) => a.requestId !== reqId);
        if (payload.outcome === 'failed') {
          state.canManualRetry = Boolean(state.lastPrompt);
          state.messages.push({
            id: `term-fail-${reqId}`,
            requestId: reqId,
            role: 'error',
            text: `${payload.error?.code ?? 'ERR_FAILED'}: ${payload.error?.message ?? 'Задача завершилась с ошибкой'}`,
            retriable: Boolean(payload.error?.retriable)
          });
        } else if (payload.outcome === 'cancelled') {
          state.canManualRetry = Boolean(state.lastPrompt);
          state.messages.push({
            id: `term-cancel-${reqId}`,
            requestId: reqId,
            role: 'system',
            text: 'Выполнение остановлено пользователем (run.cancel).'
          });
        } else if (payload.summary) {
          state.messages.push({
            id: `term-ok-${reqId}`,
            requestId: reqId,
            role: 'system',
            text: String(payload.summary)
          });
        }
      }
    },

    /** @param {string} approvalId */
    resolveApprovalLocally(approvalId) {
      state.pendingApprovals = state.pendingApprovals.filter((a) => a.approvalId !== approvalId);
    },

    /** @param {Array<Record<string, any>>} sessions */
    setSessions(sessions) {
      state.sessions = sanitizeForUi(sessions ?? []);
    },

    /** @param {{ sessionId: string, snapshot: any, events: any[] } | null} session */
    setSelectedSession(session) {
      state.selectedSession = session ? sanitizeForUi(session) : null;
    },

    /** @param {Record<string, any>} settings */
    setSettings(settings) {
      state.settings = sanitizeForUi(settings ?? state.settings);
    },

    /** @param {Record<string, any> | null} snapshot */
    setAccountsSnapshot(snapshot) {
      state.accountsSnapshot = snapshot ? sanitizeForUi(snapshot) : null;
    },

    /** @param {Record<string, any> | null} methods */
    setLoginMethods(methods) {
      state.loginMethods = methods ? sanitizeForUi(methods) : null;
    },

    /** @param {Record<string, any> | null} modelsState */
    setModelsState(modelsState) {
      state.modelsState = modelsState ? sanitizeForUi(modelsState) : null;
    }
  };
}
