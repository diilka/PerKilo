import { redactSecrets } from '@perkilo/protocol';

export const REMOTE_ERROR_CODES = Object.freeze({
  ERR_REMOTE_INVALID_ENDPOINT: 'ERR_REMOTE_INVALID_ENDPOINT',
  ERR_REMOTE_AUTH_FAILED: 'ERR_REMOTE_AUTH_FAILED',
  ERR_REMOTE_UNTRUSTED_NODE: 'ERR_REMOTE_UNTRUSTED_NODE',
  ERR_REMOTE_NODE_IDENTITY_MISMATCH: 'ERR_REMOTE_NODE_IDENTITY_MISMATCH',
  ERR_REMOTE_INCOMPATIBLE_VERSION: 'ERR_REMOTE_INCOMPATIBLE_VERSION',
  ERR_REMOTE_SECURITY_VIOLATION: 'ERR_REMOTE_SECURITY_VIOLATION',
  ERR_REMOTE_TIMEOUT: 'ERR_REMOTE_TIMEOUT',
  ERR_REMOTE_DISCONNECTED: 'ERR_REMOTE_DISCONNECTED',
  ERR_REMOTE_OPERATION_UNKNOWN: 'ERR_REMOTE_OPERATION_UNKNOWN',
  ERR_REMOTE_CANCEL_UNCONFIRMED: 'ERR_REMOTE_CANCEL_UNCONFIRMED',
  ERR_REMOTE_APPROVAL_INVALID: 'ERR_REMOTE_APPROVAL_INVALID',
  ERR_REMOTE_POLICY_DENIED: 'ERR_REMOTE_POLICY_DENIED',
  ERR_REMOTE_MESSAGE_TOO_LARGE: 'ERR_REMOTE_MESSAGE_TOO_LARGE',
  ERR_REMOTE_RPC: 'ERR_REMOTE_RPC',
});

export class RemoteError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ retriable?: boolean, cause?: unknown, outcome?: string, operationId?: string }} [options]
   */
  constructor(code, message, options = {}) {
    super(redactSecrets(String(message || 'Remote error')));
    this.name = 'RemoteError';
    this.code = code;
    this.retriable = Boolean(options.retriable);
    if (options.outcome !== undefined) {
      this.outcome = options.outcome;
    }
    if (options.operationId !== undefined) {
      this.operationId = options.operationId;
    }
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export class RemoteSecurityViolationError extends RemoteError {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(REMOTE_ERROR_CODES.ERR_REMOTE_SECURITY_VIOLATION, message, { retriable: false });
    this.name = 'RemoteSecurityViolationError';
  }
}

export class RemoteOperationUnknownError extends RemoteError {
  /**
   * @param {string} operationId
   * @param {string} operation
   * @param {string} reason
   */
  constructor(operationId, operation, reason) {
    super(
      REMOTE_ERROR_CODES.ERR_REMOTE_OPERATION_UNKNOWN,
      `Remote operation "${operation}" (${operationId}) ended with unknown outcome: ${reason}`,
      { retriable: false, outcome: 'unknown', operationId }
    );
    this.name = 'RemoteOperationUnknownError';
    this.operation = operation;
  }
}
