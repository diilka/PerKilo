import fs from 'node:fs';
import path from 'node:path';
import {
  MAX_PROMPT_CHARS,
  ProtocolValidationError,
  createSafeErrorPayload
} from '@perkilo/protocol';

const VALID_AGENT_MODES = ['code', 'architect', 'ask', 'debug', 'orchestrator', 'review'];
const VALID_PERMISSION_MODES = ['default', 'acceptEdits', 'plan', 'bypassPermissions'];
import {
  AccountMetaStore,
  SessionJournal,
  SettingsStore,
  getDefaultBaseDir,
  safeFileId,
  scrubDeep,
  sessionsDir
} from '@perkilo/storage';
import { KeychainSecretStore } from '@perkilo/secrets';
import {
  AccountManager,
  LoginCoordinator,
  previewLegacyImport,
  runLegacyImport,
  toSafeAccountError
} from '@perkilo/accounts';
import {
  CatalogManager,
  listModelsWithAvailability
} from '@perkilo/models-catalog';
import {
  COMPUTE_MODES,
  normalizeModelSelection,
  resolveSelectionForRequest,
  setComputeModeSelection,
  setSelectedModel,
  setThinkingEnabled,
  setWebSearchMode
} from '@perkilo/models-selection';
import {
  MODEL_ACTION_ROLES,
  MODEL_ROUTING_PRESETS,
  applyModelRoutingPreset,
  defaultModelRouting,
  isRuleEmpty,
  normalizeModelRouteRule,
  normalizeModelRouting,
  normalizeRoleKey,
  resetModelRoutingRoles,
  resolveActionModelSelection
} from '@perkilo/models-routing';
import { IPC_CHANNELS } from './constants.mjs';
import { registerWave2Bridge } from './wave2-bridge.mjs';
import { registerWave3Bridge } from './wave3-bridge.mjs';
import { isAllowedExternalUrl } from './window-policy.mjs';

export const DEFAULT_UI_SETTINGS = Object.freeze({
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
  },
  modelSelection: {
    baseModelId: 'turbo',
    thinking: false,
    webSearch: null
  },
  modelRouting: {
    enabled: false,
    roles: {}
  },
  accountPreferences: {}
});

/**
 * Checks that a value is a non-null plain object without prototype pollution keys.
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
 * Sanitizes settings patch before saving to SettingsStore (never persists secrets).
 * @param {Record<string, unknown>} rawPatch
 * @param {Record<string, unknown>} current
 * @returns {Record<string, unknown>}
 */
function sanitizeSettingsPatch(rawPatch, current) {
  const scrubbed = scrubDeep(rawPatch);
  const next = { ...current };

  if (typeof scrubbed.mode === 'string' && VALID_AGENT_MODES.includes(scrubbed.mode)) {
    next.mode = scrubbed.mode;
  }
  if (typeof scrubbed.permissionMode === 'string' && VALID_PERMISSION_MODES.includes(scrubbed.permissionMode)) {
    next.permissionMode = scrubbed.permissionMode;
  }
  if (typeof scrubbed.fullAuto === 'boolean') {
    next.fullAuto = scrubbed.fullAuto;
  }
  if (typeof scrubbed.language === 'string' && (scrubbed.language === 'ru' || scrubbed.language === 'en')) {
    next.language = scrubbed.language;
  }
  if (typeof scrubbed.maxReadLines === 'number' && Number.isFinite(scrubbed.maxReadLines)) {
    next.maxReadLines = Math.max(50, Math.min(2000, Math.trunc(scrubbed.maxReadLines)));
  }
  if (typeof scrubbed.commandTimeoutSec === 'number' && Number.isFinite(scrubbed.commandTimeoutSec)) {
    next.commandTimeoutSec = Math.max(5, Math.min(600, Math.trunc(scrubbed.commandTimeoutSec)));
  }
  if (isSafePlainObject(scrubbed.autoApprove)) {
    const prevAa = isSafePlainObject(current.autoApprove) ? current.autoApprove : DEFAULT_UI_SETTINGS.autoApprove;
    /** @type {Record<string, boolean>} */
    const nextAa = {};
    for (const key of Object.keys(DEFAULT_UI_SETTINGS.autoApprove)) {
      nextAa[key] = typeof scrubbed.autoApprove[key] === 'boolean'
        ? scrubbed.autoApprove[key]
        : Boolean(/** @type {Record<string, unknown>} */ (prevAa)[key]);
    }
    next.autoApprove = nextAa;
  }
  if (isSafePlainObject(scrubbed.modelSelection)) {
    next.modelSelection = normalizeModelSelection(scrubbed.modelSelection);
  }
  if (isSafePlainObject(scrubbed.modelRouting)) {
    next.modelRouting = normalizeModelRouting(scrubbed.modelRouting);
  }
  return next;
}

