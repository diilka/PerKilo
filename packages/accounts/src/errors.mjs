import { createSafeErrorPayload, sanitizeErrorMessage } from '@perkilo/protocol';

export const ACCOUNT_ERROR_CODES = Object.freeze({
  ERR_ACCOUNT_INVALID_INPUT: 'ERR_ACCOUNT_INVALID_INPUT',
  ERR_ACCOUNT_DUPLICATE: 'ERR_ACCOUNT_DUPLICATE',
  ERR_ACCOUNT_NOT_FOUND: 'ERR_ACCOUNT_NOT_FOUND',
  ERR_CONFIRMATION_REQUIRED: 'ERR_CONFIRMATION_REQUIRED',
  ERR_ACCOUNT_CREDENTIALS_UNAVAILABLE: 'ERR_ACCOUNT_CREDENTIALS_UNAVAILABLE',
  ERR_LOGIN_METHOD_FORBIDDEN: 'ERR_LOGIN_METHOD_FORBIDDEN',
  ERR_LOGIN_CANCELLED: 'ERR_LOGIN_CANCELLED',
  ERR_IMPORT_FAILED: 'ERR_IMPORT_FAILED',
});

/** @type {Record<string, 'ERR_MALFORMED_MESSAGE' | 'ERR_PERMISSION_DENIED' | 'ERR_AUTH_REQUIRED' | 'ERR_CANCELLED' | 'ERR_INTERNAL'>} */
const PROTOCOL_CODE = {
  ERR_ACCOUNT_INVALID_INPUT: 'ERR_MALFORMED_MESSAGE',
  ERR_ACCOUNT_DUPLICATE: 'ERR_PERMISSION_DENIED',
  ERR_ACCOUNT_NOT_FOUND: 'ERR_PERMISSION_DENIED',
  ERR_CONFIRMATION_REQUIRED: 'ERR_PERMISSION_DENIED',
  ERR_ACCOUNT_CREDENTIALS_UNAVAILABLE: 'ERR_AUTH_REQUIRED',
  ERR_LOGIN_METHOD_FORBIDDEN: 'ERR_PERMISSION_DENIED',
  ERR_LOGIN_CANCELLED: 'ERR_CANCELLED',
  ERR_IMPORT_FAILED: 'ERR_INTERNAL',
};

export class AccountError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ cause?: unknown, details?: Record<string, unknown> }} [options]
   */
  constructor(code, message, options = {}) {
    super(sanitizeErrorMessage(message));
    this.name = 'AccountError';
    this.code = code;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
    if (options.details !== undefined) {
      this.details = options.details;
    }
  }
}

/**
 * Преобразует любую ошибку в безопасный ErrorPayload (без токенов/cookie).
 * @param {unknown} err
 * @param {string} requestId
 */
export function toSafeAccountError(err, requestId) {
  const e = /** @type {{ code?: unknown, message?: unknown, retriable?: unknown } | null} */ (
    err && typeof err === 'object' ? err : null
  );
  const code = typeof e?.code === 'string' ? e.code : '';
  const message = typeof e?.message === 'string' ? e.message : 'Account operation failed';
  if (code === 'ERR_KEYCHAIN_LOCKED' || code === 'ERR_KEYCHAIN_UNAVAILABLE') {
    return createSafeErrorPayload({
      code,
      message,
      retriable: code === 'ERR_KEYCHAIN_LOCKED',
      requestId,
    });
  }
  return createSafeErrorPayload({
    code: PROTOCOL_CODE[code] ?? 'ERR_INTERNAL',
    message,
    retriable: false,
    requestId,
    details: code || undefined,
  });
}
