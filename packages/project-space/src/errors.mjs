import { sanitizeErrorMessage } from '@perkilo/protocol';

/**
 * Safe error class for Project/Space operations; always redacts secrets from message/details.
 */
export class ProjectSpaceError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{
   *   cause?: unknown,
   *   unknownOutcome?: boolean,
   *   phase?: string,
   *   retriable?: boolean,
   *   details?: Record<string, unknown>,
   * }} [options]
   */
  constructor(code, message, options = {}) {
    super(sanitizeErrorMessage(message), options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'ProjectSpaceError';
    this.code = code;
    this.unknownOutcome = Boolean(options.unknownOutcome);
    this.phase = options.phase;
    this.retriable = Boolean(options.retriable);
    this.details = options.details;
  }
}
