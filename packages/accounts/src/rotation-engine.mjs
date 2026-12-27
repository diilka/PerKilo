/**
 * RotationEngine — адаптация `src/api/rotationEngine.ts` (PerplexiCode-Kilo 4.5.2,
 * SHA 1b49712ab6f8da98ce8726dfeb28ee208f7d77ee, MIT). Алгоритмы скользящего окна RPM,
 * jitter-backoff и стратегий round-robin / least-used / failover-only сохранены.
 *
 * Отличия desktop-версии:
 *  - работает с безопасными DTO без токенов (`AccountState`);
 *  - ротация НИКОГДА не используется для обхода ограничений сервиса: при отсутствии
 *    подходящего аккаунта возвращается `null`, а решение о повторе/смене модели принимает
 *    вызывающая сторона (отдельное решение, см. STEP-014 п.9);
 *  - `getFailoverAccount` не подбирает замену для отозванных (revoked) запросов.
 */

import { accountCanSatisfyRequirement } from './capabilities.mjs';

export const DEFAULT_MAX_REQUESTS_PER_MINUTE_PER_ACCOUNT = 12;
export const MAX_REQUESTS_PER_MINUTE_CEILING = 120;
export const DEFAULT_BACKOFF_BASE_MS = 1500;
export const DEFAULT_BACKOFF_MAX_MS = 30_000;
export const RATE_LIMIT_COOLDOWN_BASE_MS = 60_000;
export const RATE_LIMIT_COOLDOWN_MAX_MS = 300_000;
export const ROTATION_STRATEGIES = Object.freeze(['round-robin', 'least-used', 'failover-only']);

const RPM_WINDOW_MS = 60_000;

/** @typedef {import('./capabilities.mjs').AccountState} AccountState */
/** @typedef {import('./capabilities.mjs').AccountSelectionRequirements} AccountSelectionRequirements */
/** @typedef {'round-robin' | 'least-used' | 'failover-only'} RotationStrategy */

/**
 * @param {unknown} value
 * @returns {value is RotationStrategy}
 */
export function isRotationStrategy(value) {
  return typeof value === 'string' && ROTATION_STRATEGIES.includes(value);
}

/**
 * Экспоненциальный backoff с equal jitter: задержка в `[0.5 * cap, cap]`.
 * @param {number} attempt
 * @param {{ baseMs?: number, maxMs?: number, rng?: () => number }} [options]
 * @returns {number}
 */
export function computeBackoffWithJitterMs(attempt, options) {
  const baseMs = Math.max(50, options?.baseMs ?? DEFAULT_BACKOFF_BASE_MS);
  const maxMs = Math.max(baseMs, options?.maxMs ?? DEFAULT_BACKOFF_MAX_MS);
  const rng = options?.rng ?? Math.random;
  const exp = Math.min(10, Math.max(0, Math.floor(attempt)));
  const cap = Math.min(maxMs, baseMs * Math.pow(2, exp));
  const half = Math.floor(cap * 0.5);
  const span = Math.max(1, cap - half);
  const sample = Math.min(0.999999, Math.max(0, rng()));
  return half + Math.floor(sample * (span + 1));
}

export class RotationEngine {
  /**
   * @param {{
   *   strategy?: RotationStrategy,
   *   maxRequestsPerMinute?: number,
   *   now?: () => number,
   *   rng?: () => number
   * }} [options]
   */
  constructor(options = {}) {
    /** @type {RotationStrategy} */
    this.strategy = isRotationStrategy(options.strategy) ? options.strategy : 'round-robin';
    this.lastUsedIndex = -1;
    this.maxRequestsPerMinute = Math.max(
      1,
      Math.min(
        MAX_REQUESTS_PER_MINUTE_CEILING,
        Math.floor(options.maxRequestsPerMinute ?? DEFAULT_MAX_REQUESTS_PER_MINUTE_PER_ACCOUNT)
      )
    );
    this.now = options.now ?? Date.now;
    this.rng = options.rng ?? Math.random;
    /** @type {Map<string, number[]>} */
    this.requestTimestamps = new Map();
    /** @type {Map<string, number>} */
    this.rateLimitStrikes = new Map();
  }

