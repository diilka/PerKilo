import { createSafeErrorPayload, redactSecrets } from '@perkilo/protocol';

export class ProcessBrokerError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ retriable?: boolean, requestId?: string, details?: Record<string, unknown>, cause?: unknown }} [options]
   */
  constructor(code, message, options = {}) {
    const safeMessage = redactSecrets(String(message || 'Process error'));
    super(safeMessage);
    this.name = 'ProcessBrokerError';
    this.code = code;
    this.retriable = Boolean(options.retriable);
    this.requestId = options.requestId;
    this.details = options.details;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }

  toSafePayload() {
    return createSafeErrorPayload({
      code: /** @type {import('@perkilo/protocol').ErrorCode} */ (this.code),
      message: this.message,
      retriable: this.retriable,
      requestId: this.requestId ?? 'unknown',
    });
  }
}
