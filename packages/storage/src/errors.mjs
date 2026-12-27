import { sanitizeErrorMessage } from '@perkilo/protocol';

export const STORAGE_ERROR_CODES = Object.freeze({
  ERR_CORRUPTED_DATA: 'ERR_CORRUPTED_DATA',
  ERR_UNSUPPORTED_SCHEMA_VERSION: 'ERR_UNSUPPORTED_SCHEMA_VERSION',
  ERR_MIGRATION_FAILED: 'ERR_MIGRATION_FAILED',
  ERR_CONFIRMATION_REQUIRED: 'ERR_CONFIRMATION_REQUIRED',
  ERR_SECRET_FIELD_FORBIDDEN: 'ERR_SECRET_FIELD_FORBIDDEN',
  ERR_IO_FAILED: 'ERR_IO_FAILED',
  ERR_INVALID_ARGUMENT: 'ERR_INVALID_ARGUMENT',
});

export class StorageError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ cause?: unknown, quarantinedPath?: string, details?: Record<string, unknown> }} [options]
   */
  constructor(code, message, options = {}) {
    super(sanitizeErrorMessage(message));
    this.name = 'StorageError';
    this.code = code;
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
    if (options.quarantinedPath !== undefined) {
      this.quarantinedPath = options.quarantinedPath;
    }
    if (options.details !== undefined) {
      this.details = options.details;
    }
  }
}