  /** @param {RotationStrategy} strategy */
  setStrategy(strategy) {
    if (isRotationStrategy(strategy)) {
      this.strategy = strategy;
    }
  }

  getStrategy() {
    return this.strategy;
  }

  /** @param {number} rpm */
  setMaxRequestsPerMinute(rpm) {
    if (Number.isFinite(rpm) && rpm >= 1) {
      this.maxRequestsPerMinute = Math.min(MAX_REQUESTS_PER_MINUTE_CEILING, Math.max(1, Math.floor(rpm)));
    }
  }

  getMaxRequestsPerMinute() {
    return this.maxRequestsPerMinute;
  }

  /**
   * @param {string} accountId
   * @param {number} [nowTs]
   * @returns {number[]}
   */
  pruneWindow(accountId, nowTs = this.now()) {
    const list = this.requestTimestamps.get(accountId);
    if (!list || list.length === 0) {
      return [];
    }
    const cutoff = nowTs - RPM_WINDOW_MS;
    const active = list.filter((ts) => ts > cutoff);
    if (active.length !== list.length) {
      this.requestTimestamps.set(accountId, active);
    }
    return active;
  }

  /** @param {string} accountId */
  getRequestsInLastMinute(accountId) {
    return this.pruneWindow(accountId).length;
  }

  /** @param {string} accountId */
  canSendRequest(accountId) {
    return this.pruneWindow(accountId).length < this.maxRequestsPerMinute;
  }

  /**
   * Фиксирует исходящий запрос в скользящем окне RPM аккаунта.
   * @param {string} accountId
   */
  recordRequest(accountId) {
    const nowTs = this.now();
    const active = this.pruneWindow(accountId, nowTs);
    active.push(nowTs);
    this.requestTimestamps.set(accountId, active);
  }

  /**
   * Удаляет всё состояние окна/страйков аккаунта (при удалении аккаунта).
   * @param {string} accountId
   */
  forget(accountId) {
    this.requestTimestamps.delete(accountId);
    this.rateLimitStrikes.delete(accountId);
  }

  /**
   * @param {string} accountId
   * @returns {number}
   */
  getMsUntilAccountSlot(accountId) {
    const nowTs = this.now();
    const active = this.pruneWindow(accountId, nowTs);
    if (active.length < this.maxRequestsPerMinute) {
      return 0;
    }
    const oldestInSlot = active[active.length - this.maxRequestsPerMinute];
    const baseWait = Math.max(1, oldestInSlot + RPM_WINDOW_MS - nowTs);
    const jitter = Math.floor(this.rng() * 250) + 50;
    return baseWait + jitter;
  }

  /**
   * Когда все подходящие аккаунты заблокированы только RPM-лимитом — кратчайшее ожидание, иначе 0.
   * @param {AccountState[]} accounts
   * @param {AccountSelectionRequirements} [requirement]
   * @returns {number}
   */
  getMsUntilPoolSlot(accounts, requirement) {
    const candidates = accounts.filter(
      (acc) => this.isStatusHealthy(acc) && accountCanSatisfyRequirement(acc, requirement)
    );
    if (candidates.length === 0) {
      return 0;
    }
    let shortest = Number.POSITIVE_INFINITY;
    for (const acc of candidates) {
      const wait = this.getMsUntilAccountSlot(acc.id);
      if (wait === 0) {
        return 0;
      }
      if (wait < shortest) {
        shortest = wait;
      }
    }
    return Number.isFinite(shortest) ? shortest : 0;
  }

  /**
   * @param {AccountState[]} accounts
   * @param {AccountSelectionRequirements} [requirement]
   * @returns {AccountState | null}
   */
  selectAccount(accounts, requirement) {
    const available = accounts.filter(
      (account) => this.isAvailable(account) && accountCanSatisfyRequirement(account, requirement)
    );
    if (available.length === 0) {
      return null;
    }
    switch (this.strategy) {
      case 'least-used':
        return this.leastUsed(available);
      case 'failover-only':
        return available[0];
      case 'round-robin':
      default:
        return this.roundRobin(available, accounts, requirement);
    }
  }