/**
 * Registers strict named IPC handlers between preload/renderer and main.
 * @param {{
 *   ipcMain: Electron.IpcMain,
 *   shell: Electron.Shell,
 *   dialog?: Electron.Dialog,
 *   workerManager: import('./worker-manager.mjs').WorkerManager,
 *   getWindow: () => Electron.BrowserWindow | null,
 *   storageBaseDir?: string,
 *   secretBackend?: any,
 *   isolatedLoginPort?: import('@perkilo/accounts').LoginCoordinator['isolatedLoginPort'],
 *   catalogUrl?: string,
 *   fetchCatalogBytesFn?: (url: string, options: { timeoutMs?: number, maxBytes?: number }) => Promise<Uint8Array>,
 *   quickEditCompleteFn?: (req: any) => Promise<{ text: string }>,
 *   enhanceCompleteFn?: (req: any) => Promise<{ text: string }>
 * }} deps
 */
export function registerIpcBridge(deps) {
  const { ipcMain, shell, dialog, workerManager, getWindow } = deps;
  const storageBaseDir = deps.storageBaseDir ?? getDefaultBaseDir();
  const settingsStore = new SettingsStore({
    baseDir: storageBaseDir,
    defaults: structuredClone(DEFAULT_UI_SETTINGS)
  });

  const secretStore = new KeychainSecretStore({
    backend: deps.secretBackend,
    namespace: 'accounts'
  });
  const accountManager = new AccountManager({
    metaStore: new AccountMetaStore({ baseDir: storageBaseDir }),
    secretStore,
    preferences: {
      load: () => {
        const s = settingsStore.load({ recoverToDefaults: true }).settings;
        return isSafePlainObject(s.accountPreferences) ? /** @type {any} */ (s.accountPreferences) : {};
      },
      save: (patch) => {
        const loaded = settingsStore.load({ recoverToDefaults: true }).settings;
        const prev = isSafePlainObject(loaded.accountPreferences) ? loaded.accountPreferences : {};
        settingsStore.save({ ...loaded, accountPreferences: { ...prev, ...patch } });
      }
    }
  });
  const loginCoordinator = new LoginCoordinator({
    accountManager,
    isolatedLoginPort: deps.isolatedLoginPort
  });
  const catalogManager = new CatalogManager({
    cacheDir: path.join(storageBaseDir, 'catalog'),
    catalogUrl: deps.catalogUrl,
    fetchBytesFn: deps.fetchCatalogBytesFn
  });
  catalogManager.loadCache();

  /** @type {Promise<void> | null} */
  let accountsInitPromise = null;
  const ensureAccountsInitialized = () => {
    if (!accountsInitPromise) {
      accountsInitPromise = accountManager.initialize();
    }
    return accountsInitPromise;
  };

  const buildModelsPayload = () => {
    const settings = settingsStore.load({ recoverToDefaults: true }).settings;
    const selection = normalizeModelSelection(settings.modelSelection, catalogManager.active);
    const routing = normalizeModelRouting(settings.modelRouting);
    const mode = typeof settings.mode === 'string' ? settings.mode : 'code';
    const actionResolved = resolveActionModelSelection({
      catalog: catalogManager.active,
      baseSelection: selection,
      routing,
      mode
    });
    const effective = resolveSelectionForRequest(catalogManager.active, actionResolved.selection);
    const availabilityInputs = accountManager.getAvailabilityInputs();
    return {
      catalogStatus: catalogManager.getStatus(),
      models: listModelsWithAvailability(catalogManager.active, availabilityInputs),
      selection,
      routing,
      presets: MODEL_ROUTING_PRESETS,
      roles: MODEL_ACTION_ROLES,
      computeModes: COMPUTE_MODES,
      effectiveRoute: {
        ...effective,
        routed: actionResolved.routed,
        routingSource: actionResolved.source,
        routingRole: actionResolved.role
      }
    };
  };

  /** @type {Map<string, SessionJournal>} */
  const journals = new Map();

  /**
   * @param {string} sessionId
   * @returns {SessionJournal}
   */
  const getJournal = (sessionId) => {
    let journal = journals.get(sessionId);
    if (!journal) {
      journal = new SessionJournal(sessionId, { baseDir: storageBaseDir });
      journals.set(sessionId, journal);
    }
    return journal;
  };

  /**
   * @param {string} channel
   * @param {unknown} payload
   */
  const pushToRenderer = (channel, payload) => {
    const win = getWindow();
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  };

  const wave2 = registerWave2Bridge({
    ipcMain,
    workerManager,
    settingsStore,
    pushToRenderer,
    quickEditCompleteFn: deps.quickEditCompleteFn
  });

  const wave3 = registerWave3Bridge({
    ipcMain,
    workerManager,
    settingsStore,
    storageBaseDir,
    getDocumentService: wave2.getDocumentService,
    getFileBroker: wave2.getFileBroker,
    pushToRenderer,
    enhanceCompleteFn: deps.enhanceCompleteFn
  });

  workerManager.on('state-change', (state) => {
    pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'state', state });
  });

  workerManager.on('approvals-invalidated', (info) => {
    pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'approvals-invalidated', info });
  });

  workerManager.on('protocol-event', (envelope) => {
    try {
      const journal = getJournal(envelope.sessionId);
      journal.append({
        type: envelope.type,
        requestId: envelope.requestId,
        payload: envelope.payload
      });
      if (envelope.type === 'run.terminal') {
        journal.snapshot({
          canonicalProjectRoot: workerManager.canonicalProjectRoot,
          lastOutcome: envelope.payload?.outcome,
          summary: envelope.payload?.summary
        });
      }
    } catch {
      // Never fail protocol delivery if disk journal write fails.
    }
    pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'protocol', envelope });
  });

  workerManager.on('protocol-error', (error) => {
    pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'error', error });
  });

  workerManager.on('worker-crashed', (info) => {
    pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'crash', info });
  });

  ipcMain.handle(IPC_CHANNELS.GET_STATE, () => {
    return { ok: true, state: workerManager.getState() };
  });

  ipcMain.handle(IPC_CHANNELS.RUN_START, (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.prompt !== 'string') {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'run.start requires a plain object with a string prompt.',
          retriable: false,
          requestId: 'ipc-run-start'
        })
      };
    }

    const prompt = rawInput.prompt.trim();
    if (prompt.length === 0 || prompt.length > MAX_PROMPT_CHARS) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'Prompt must be a non-empty string within protocol size limits.',
          retriable: false,
          requestId: 'ipc-run-start'
        })
      };
    }

    const loadedSettings = settingsStore.load({ recoverToDefaults: true }).settings;
    const mode = typeof rawInput.mode === 'string' && VALID_AGENT_MODES.includes(rawInput.mode)
      ? /** @type {import('@perkilo/protocol').AgentMode} */ (rawInput.mode)
      : /** @type {import('@perkilo/protocol').AgentMode} */ (loadedSettings.mode ?? 'code');
    const permissionMode = typeof rawInput.permissionMode === 'string'
      && VALID_PERMISSION_MODES.includes(rawInput.permissionMode)
      ? /** @type {import('@perkilo/protocol').PermissionMode} */ (rawInput.permissionMode)
      : /** @type {import('@perkilo/protocol').PermissionMode} */ (loadedSettings.permissionMode ?? 'default');
    const fullAuto = typeof rawInput.fullAuto === 'boolean'
      ? rawInput.fullAuto
      : Boolean(loadedSettings.fullAuto);
    const autoApprove = isSafePlainObject(rawInput.autoApprove)
      ? /** @type {Record<string, boolean>} */ (rawInput.autoApprove)
      : /** @type {Record<string, boolean>} */ (loadedSettings.autoApprove ?? DEFAULT_UI_SETTINGS.autoApprove);

    try {
      const requestId = workerManager.startRun({
        prompt,
        mode,
        permissionMode,
        fullAuto,
        autoApprove
      });
      try {
        const journal = getJournal(workerManager.sessionId);
        journal.append({
          type: 'run.start',
          requestId,
          payload: {
            prompt,
            mode,
            permissionMode,
            fullAuto,
            canonicalProjectRoot: workerManager.canonicalProjectRoot
          }
        });
      } catch {
        // Best-effort journal.
      }
      return { ok: true, requestId };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INVALID_TRANSITION',
          message: err instanceof Error ? err.message : 'Failed to start run',
          retriable: true,
          requestId: 'ipc-run-start'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.RUN_CANCEL, (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.requestId !== 'string') {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'run.cancel requires a requestId string.',
          retriable: false,
          requestId: 'ipc-run-cancel'
        })
      };
    }

    try {
      const reason = typeof rawInput.reason === 'string' && rawInput.reason.length > 0
        ? rawInput.reason
        : 'User cancelled';
      const result = workerManager.cancelRun(rawInput.requestId, reason);
      return { ok: true, ...result };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INVALID_TRANSITION',
          message: err instanceof Error ? err.message : 'Failed to cancel run',
          retriable: false,
          requestId: rawInput.requestId
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.APPROVAL_RESPOND, (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.approvalId !== 'string') {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INVALID_APPROVAL',
          message: 'approval.response requires an approvalId string.',
          retriable: false,
          requestId: 'ipc-approval'
        })
      };
    }

    try {
      const result = workerManager.submitApprovalResponse({
        approvalId: rawInput.approvalId,
        sessionId: typeof rawInput.sessionId === 'string' ? rawInput.sessionId : undefined,
        canonicalProjectRoot: typeof rawInput.canonicalProjectRoot === 'string' ? rawInput.canonicalProjectRoot : undefined,
        operation: typeof rawInput.operation === 'string' ? rawInput.operation : '',
        argsHash: typeof rawInput.argsHash === 'string' ? rawInput.argsHash : '',
        decision: /** @type {'yes' | 'no' | 'message'} */ (rawInput.decision),
        message: typeof rawInput.message === 'string' ? rawInput.message : undefined
      });
      return { ok: true, ...result };
    } catch (err) {
      const code = err instanceof ProtocolValidationError ? err.code : 'ERR_INVALID_APPROVAL';
      return {
        ok: false,
        error: createSafeErrorPayload({
          code,
          message: err instanceof Error ? err.message : 'Approval response rejected',
          retriable: false,
          requestId: 'ipc-approval'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.SWITCH_PROJECT, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput)) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'switchProject requires a plain object.',
          retriable: false,
          requestId: 'ipc-switch-project'
        })
      };
    }

    let targetPath = typeof rawInput.projectRoot === 'string' ? rawInput.projectRoot.trim() : '';
    if (rawInput.pickDirectory && !targetPath) {
      if (!dialog) {
        return {
          ok: false,
          error: createSafeErrorPayload({
            code: 'ERR_INTERNAL',
            message: 'Directory picker dialog is unavailable in this environment.',
            retriable: false,
            requestId: 'ipc-switch-project'
          })
        };
      }
      const win = getWindow();
      const pickerRes = win
        ? await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
        : await dialog.showOpenDialog({ properties: ['openDirectory'] });
      if (pickerRes.canceled || !pickerRes.filePaths?.[0]) {
        return { ok: true, cancelled: true, state: workerManager.getState() };
      }
      targetPath = pickerRes.filePaths[0];
    }

    if (!targetPath) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'Project root path is required.',
          retriable: false,
          requestId: 'ipc-switch-project'
        })
      };
    }

    try {
      await workerManager.switchProject(targetPath);
      await wave2.onProjectSwitched(workerManager.canonicalProjectRoot);
      wave3.onProjectSwitched(workerManager.canonicalProjectRoot);
      return { ok: true, state: workerManager.getState() };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_PERMISSION_DENIED',
          message: err instanceof Error ? err.message : 'Failed to switch project',
          retriable: false,
          requestId: 'ipc-switch-project'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.LIST_SESSIONS, () => {
    try {
      const dir = sessionsDir(storageBaseDir);
      if (!fs.existsSync(dir)) {
        return { ok: true, sessions: [] };
      }
      const entries = fs.readdirSync(dir);
      /** @type {Map<string, Record<string, unknown>>} */
      const byId = new Map();

      for (const entry of entries) {
        if (entry.endsWith('.json')) {
          const full = path.join(dir, entry);
          try {
            const parsed = JSON.parse(fs.readFileSync(full, 'utf8'));
            const id = String(parsed.id || entry.replace(/\.json$/, ''));
            byId.set(id, scrubDeep({
              sessionId: id,
              updatedAt: parsed.updatedAt ?? fs.statSync(full).mtimeMs,
              canonicalProjectRoot: parsed.canonicalProjectRoot ?? null,
              lastOutcome: parsed.lastOutcome ?? null,
              summary: parsed.summary ?? null
            }));
          } catch {
            // Skip malformed snapshot in listing.
          }
        } else if (entry.endsWith('.jsonl')) {
          const id = entry.replace(/\.jsonl$/, '');
          if (!byId.has(id)) {
            const full = path.join(dir, entry);
            byId.set(id, {
              sessionId: id,
              updatedAt: fs.statSync(full).mtimeMs,
              canonicalProjectRoot: null,
              lastOutcome: null,
              summary: null
            });
          }
        }
      }

      const sessions = [...byId.values()].sort(
        (a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0)
      );
      return { ok: true, sessions };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INTERNAL',
          message: err instanceof Error ? err.message : 'Failed to list sessions',
          retriable: true,
          requestId: 'ipc-list-sessions'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.LOAD_SESSION, (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.sessionId !== 'string') {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'loadSession requires a sessionId string.',
          retriable: false,
          requestId: 'ipc-load-session'
        })
      };
    }

    try {
      const dir = sessionsDir(storageBaseDir);
      const safeId = safeFileId(rawInput.sessionId, 'session');
      const snapPath = path.join(dir, `${safeId}.json`);
      const logPath = path.join(dir, `${safeId}.jsonl`);

      let snapshot = null;
      if (fs.existsSync(snapPath)) {
        snapshot = scrubDeep(JSON.parse(fs.readFileSync(snapPath, 'utf8')));
      }

      /** @type {unknown[]} */
      const events = [];
      if (fs.existsSync(logPath)) {
        const lines = fs.readFileSync(logPath, 'utf8').split('\n').filter((l) => l.trim().length > 0);
        for (const line of lines) {
          try {
            events.push(scrubDeep(JSON.parse(line)));
          } catch {
            // Skip corrupted line.
          }
        }
      }

      return { ok: true, sessionId: safeId, snapshot, events };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INTERNAL',
          message: err instanceof Error ? err.message : 'Failed to load session',
          retriable: false,
          requestId: 'ipc-load-session'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.CLEAR_HISTORY, (_event, rawInput) => {
    try {
      const confirmed = isSafePlainObject(rawInput) && 'confirmed' in rawInput
        ? rawInput.confirmed === true
        : true;
      SessionJournal.clearAllHistory({ confirmed, baseDir: storageBaseDir });
      journals.clear();
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_PERMISSION_DENIED',
          message: err instanceof Error ? err.message : 'Failed to clear history',
          retriable: false,
          requestId: 'ipc-clear-history'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.GET_SETTINGS, () => {
    try {
      const loaded = settingsStore.load({ recoverToDefaults: true });
      return { ok: true, settings: scrubDeep(loaded.settings), diagnostics: loaded.diagnostics };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INTERNAL',
          message: err instanceof Error ? err.message : 'Failed to load settings',
          retriable: true,
          requestId: 'ipc-get-settings'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.UPDATE_SETTINGS, (_event, rawPatch) => {
    if (!isSafePlainObject(rawPatch)) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'updateSettings requires a plain object.',
          retriable: false,
          requestId: 'ipc-update-settings'
        })
      };
    }
    try {
      const current = settingsStore.load({ recoverToDefaults: true }).settings;
      const merged = sanitizeSettingsPatch(rawPatch, current);
      const saved = settingsStore.save(merged);
      return { ok: true, settings: scrubDeep(saved.settings) };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INTERNAL',
          message: err instanceof Error ? err.message : 'Failed to update settings',
          retriable: true,
          requestId: 'ipc-update-settings'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.RESTART_WORKER, async () => {
    try {
      await workerManager.restart();
      return { ok: true, state: workerManager.getState() };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_WORKER_HANDSHAKE_FAILED',
          message: err instanceof Error ? err.message : 'Worker restart failed',
          retriable: true,
          requestId: 'ipc-restart'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.OPEN_EXTERNAL, async (_event, rawUrl) => {
    if (!isAllowedExternalUrl(String(rawUrl ?? ''))) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_PERMISSION_DENIED',
          message: 'Only http:// and https:// URLs can be opened externally.',
          retriable: false,
          requestId: 'ipc-open-external'
        })
      };
    }
    await shell.openExternal(String(rawUrl));
    return { ok: true };
  });

  accountManager.on('changed', (snapshot) => {
    pushToRenderer(IPC_CHANNELS.EVENT_PUSH, { kind: 'accounts-changed', snapshot });
  });

  ipcMain.handle(IPC_CHANNELS.ACCOUNTS_GET_SNAPSHOT, async () => {
    try {
      await ensureAccountsInitialized();
      return {
        ok: true,
        snapshot: accountManager.getSnapshot(),
        loginMethods: loginCoordinator.listMethods()
      };
    } catch (err) {
      return { ok: false, error: toSafeAccountError(err, 'ipc-accounts-snapshot') };
    }
  });

  ipcMain.handle(IPC_CHANNELS.ACCOUNTS_ADD, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.method !== 'string') {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'addAccount requires a plain object with method.',
          retriable: false,
          requestId: 'ipc-accounts-add'
        })
      };
    }
    try {
      await ensureAccountsInitialized();
      const res = await loginCoordinator.login({
        method: rawInput.method,
        alias: typeof rawInput.alias === 'string' ? rawInput.alias : undefined,
        color: typeof rawInput.color === 'string' ? rawInput.color : undefined,
        accountId: typeof rawInput.accountId === 'string' ? rawInput.accountId : undefined,
        credentials: isSafePlainObject(rawInput.credentials)
          ? /** @type {any} */ (rawInput.credentials)
          : undefined
      });
      return { ok: true, account: res.account, snapshot: accountManager.getSnapshot() };
    } catch (err) {
      const safeErr = toSafeAccountError(err, 'ipc-accounts-add');
      console.warn('[PerKilo] ACCOUNTS_ADD failed:', safeErr.code, safeErr.message);
      return { ok: false, error: safeErr };
    }
  });

  ipcMain.handle(IPC_CHANNELS.ACCOUNTS_TOGGLE, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.id !== 'string') {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'toggleAccount requires { id }.',
          retriable: false,
          requestId: 'ipc-accounts-toggle'
        })
      };
    }
    try {
      await ensureAccountsInitialized();
      const res = await accountManager.toggleAccount(rawInput.id);
      return { ok: true, account: res.account, snapshot: accountManager.getSnapshot() };
    } catch (err) {
      return { ok: false, error: toSafeAccountError(err, 'ipc-accounts-toggle') };
    }
  });

  ipcMain.handle(IPC_CHANNELS.ACCOUNTS_REMOVE, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.id !== 'string') {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'removeAccount requires { id, confirmed: true }.',
          retriable: false,
          requestId: 'ipc-accounts-remove'
        })
      };
    }
    try {
      await ensureAccountsInitialized();
      await accountManager.removeAccount(rawInput.id, { confirmed: rawInput.confirmed === true });
      return { ok: true, snapshot: accountManager.getSnapshot() };
    } catch (err) {
      return { ok: false, error: toSafeAccountError(err, 'ipc-accounts-remove') };
    }
  });

  ipcMain.handle(IPC_CHANNELS.ACCOUNTS_SET_PREFERRED, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || (rawInput.id !== null && typeof rawInput.id !== 'string')) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'setPreferredAccount requires { id: string | null }.',
          retriable: false,
          requestId: 'ipc-accounts-preferred'
        })
      };
    }
    try {
      await ensureAccountsInitialized();
      await accountManager.setPreferredAccount(rawInput.id);
      return { ok: true, snapshot: accountManager.getSnapshot() };
    } catch (err) {
      return { ok: false, error: toSafeAccountError(err, 'ipc-accounts-preferred') };
    }
  });

  ipcMain.handle(IPC_CHANNELS.ACCOUNTS_SET_ROTATION, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput)) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'setRotation requires a plain object.',
          retriable: false,
          requestId: 'ipc-accounts-rotation'
        })
      };
    }
    try {
      await ensureAccountsInitialized();
      if (typeof rawInput.strategy === 'string') {
        accountManager.setRotationStrategy(rawInput.strategy);
      }
      if (typeof rawInput.maxRequestsPerMinute === 'number') {
        accountManager.setMaxRequestsPerMinute(rawInput.maxRequestsPerMinute);
      }
      return { ok: true, snapshot: accountManager.getSnapshot() };
    } catch (err) {
      return { ok: false, error: toSafeAccountError(err, 'ipc-accounts-rotation') };
    }
  });

  ipcMain.handle(IPC_CHANNELS.ACCOUNTS_PREVIEW_IMPORT, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput)) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'previewLegacyImport requires a plain object.',
          retriable: false,
          requestId: 'ipc-accounts-preview-import'
        })
      };
    }
    try {
      await ensureAccountsInitialized();
      let sourcePath = typeof rawInput.sourcePath === 'string' ? rawInput.sourcePath.trim() : '';
      if (rawInput.pickFile) {
        if (!dialog) {
          return {
            ok: false,
            error: createSafeErrorPayload({
              code: 'ERR_PERMISSION_DENIED',
              message: 'File dialog is unavailable.',
              retriable: false,
              requestId: 'ipc-accounts-preview-import'
            })
          };
        }
        const win = getWindow();
        const opts = /** @type {Electron.OpenDialogOptions} */ ({
          properties: ['openFile'],
          filters: [{ name: 'PerKilo Export JSON', extensions: ['json'] }]
        });
        const picked = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
        if (picked.canceled || !picked.filePaths?.[0]) {
          return { ok: true, cancelled: true };
        }
        sourcePath = picked.filePaths[0];
      }
      const preview = await previewLegacyImport({ sourcePath, accountManager });
      return { ok: true, sourcePath, preview };
    } catch (err) {
      return { ok: false, error: toSafeAccountError(err, 'ipc-accounts-preview-import') };
    }
  });

  ipcMain.handle(IPC_CHANNELS.ACCOUNTS_RUN_IMPORT, async (_event, rawInput) => {
    if (!isSafePlainObject(rawInput) || typeof rawInput.sourcePath !== 'string') {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'runLegacyImport requires { sourcePath, confirmed, expectedSha256 }.',
          retriable: false,
          requestId: 'ipc-accounts-run-import'
        })
      };
    }
    try {
      await ensureAccountsInitialized();
      const result = await runLegacyImport({
        sourcePath: rawInput.sourcePath,
        confirmed: rawInput.confirmed === true,
        expectedSha256: typeof rawInput.expectedSha256 === 'string' ? rawInput.expectedSha256 : undefined,
        accountManager
      });
      return { ok: true, result, snapshot: accountManager.getSnapshot() };
    } catch (err) {
      return { ok: false, error: toSafeAccountError(err, 'ipc-accounts-run-import') };
    }
  });

  ipcMain.handle(IPC_CHANNELS.MODELS_GET_STATE, async () => {
    try {
      await ensureAccountsInitialized();
      return { ok: true, ...buildModelsPayload() };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INTERNAL',
          message: err instanceof Error ? err.message : 'Failed to load models state',
          retriable: true,
          requestId: 'ipc-models-state'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.MODELS_REFRESH_CATALOG, async () => {
    try {
      await ensureAccountsInitialized();
      const result = await catalogManager.updateFromRemote();
      return { ok: true, result, ...buildModelsPayload() };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INTERNAL',
          message: err instanceof Error ? err.message : 'Failed to refresh model catalog',
          retriable: true,
          requestId: 'ipc-models-refresh'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.MODELS_UPDATE_SELECTION, async (_event, rawPatch) => {
    if (!isSafePlainObject(rawPatch)) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'updateModelSelection requires a plain object.',
          retriable: false,
          requestId: 'ipc-models-selection'
        })
      };
    }
    try {
      await ensureAccountsInitialized();
      const currentSettings = settingsStore.load({ recoverToDefaults: true }).settings;
      let sel = normalizeModelSelection(currentSettings.modelSelection, catalogManager.active);
      if (typeof rawPatch.baseModelId === 'string') {
        sel = setSelectedModel(
          sel,
          rawPatch.baseModelId,
          typeof rawPatch.thinking === 'boolean' ? rawPatch.thinking : undefined,
          catalogManager.active
        );
      } else if (typeof rawPatch.thinking === 'boolean') {
        sel = setThinkingEnabled(sel, rawPatch.thinking);
      }
      if ('webSearch' in rawPatch) {
        sel = setWebSearchMode(sel, rawPatch.webSearch === null ? null : Boolean(rawPatch.webSearch));
      }
      if ('computeMode' in rawPatch) {
        sel = setComputeModeSelection(
          sel,
          typeof rawPatch.computeMode === 'string' ? rawPatch.computeMode : 'search'
        );
      }
      settingsStore.save({ ...currentSettings, modelSelection: sel });
      return { ok: true, ...buildModelsPayload() };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INTERNAL',
          message: err instanceof Error ? err.message : 'Failed to update model selection',
          retriable: true,
          requestId: 'ipc-models-selection'
        })
      };
    }
  });

  ipcMain.handle(IPC_CHANNELS.MODELS_UPDATE_ROUTING, async (_event, rawPatch) => {
    if (!isSafePlainObject(rawPatch) || typeof rawPatch.action !== 'string') {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_MALFORMED_MESSAGE',
          message: 'updateModelRouting requires { action, ... }.',
          retriable: false,
          requestId: 'ipc-models-routing'
        })
      };
    }
    try {
      await ensureAccountsInitialized();
      const currentSettings = settingsStore.load({ recoverToDefaults: true }).settings;
      let routing = normalizeModelRouting(currentSettings.modelRouting ?? defaultModelRouting());

      if (rawPatch.action === 'setEnabled') {
        routing = { ...routing, enabled: Boolean(rawPatch.enabled) };
      } else if (rawPatch.action === 'applyPreset') {
        const applied = applyModelRoutingPreset(String(rawPatch.presetId ?? ''));
        if (!applied) {
          return {
            ok: false,
            error: createSafeErrorPayload({
              code: 'ERR_MALFORMED_MESSAGE',
              message: 'Unknown model routing preset.',
              retriable: false,
              requestId: 'ipc-models-routing'
            })
          };
        }
        routing = applied;
      } else if (rawPatch.action === 'setRole') {
        const role = normalizeRoleKey(String(rawPatch.role ?? ''));
        if (!role) {
          return {
            ok: false,
            error: createSafeErrorPayload({
              code: 'ERR_MALFORMED_MESSAGE',
              message: 'Unknown routing role.',
              retriable: false,
              requestId: 'ipc-models-routing'
            })
          };
        }
        const nextRoles = { ...routing.roles };
        const rule = normalizeModelRouteRule(rawPatch.rule);
        if (!rule || isRuleEmpty(rule)) {
          delete nextRoles[role];
        } else {
          nextRoles[role] = rule;
        }
        routing = { ...routing, roles: nextRoles };
      } else if (rawPatch.action === 'resetRoles') {
        routing = resetModelRoutingRoles(routing);
      } else {
        return {
          ok: false,
          error: createSafeErrorPayload({
            code: 'ERR_MALFORMED_MESSAGE',
            message: 'Unknown routing action.',
            retriable: false,
            requestId: 'ipc-models-routing'
          })
        };
      }

      settingsStore.save({ ...currentSettings, modelRouting: routing });
      return { ok: true, ...buildModelsPayload() };
    } catch (err) {
      return {
        ok: false,
        error: createSafeErrorPayload({
          code: 'ERR_INTERNAL',
          message: err instanceof Error ? err.message : 'Failed to update model routing',
          retriable: true,
          requestId: 'ipc-models-routing'
        })
      };
    }
  });
}
