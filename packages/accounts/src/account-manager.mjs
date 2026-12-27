/**
 * AccountManager — адаптация `src/storage/accountManager.ts` (PerplexiCode-Kilo 4.5.2, MIT) и
 * контроллерных сценариев `src/agent/controller.ts:1827-1854` (add/remove/toggle/refresh/rotation).
 *
 * Замены относительно исходника:
 *  - `vscode.Memento`  → `AccountMetaStore` (@perkilo/storage): только безопасные метаданные;
 *  - `vscode.SecretStorage` → `KeychainSecretStore` + `SessionLease` (@perkilo/secrets):
 *    секреты НЕ хранятся в памяти менеджера, выдаются одноразовой арендой и обнуляются;
 *  - `showWarningMessage` (modal) → обязательный `confirmed: true` для удаления;
 *  - `_fetchCsrfToken` (прямой https) → инъектируемый порт `csrfFetcher` (по умолчанию `'auto'`).
 *
 * Инварианты:
 *  - fail-closed: при locked/unavailable Keychain метаданные не теряются и не перезаписываются,
 *    plaintext-fallback отсутствует;
 *  - порядок записи: секрет → метаданные (откат секрета при сбое метаданных);
 *    удаление: секрет → метаданные (при сбое Keychain аккаунт сохраняется);
 *  - удаление/отключение аккаунта отзывает активные запросы (`request-revoked`), автоматического
 *    replay/переключения активного запроса на другой аккаунт нет.
 */

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { scrubDeep } from '@perkilo/storage';
import { ACCOUNT_ERROR_CODES, AccountError } from './errors.mjs';
import { RotationEngine, isRotationStrategy } from './rotation-engine.mjs';
import { accountCanSatisfyRequirement, markModelUnavailable, maskEmail } from './capabilities.mjs';

/** @typedef {import('./capabilities.mjs').AccountState} AccountState */
/** @typedef {import('./capabilities.mjs').AccountSelectionRequirements} AccountSelectionRequirements */
/** @typedef {import('./rotation-engine.mjs').RotationStrategy} RotationStrategy */

const TOKEN_RE = /^[\x21-\x7e]{8,16384}$/;
const COOKIES_RE = /^[\x20-\x7e]{1,32768}$/;
const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const ID_RE = /^[a-z0-9]{4,64}$/i;
const MAX_ALIAS_CHARS = 64;
const META_FIELDS = [
  'id',
  'alias',
  'status',
  'addedAt',
  'lastUsedAt',
  'queriestoday',
  'queriesTotalLifetime',
  'cooldownUntil',
  'errorCount',
  'color',
  'capabilities',
  'quotas',
];
const VALID_STATUSES = new Set(['active', 'rate_limited', 'expired', 'error', 'disabled']);

/**
 * @typedef {{ sessionToken: string, csrfToken?: string, fullCookies?: string }} AccountCredentialsInput
 */
/**
 * @typedef {{
 *   load: () => { rotationStrategy?: string, maxRequestsPerMinute?: number, preferredAccountId?: string | null },
 *   save: (patch: { rotationStrategy?: string, maxRequestsPerMinute?: number, preferredAccountId?: string | null }) => void
 * }} AccountPreferencesPort
 */
/**
 * @typedef {{
 *   kind: 'success' | 'rate_limited' | 'auth_expired' | 'error' | 'cancelled',
 *   modelId?: string,
 *   modelUnavailable?: boolean
 * }} RequestOutcome
 */

/**
 * @returns {AccountPreferencesPort}
 */
function createMemoryPreferences() {
  /** @type {{ rotationStrategy?: string, maxRequestsPerMinute?: number, preferredAccountId?: string | null }} */
  let state = {};
  return {
    load: () => ({ ...state }),
    save: (patch) => {
      state = { ...state, ...patch };
    },
  };
}

/**
 * @param {string} value
 * @returns {Buffer}
 */