  /**
   * Успешный запрос (инвариант исходника): сброс ошибок/cooldown, счётчики +1.
   * @param {AccountState} account
   */
  markUsed(account) {
    account.lastUsedAt = new Date(this.now()).toISOString();
    account.queriestoday += 1;
    account.queriesTotalLifetime += 1;
    account.errorCount = 0;
    account.status = 'active';
    account.cooldownUntil = undefined;
    this.rateLimitStrikes.delete(account.id);
  }

  /**
   * @param {AccountState} account
   * @param {boolean} isRateLimit
   */
  markFailed(account, isRateLimit) {
    account.errorCount += 1;
    if (isRateLimit) {
      const strikes = (this.rateLimitStrikes.get(account.id) || 0) + 1;
      this.rateLimitStrikes.set(account.id, strikes);
      const cooldownMs = computeBackoffWithJitterMs(strikes - 1, {
        baseMs: RATE_LIMIT_COOLDOWN_BASE_MS,
        maxMs: RATE_LIMIT_COOLDOWN_MAX_MS,
        rng: this.rng,
      });
      account.status = 'rate_limited';
      account.cooldownUntil = new Date(this.now() + cooldownMs).toISOString();
      return;
    }
    if (account.errorCount >= 3) {
      account.status = 'error';
    }
  }

  /** @param {AccountState} account */
  markExpired(account) {
    account.status = 'expired';
  }

  /**
   * Предложение аккаунта-замены. Это ТОЛЬКО предложение: вызывающая сторона обязана принять
   * отдельное явное решение и не повторять побочные эффекты (см. AccountManager.suggestFailover).
   * @param {AccountState[]} accounts
   * @param {string} excludeId
   * @param {AccountSelectionRequirements} [requirement]
   * @returns {AccountState | null}
   */
  getFailoverAccount(accounts, excludeId, requirement) {
    const available = accounts.filter(
      (account) =>
        account.id !== excludeId && this.isAvailable(account) && accountCanSatisfyRequirement(account, requirement)
    );
    if (available.length === 0) {
      return null;
    }
    return [...available].sort((left, right) => left.queriestoday - right.queriestoday)[0];
  }

  /** @param {AccountState[]} accounts */
  resetDailyCounts(accounts) {
    for (const account of accounts) {
      account.queriestoday = 0;
      if (account.status === 'rate_limited') {
        account.status = 'active';
        account.cooldownUntil = undefined;
      }
      this.rateLimitStrikes.delete(account.id);
    }
  }

  /**
   * @param {AccountState} account
   * @returns {boolean}
   */
  isStatusHealthy(account) {
    if (account.credentialState && account.credentialState !== 'ok') {
      return false;
    }
    if (account.status === 'disabled' || account.status === 'expired' || account.status === 'error') {
      return false;
    }
    if (account.status === 'rate_limited' && account.cooldownUntil) {
      if (new Date(account.cooldownUntil).getTime() > this.now()) {
        return false;
      }
      account.status = 'active';
      account.cooldownUntil = undefined;
    }
    return true;
  }

  /** @param {AccountState} account */
  isAvailable(account) {
    return this.isStatusHealthy(account) && this.canSendRequest(account.id);
  }

  /**
   * @param {AccountState[]} available
   * @param {AccountState[]} allAccounts
   * @param {AccountSelectionRequirements} [requirement]
   * @returns {AccountState}
   */
  roundRobin(available, allAccounts, requirement) {
    this.lastUsedIndex = (this.lastUsedIndex + 1) % allAccounts.length;
    for (let index = 0; index < allAccounts.length; index += 1) {
      const candidateIndex = (this.lastUsedIndex + index) % allAccounts.length;
      const account = allAccounts[candidateIndex];
      if (this.isAvailable(account) && accountCanSatisfyRequirement(account, requirement)) {
        this.lastUsedIndex = candidateIndex;
        return account;
      }
    }
    return available[0];
  }

  /**
   * @param {AccountState[]} available
   * @returns {AccountState}
   */
  leastUsed(available) {
    return [...available].sort((left, right) => left.queriestoday - right.queriestoday)[0];
  }
}
