/**
 * Разрешённые способы входа (P-002.1, STEP-002/STEP-014).
 *
 * Адаптация идей `src/providers/loginProvider.ts` (PerplexiCode-Kilo 4.5.2, MIT) с принципиальными
 * отличиями: исходный провайдер читает cookie из пользовательских профилей браузеров (в том числе
 * через расшифровку хранилищ браузера / puppeteer на реальном профиле). В PerKilo это ЗАПРЕЩЕНО.
 * Разрешено ровно два способа:
 *  1. `manual_entry` — пользователь сам вводит значения сессии;
 *  2. `isolated_session` — отдельное окно Electron с непостоянной (in-memory) partition,
 *     которое возвращает ТОЛЬКО значения сессионных cookie после входа пользователя.
 *
 * Статус live-gate STEP-002: `not_checked` — реальный вход подписочного аккаунта Perplexity
 * в этом проходе не выполнялся (ранее наблюдалось сообщение провайдера «браузер или приложение
 * небезопасны»). Mock-тесты не подменяют live-проверку.
 */

import { ACCOUNT_ERROR_CODES, AccountError } from './errors.mjs';

export const LOGIN_METHODS = Object.freeze({
  MANUAL_ENTRY: 'manual_entry',
  ISOLATED_SESSION: 'isolated_session',
});

/** Явный перечень запрещённых путей — используется тестом-страж и UI-подсказкой. */
export const FORBIDDEN_LOGIN_METHODS = Object.freeze([
  'browser_profile_cookies',
  'browser_storage_decrypt',
  'external_browser_profile',
  'keychain_browser_safe_storage',
]);

export const LIVE_GATE_STATUS = Object.freeze({
  status: 'not_checked',
  reason: 'Реальный подписочный вход Perplexity не выполнялся: live-проверка требует согласования с владельцем (STEP-002).',
});

/**
 * @typedef {{
 *   sessionToken: string,
 *   csrfToken?: string,
 *   fullCookies?: string
 * }} LoginResult
 */
/**
 * @typedef {{
 *   run: (options: { signal?: AbortSignal }) => Promise<LoginResult | { cancelled: true }>
 * }} IsolatedLoginPort
 */

export class LoginCoordinator {
  /**
   * @param {{
   *   accountManager: import('./account-manager.mjs').AccountManager,
   *   isolatedLoginPort?: IsolatedLoginPort
   * }} deps
   */
  constructor(deps) {
    this.accountManager = deps.accountManager;
    this.isolatedLoginPort = deps.isolatedLoginPort;
  }

  listMethods() {
    return {
      allowed: [
        {
          id: LOGIN_METHODS.MANUAL_ENTRY,
          available: true,
          description: 'Ручной ввод значений сессии. Значения сохраняются только в macOS Keychain.',
        },
        {
          id: LOGIN_METHODS.ISOLATED_SESSION,
          available: Boolean(this.isolatedLoginPort),
          description: 'Изолированное окно входа с временным хранилищем; профили браузеров не читаются.',
        },
      ],
      forbidden: [...FORBIDDEN_LOGIN_METHODS],
      liveGate: LIVE_GATE_STATUS,
    };
  }

  /**
   * @param {{
   *   method: string,
   *   alias?: string,
   *   color?: string,
   *   accountId?: string,
   *   credentials?: LoginResult,
   *   signal?: AbortSignal
   * }} input
   */
  async login(input) {
    const credentials = await this.acquireCredentials(input);
    if (input.accountId) {
      return this.accountManager.updateTokens(input.accountId, credentials);
    }
    return this.accountManager.addAccount({ ...credentials, alias: input.alias, color: input.color });
  }

  /**
   * @param {{ method: string, credentials?: LoginResult, signal?: AbortSignal }} input
   * @returns {Promise<LoginResult>}
   */
  async acquireCredentials(input) {
    if (input.method === LOGIN_METHODS.MANUAL_ENTRY) {
      if (!input.credentials) {
        throw new AccountError(ACCOUNT_ERROR_CODES.ERR_ACCOUNT_INVALID_INPUT, 'Manual entry requires credentials');
      }
      return input.credentials;
    }
    if (input.method === LOGIN_METHODS.ISOLATED_SESSION) {
      if (!this.isolatedLoginPort) {
        throw new AccountError(
          ACCOUNT_ERROR_CODES.ERR_LOGIN_METHOD_FORBIDDEN,
          'Isolated login window is not available in this build'
        );
      }
      const result = await this.isolatedLoginPort.run({ signal: input.signal });
      if ('cancelled' in result && result.cancelled) {
        throw new AccountError(ACCOUNT_ERROR_CODES.ERR_LOGIN_CANCELLED, 'Login was cancelled');
      }
      return /** @type {LoginResult} */ (result);
    }
    throw new AccountError(
      ACCOUNT_ERROR_CODES.ERR_LOGIN_METHOD_FORBIDDEN,
      'Login method is not allowed (only manual_entry and isolated_session are supported)'
    );
  }
}