function sha256(value) {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
function requireToken(value, field) {
  if (typeof value !== 'string' || !TOKEN_RE.test(value)) {
    throw new AccountError(
      ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT,
      `${field} is required (8-16384 printable ASCII characters without whitespace)`
    );
  }
  return value;
}

/**
 * Нормализация и валидация credentials (без раскрытия значений в сообщениях ошибок).
 * @param {AccountCredentialsInput} input
 * @returns {{ sessionToken: string, csrfToken: string, fullCookies?: string }}
 */
export function validateCredentials(input) {
  if (!input || typeof input !== 'object') {
    throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT, 'Credentials object is required');
  }
  const sessionToken = requireToken(input.sessionToken, 'sessionToken');
  /** @type {string} */
  let csrfToken = 'auto';
  if (input.csrfToken !== undefined && input.csrfToken !== '' && input.csrfToken !== 'placeholder') {
    csrfToken = requireToken(input.csrfToken, 'csrfToken');
  }
  /** @type {string | undefined} */
  let fullCookies;
  if (input.fullCookies !== undefined && input.fullCookies !== '') {
    if (typeof input.fullCookies !== 'string' || !COOKIES_RE.test(input.fullCookies)) {
      throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT, 'fullCookies has an invalid format');
    }
    fullCookies = input.fullCookies;
  }
  return { sessionToken, csrfToken, ...(fullCookies ? { fullCookies } : {}) };
}

/**
 * @param {unknown} alias
 * @param {number} ordinal
 * @returns {string}
 */
function normalizeAlias(alias, ordinal) {
  if (typeof alias !== 'string' || alias.trim().length === 0) {
    return `Account ${ordinal}`;
  }
  const trimmed = alias.trim();
  // Проверка control chars without eslint-disable
  if (trimmed.length > MAX_ALIAS_CHARS || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new AccountError(
      ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT,
      `Alias must be up to ${MAX_ALIAS_CHARS} characters without control characters`
    );
  }
  return trimmed;
}

export class AccountManager extends EventEmitter {
  /**
   * @param {{
   *   metaStore: { load: Function, save: Function },
   *   secretStore: {
   *     storeAccountCredentials: Function,
   *     getAccountCredentialsLease: Function,
   *     deleteAccountCredentials: Function
   *   },
   *   preferences?: AccountPreferencesPort,
   *   rotation?: RotationEngine,
   *   now?: () => number,
   *   idGenerator?: () => string,
   *   csrfFetcher?: (sessionToken: string) => Promise<string | null>
   * }} deps
   */
  constructor(deps) {
    super();
    this.metaStore = deps.metaStore;
    this.secretStore = deps.secretStore;
    this.preferences = deps.preferences ?? createMemoryPreferences();
    this.now = deps.now ?? Date.now;
    this.rotation = deps.rotation ?? new RotationEngine({ now: this.now });
    this.idGenerator = deps.idGenerator ?? (() => randomBytes(9).toString('hex').slice(0, 12));
    this.csrfFetcher = deps.csrfFetcher;
    /** @type {AccountState[]} */
    this.accounts = [];
    /** @type {Array<{ reason: string, quarantinedPath: string }>} */
    this.diagnostics = [];
    /** @type {Map<string, { accountId: string, revoked: boolean, reason?: string }>} */
    this.activeRequests = new Map();
    /** @type {string | null} */
    this.preferredAccountId = null;
    this.initialized = false;
    /** @type {Promise<unknown>} */
    this.queue = Promise.resolve();
  }

