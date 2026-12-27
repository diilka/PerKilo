import { createSafeErrorPayload, sanitizeErrorMessage } from '@perkilo/protocol';

/** @typedef {import('@perkilo/protocol').ErrorCode} ErrorCode */

export const KEYCHAIN_ERROR_CODES = Object.freeze({
  ERR_KEYCHAIN_UNAVAILABLE: /** @type {ErrorCode} */ ('ERR_KEYCHAIN_UNAVAILABLE'),
  ERR_KEYCHAIN_LOCKED: /** @type {ErrorCode} */ ('ERR_KEYCHAIN_LOCKED'),
  ERR_INVALID_SECRET_INPUT: 'ERR_INVALID_SECRET_INPUT',
  ERR_SESSION_LEASE_CONSUMED: 'ERR_SESSION_LEASE_CONSUMED',
});

export class KeychainError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ retriable?: boolean, cause?: unknown }} [options]
   */
  constructor(code, message, options = {}) {
    super(sanitizeErrorMessage(message));
    this.name = 'KeychainError';
    this.code = code;
    this.retriable = options.retriable ?? (code === KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_LOCKED);
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }

  /**
   * @param {string} [requestId]
   */
  toSafePayload(requestId = 'keychain') {
    const protocolCode = /** @type {ErrorCode} */ (
      this.code === KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_LOCKED
        ? 'ERR_KEYCHAIN_LOCKED'
        : 'ERR_KEYCHAIN_UNAVAILABLE'
    );
    return createSafeErrorPayload({
      code: protocolCode,
      message: this.message,
      retriable: this.retriable,
      requestId,
    });
  }
}