  /**
   * @template T
   * @param {() => Promise<T>} fn
   * @returns {Promise<T>}
   */
  serial(fn) {
    const run = this.queue.then(fn);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /**
   * Загружает метаданные и проверяет наличие секретов в Keychain. Не удаляет метаданные
   * аккаунтов с недоступными секретами (fail-closed): они помечаются `credentialState`.
   */
  initialize() {
    return this.serial(async () => {
      const loaded = this.metaStore.load({ recoverToEmpty: true });
      this.diagnostics = loaded.diagnostics ?? [];
      const prefs = this.preferences.load();
      if (isRotationStrategy(prefs.rotationStrategy)) {
        this.rotation.setStrategy(prefs.rotationStrategy);
      }
      if (typeof prefs.maxRequestsPerMinute === 'number') {
        this.rotation.setMaxRequestsPerMinute(prefs.maxRequestsPerMinute);
      }
      /** @type {AccountState[]} */
      const next = [];
      for (const raw of loaded.accounts) {
        const state = this.metaToState(raw);
        if (!state || next.some((a) => a.id === state.id)) {
          continue;
        }
        state.credentialState = await this.probeCredentials(state.id);
        if (state.credentialState === 'ok' && (state.status === 'error' || state.status === 'expired')) {
          // Автовосстановление зависших состояний (поведение исходника при initialize()).
          state.status = 'active';
          state.errorCount = 0;
          state.cooldownUntil = undefined;
        }
        next.push(state);
      }
      this.accounts = next;
      this.preferredAccountId =
        typeof prefs.preferredAccountId === 'string' && next.some((a) => a.id === prefs.preferredAccountId)
          ? prefs.preferredAccountId
          : null;
      this.initialized = true;
      this.emitChanged();
    });
  }

  /**
   * @param {Record<string, unknown>} raw
   * @returns {AccountState | null}
   */
  metaToState(raw) {
    if (!raw || typeof raw.id !== 'string' || !ID_RE.test(raw.id)) {
      return null;
    }
    const status = typeof raw.status === 'string' && VALID_STATUSES.has(raw.status) ? raw.status : 'active';
    return /** @type {AccountState} */ ({
      id: raw.id,
      alias: typeof raw.alias === 'string' && raw.alias ? raw.alias : 'Account',
      status,
      addedAt: typeof raw.addedAt === 'string' ? raw.addedAt : new Date(this.now()).toISOString(),
      lastUsedAt: typeof raw.lastUsedAt === 'string' ? raw.lastUsedAt : undefined,
      queriestoday: Number(raw.queriestoday) || 0,
      queriesTotalLifetime: Number(raw.queriesTotalLifetime) || 0,
      cooldownUntil: typeof raw.cooldownUntil === 'string' ? raw.cooldownUntil : undefined,
      errorCount: Number(raw.errorCount) || 0,
      color: typeof raw.color === 'string' && COLOR_RE.test(raw.color) ? raw.color : undefined,
      capabilities: raw.capabilities && typeof raw.capabilities === 'object' ? raw.capabilities : undefined,
      quotas: raw.quotas && typeof raw.quotas === 'object' ? raw.quotas : undefined,
      credentialState: 'ok',
    });
  }

  /**
   * @param {string} id
   * @returns {Promise<'ok' | 'missing' | 'keychain_locked' | 'keychain_unavailable'>}
   */
  async probeCredentials(id) {
    try {
      const lease = await this.secretStore.getAccountCredentialsLease(id);
      if (!lease) {
        return 'missing';
      }
      lease.dispose();
      return 'ok';
    } catch (err) {
      const code = /** @type {{ code?: string }} */ (err)?.code;
      return code === 'ERR_KEYCHAIN_LOCKED' ? 'keychain_locked' : 'keychain_unavailable';
    }
  }

  /**
   * @param {AccountState} state
   * @returns {Record<string, unknown>}
   */
  stateToMeta(state) {
    /** @type {Record<string, unknown>} */
    const meta = {};
    const source = /** @type {Record<string, unknown>} */ (/** @type {unknown} */ (state));
    for (const field of META_FIELDS) {
      if (source[field] !== undefined) {
        meta[field] = source[field];
      }
    }
    return meta;
  }

  persist() {
    this.metaStore.save(this.accounts.map((a) => this.stateToMeta(a)));
  }

  emitChanged() {
    this.emit('changed', this.getSnapshot());
  }

  /**
   * Безопасное представление аккаунта для UI: без секретов, e-mail маскируется.
   * @param {AccountState} state
   */
  toView(state) {
    const nowTs = this.now();
    let status = state.status;
    if (status === 'rate_limited' && state.cooldownUntil && new Date(state.cooldownUntil).getTime() <= nowTs) {
      status = 'active';
    }
    const caps = state.capabilities;
    return scrubDeep({
      id: state.id,
      alias: state.alias,
      status,
      addedAt: state.addedAt,
      lastUsedAt: state.lastUsedAt,
      queriesToday: state.queriestoday,
      queriesTotal: state.queriesTotalLifetime,
      cooldownUntil: status === 'rate_limited' ? state.cooldownUntil : undefined,
      errorCount: state.errorCount,
      color: state.color,
      credentialState: state.credentialState ?? 'ok',
      isPreferred: this.preferredAccountId === state.id,
      requestsInLastMinute: this.rotation.getRequestsInLastMinute(state.id),
      plan: caps?.plan ?? 'unknown',
      displayName: caps?.displayName,
      emailMasked: maskEmail(caps?.email),
      canUseComputer: caps?.canUseComputer,
      canUseLabs: caps?.canUseLabs,
      canUseResearch: caps?.canUseResearch,
      canUseAgenticResearch: caps?.canUseAgenticResearch,
      blockedModelIds: caps?.blockedModelIds ? [...caps.blockedModelIds] : [],
      quotas: state.quotas ? structuredClone(state.quotas) : undefined,
    });
  }

  listAccounts() {
    return this.accounts.map((a) => this.toView(a));
  }

  getSnapshot() {
    const credentialStates = new Set(this.accounts.map((a) => a.credentialState ?? 'ok'));
    return {
      accounts: this.listAccounts(),
      rotation: {
        strategy: this.rotation.getStrategy(),
        maxRequestsPerMinute: this.rotation.getMaxRequestsPerMinute(),
      },
      preferredAccountId: this.preferredAccountId,
      keychain: {
        state: credentialStates.has('keychain_locked')
          ? 'locked'
          : credentialStates.has('keychain_unavailable')
            ? 'unavailable'
            : 'ok',
      },
      activeCount: this.accounts.filter((a) => a.status === 'active' || a.status === 'rate_limited').length,
      diagnostics: this.diagnostics.map((d) => ({ reason: d.reason })),
    };
  }

  hasAccounts() {
    return this.accounts.length > 0;
  }

  /**
   * Входные данные доступности моделей для STEP-026/STEP-015 (без секретов).
   * Модель «есть в каталоге» ≠ «доступна аккаунту»: решение принимает @perkilo/models-catalog.
   */
  getAvailabilityInputs() {
    return this.accounts.map((a) => ({
      id: a.id,
      alias: a.alias,
      status: a.status,
      usable: this.rotation.isStatusHealthy(a),
      plan: a.capabilities?.plan ?? 'unknown',
      availableModelIds: a.capabilities?.availableModelIds ? [...a.capabilities.availableModelIds] : undefined,
      blockedModelIds: a.capabilities?.blockedModelIds ? [...a.capabilities.blockedModelIds] : [],
      canUseComputer: a.capabilities?.canUseComputer,
      canUseLabs: a.capabilities?.canUseLabs,
      canUseResearch: a.capabilities?.canUseResearch,
      canUseAgenticResearch: a.capabilities?.canUseAgenticResearch,
    }));
  }

  /**
   * @param {string} id
   * @returns {AccountState}
   */
  requireAccount(id) {
    const account = this.accounts.find((a) => a.id === id);
    if (!account) {
      throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_NOT_FOUND, 'Account not found');
    }
    return account;
  }

  /**
   * @param {string} sessionToken
   * @returns {Promise<string | null>} id найденного дубликата
   */
  async findDuplicateId(sessionToken) {
    const candidate = sha256(sessionToken);
    for (const account of this.accounts) {
      if (account.credentialState !== 'ok') {
        continue;
      }
      const lease = await this.secretStore.getAccountCredentialsLease(account.id);
      if (!lease) {
        continue;
      }
      const equal = await lease.use((/** @type {{ sessionToken?: unknown }} */ secret) => {
        const stored = typeof secret?.sessionToken === 'string' ? sha256(secret.sessionToken) : null;
        return stored !== null && stored.length === candidate.length && timingSafeEqual(stored, candidate);
      });
      if (equal) {
        return account.id;
      }
    }
    return null;
  }

  /**
   * @returns {string}
   */
  generateUniqueId() {
    for (let i = 0; i < 16; i += 1) {
      const id = this.idGenerator();
      if (ID_RE.test(id) && !this.accounts.some((a) => a.id === id)) {
        return id;
      }
    }
    throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT, 'Unable to allocate account id');
  }

  /**
   * Добавляет аккаунт (ручной ввод или результат изолированного окна входа).
   * @param {{ alias?: string, color?: string } & AccountCredentialsInput} input
   */
  addAccount(input) {
    return this.serial(async () => {
      const creds = validateCredentials(input);
      const alias = normalizeAlias(input.alias, this.accounts.length + 1);
      const color = typeof input.color === 'string' && COLOR_RE.test(input.color) ? input.color : undefined;
      const duplicateOf = await this.findDuplicateId(creds.sessionToken);
      if (duplicateOf) {
        throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_DUPLICATE, 'This session is already added', {
          details: { existingAccountId: duplicateOf },
        });
      }
      if (creds.csrfToken === 'auto' && this.csrfFetcher) {
        try {
          const fetched = await this.csrfFetcher(creds.sessionToken);
          if (fetched && TOKEN_RE.test(fetched)) {
            creds.csrfToken = fetched;
          }
        } catch {
          // CSRF будет получен по требованию (как в исходнике).
        }
      }
      const id = this.generateUniqueId();
      /** @type {AccountState} */
      const state = {
        id,
        alias,
        status: 'active',
        addedAt: new Date(this.now()).toISOString(),
        queriestoday: 0,
        queriesTotalLifetime: 0,
        errorCount: 0,
        color,
        credentialState: 'ok',
      };
      await this.secretStore.storeAccountCredentials(id, creds);
      this.accounts.push(state);
      try {
        this.persist();
      } catch (err) {
        this.accounts = this.accounts.filter((a) => a.id !== id);
        await this.secretStore.deleteAccountCredentials(id).catch(() => undefined);
        throw err;
      }
      this.emitChanged();
      return { account: this.toView(state) };
    });
  }

  /**
   * Импорт аккаунта из экспорта PerplexiCode 1.x (P-020.1). Сохраняет id/alias/счётчики,
   * пропускает дубликаты по сессии.
   * @param {Record<string, unknown>} meta
   * @param {AccountCredentialsInput} credentials
   * @returns {Promise<'imported' | 'duplicate' | 'invalid'>}
   */
  importAccount(meta, credentials) {
    return this.serial(async () => {
      if (!meta || typeof meta.id !== 'string') {
        return 'invalid';
      }
      /** @type {{ sessionToken: string, csrfToken: string, fullCookies?: string }} */
      let creds;
      try {
        creds = validateCredentials(credentials);
      } catch {
        return 'invalid';
      }
      if (await this.findDuplicateId(creds.sessionToken)) {
        return 'duplicate';
      }
      const id = ID_RE.test(meta.id) && !this.accounts.some((a) => a.id === meta.id) ? meta.id : this.generateUniqueId();
      let alias;
      try {
        alias = normalizeAlias(meta.alias, this.accounts.length + 1);
      } catch {
        alias = `Account ${this.accounts.length + 1}`;
      }
      /** @type {AccountState} */
      const state = {
        id,
        alias,
        status: 'active',
        addedAt: typeof meta.addedAt === 'string' ? meta.addedAt : new Date(this.now()).toISOString(),
        lastUsedAt: typeof meta.lastUsedAt === 'string' ? meta.lastUsedAt : undefined,
        queriestoday: Number(meta.queriestoday) || 0,
        queriesTotalLifetime: Number(meta.queriesTotalLifetime) || 0,
        errorCount: 0,
        color: typeof meta.color === 'string' && COLOR_RE.test(meta.color) ? meta.color : undefined,
        credentialState: 'ok',
      };
      await this.secretStore.storeAccountCredentials(id, creds);
      this.accounts.push(state);
      try {
        this.persist();
      } catch (err) {
        this.accounts = this.accounts.filter((a) => a.id !== id);
        await this.secretStore.deleteAccountCredentials(id).catch(() => undefined);
        throw err;
      }
      this.emitChanged();
      return 'imported';
    });
  }

  /**
   * Обновление сессии после повторного входа.
   * @param {string} id
   * @param {AccountCredentialsInput} input
   */
  updateTokens(id, input) {
    return this.serial(async () => {
      const account = this.requireAccount(id);
      const creds = validateCredentials(input);
      await this.secretStore.storeAccountCredentials(id, creds);
      account.credentialState = 'ok';
      account.status = account.status === 'disabled' ? 'disabled' : 'active';
      account.errorCount = 0;
      account.cooldownUntil = undefined;
      if (account.capabilities) {
        account.capabilities.blockedModelIds = undefined;
      }
      this.persist();
      this.emitChanged();
      return { account: this.toView(account) };
    });
  }

  /**
   * Включение/отключение. Отключение отзывает активные запросы аккаунта (без replay).
   * @param {string} id
   */
  toggleAccount(id) {
    return this.serial(async () => {
      const account = this.requireAccount(id);
      const disabling = account.status !== 'disabled';
      account.status = disabling ? 'disabled' : 'active';
      if (!disabling) {
        account.errorCount = 0;
        account.cooldownUntil = undefined;
      }
      this.persist();
      if (disabling) {
        this.revokeAccountRequests(id, 'account_disabled');
        if (this.preferredAccountId === id) {
          this.setPreferredInternal(null);
        }
      }
      this.emitChanged();
      return { account: this.toView(account) };
    });
  }

  /**
   * Подтверждённое удаление: сначала секрет, затем метаданные. Активные запросы отзываются.
   * @param {string} id
   * @param {{ confirmed?: boolean }} [options]
   */
  removeAccount(id, options = {}) {
    return this.serial(async () => {
      if (options.confirmed !== true) {
        throw new AccountError(
          ACCOUNT_ERROR_CODES.ERR_CONFIRMATION_REQUIRED,
          'Account removal requires explicit confirmation'
        );
      }
      const account = this.requireAccount(id);
      // Сначала отзываем активные запросы: ни один из них не сможет получить секрет после удаления.
      this.revokeAccountRequests(id, 'account_removed');
      await this.secretStore.deleteAccountCredentials(id);
      this.accounts = this.accounts.filter((a) => a.id !== account.id);
      try {
        this.persist();
      } catch (err) {
        this.accounts.push(account);
        account.credentialState = 'missing';
        throw err;
      }
      this.rotation.forget(id);
      if (this.preferredAccountId === id) {
        this.setPreferredInternal(null);
      }
      this.emitChanged();
      return { removed: true };
    });
  }

  /**
   * @param {string | null} id
   */
  setPreferredInternal(id) {
    this.preferredAccountId = id;
    this.preferences.save({ preferredAccountId: id });
  }

  /**
   * Явный выбор аккаунта пользователем (закрепление). `null` снимает закрепление.
   * Закреплённый недоступный аккаунт НЕ заменяется молча (см. beginRequest).
   * @param {string | null} id
   */
  setPreferredAccount(id) {
    return this.serial(async () => {
      if (id !== null) {
        const account = this.requireAccount(id);
        if (account.status === 'disabled') {
          throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT, 'Disabled account cannot be selected');
        }
      }
      this.setPreferredInternal(id);
      this.emitChanged();
      return { preferredAccountId: this.preferredAccountId };
    });
  }

  /** @param {string} strategy */
  setRotationStrategy(strategy) {
    if (!isRotationStrategy(strategy)) {
      throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT, 'Unknown rotation strategy');
    }
    this.rotation.setStrategy(strategy);
    this.preferences.save({ rotationStrategy: strategy });
    this.emitChanged();
    return this.getSnapshot().rotation;
  }

  /** @param {number} rpm */
  setMaxRequestsPerMinute(rpm) {
    if (!Number.isFinite(rpm) || rpm < 1) {
      throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT, 'RPM must be a number >= 1');
    }
    this.rotation.setMaxRequestsPerMinute(rpm);
    this.preferences.save({ maxRequestsPerMinute: this.rotation.getMaxRequestsPerMinute() });
    this.emitChanged();
    return this.getSnapshot().rotation;
  }

  /**
   * Обновляет возможности/квоты из ответа провайдера (после refresh).
   * @param {string} id
   * @param {{ capabilities?: import('./capabilities.mjs').AccountCapabilities, quotas?: import('./capabilities.mjs').AccountQuotaSnapshot }} data
   */
  setCapabilities(id, data) {
    return this.serial(async () => {
      const account = this.requireAccount(id);
      if (data.capabilities) {
        account.capabilities = structuredClone(data.capabilities);
      }
      if (data.quotas) {
        account.quotas = structuredClone(data.quotas);
      }
      this.persist();
      this.emitChanged();
      return { account: this.toView(account) };
    });
  }

  resetDailyCounts() {
    return this.serial(async () => {
      this.rotation.resetDailyCounts(this.accounts);
      this.persist();
      this.emitChanged();
    });
  }

  /**
   * @param {string} accountId
   * @param {string} reason
   */
  revokeAccountRequests(accountId, reason) {
    for (const [requestId, entry] of this.activeRequests) {
      if (entry.accountId === accountId && !entry.revoked) {
        entry.revoked = true;
        entry.reason = reason;
        this.emit('request-revoked', { requestId, accountId, reason });
      }
    }
  }

  /**
   * @param {string} requestId
   * @returns {{ revoked: boolean, reason?: string } | null}
   */
  getRequestStatus(requestId) {
    const entry = this.activeRequests.get(requestId);
    return entry ? { revoked: entry.revoked, reason: entry.reason } : null;
  }

  /**
   * Выбирает аккаунт для запроса и резервирует слот RPM. Возвращает аренду секретов —
   * только в main-процессе; в renderer уходит лишь `toView`.
   * @param {{ requestId: string, requirement?: AccountSelectionRequirements }} input
   */
  beginRequest(input) {
    return this.serial(async () => {
      if (typeof input?.requestId !== 'string' || input.requestId.length === 0) {
        throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT, 'requestId is required');
      }
      if (this.activeRequests.has(input.requestId)) {
        throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT, 'requestId is already active');
      }
      /** @type {AccountState | null} */
      let account = null;
      if (this.preferredAccountId) {
        const pinned = this.accounts.find((a) => a.id === this.preferredAccountId);
        if (pinned && this.rotation.isAvailable(pinned) && this.canSatisfy(pinned, input.requirement)) {
          account = pinned;
        } else {
          return { ok: /** @type {const} */ (false), reason: /** @type {const} */ ('preferred_unavailable'), retryAfterMs: 0 };
        }
      } else {
        account = this.rotation.selectAccount(this.accounts, input.requirement);
      }
      if (!account) {
        const wait = this.rotation.getMsUntilPoolSlot(this.accounts, input.requirement);
        return {
          ok: /** @type {const} */ (false),
          reason: wait > 0 ? /** @type {const} */ ('rate_limited') : /** @type {const} */ ('no_account'),
          retryAfterMs: wait,
        };
      }
      this.rotation.recordRequest(account.id);
      this.activeRequests.set(input.requestId, { accountId: account.id, revoked: false });
      const accountId = account.id;
      const requestId = input.requestId;
      return {
        ok: /** @type {const} */ (true),
        account: this.toView(account),
        /**
         * Одноразовая аренда секретов; обнуляется после вызова. Для отозванного запроса недоступна.
         * @template T
         * @param {(secret: Record<string, unknown> | Buffer) => T | Promise<T>} consumer
         * @returns {Promise<T>}
         */
        withCredentials: async (consumer) => {
          const entry = this.activeRequests.get(requestId);
          if (!entry || entry.revoked) {
            throw new AccountError(
              ACCOUNT_ERROR_CODES.ERR_ACCOUNT_CREDENTIALS_UNAVAILABLE,
              'Request was revoked or finished; credentials are no longer available'
            );
          }
          const lease = await this.secretStore.getAccountCredentialsLease(accountId);
          if (!lease) {
            throw new AccountError(
              ACCOUNT_ERROR_CODES.ERR_ACCOUNT_CREDENTIALS_UNAVAILABLE,
              'Account credentials are not available in Keychain'
            );
          }
          if (this.activeRequests.get(requestId)?.revoked) {
            lease.dispose();
            throw new AccountError(
              ACCOUNT_ERROR_CODES.ERR_ACCOUNT_CREDENTIALS_UNAVAILABLE,
              'Request was revoked; credentials are no longer available'
            );
          }
          return lease.use(consumer);
        },
      };
    });
  }

  /**
   * @param {AccountState} account
   * @param {AccountSelectionRequirements | undefined} requirement
   * @returns {boolean}
   */
  canSatisfy(account, requirement) {
    return accountCanSatisfyRequirement(account, requirement);
  }

  /**
   * Завершает запрос и применяет результат к метаданным. Для отозванных запросов счётчики не
   * меняются и повтор не планируется.
   * @param {string} requestId
   * @param {RequestOutcome} outcome
   */
  finishRequest(requestId, outcome) {
    return this.serial(async () => {
      const entry = this.activeRequests.get(requestId);
      if (!entry) {
        return { applied: false, revoked: false };
      }
      this.activeRequests.delete(requestId);
      if (entry.revoked) {
        return { applied: false, revoked: true, reason: entry.reason };
      }
      const account = this.accounts.find((a) => a.id === entry.accountId);
      if (!account) {
        return { applied: false, revoked: true, reason: 'account_removed' };
      }
      switch (outcome.kind) {
        case 'success':
          this.rotation.markUsed(account);
          break;
        case 'rate_limited':
          this.rotation.markFailed(account, true);
          break;
        case 'auth_expired':
          this.rotation.markExpired(account);
          break;
        case 'error':
          this.rotation.markFailed(account, false);
          break;
        default:
          break;
      }
      if (outcome.modelUnavailable && outcome.modelId) {
        markModelUnavailable(account, outcome.modelId);
      }
      this.persist();
      this.emitChanged();
      return { applied: true, revoked: false };
    });
  }

  /**
   * Предложение другого аккаунта. Не выполняет replay: возвращает null для отозванных запросов,
   * а решение «повторить» принимает вызывающая сторона отдельно (смена аккаунта, retry и смена
   * модели — разные решения).
   * @param {string} requestId
   * @param {AccountSelectionRequirements} [requirement]
   */
  suggestFailover(requestId, requirement) {
    const entry = this.activeRequests.get(requestId);
    if (!entry || entry.revoked) {
      return null;
    }
    const account = this.rotation.getFailoverAccount(this.accounts, entry.accountId, requirement);
    return account ? this.toView(account) : null;
  }
}
