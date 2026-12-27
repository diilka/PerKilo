import { sanitizeErrorMessage } from '@perkilo/protocol';

export const MCP_ERROR_CODES = Object.freeze({
  ERR_MCP_UNTRUSTED_WORKSPACE: 'ERR_MCP_UNTRUSTED_WORKSPACE',
  ERR_MCP_PERMISSION_DENIED: 'ERR_MCP_PERMISSION_DENIED',
  ERR_MCP_TRANSPORT_INVALID: 'ERR_MCP_TRANSPORT_INVALID',
  ERR_MCP_TIMEOUT: 'ERR_MCP_TIMEOUT',
  ERR_MCP_CANCELLED: 'ERR_MCP_CANCELLED',
  ERR_MCP_RESPONSE_TOO_LARGE: 'ERR_MCP_RESPONSE_TOO_LARGE',
  ERR_MCP_MALFORMED_MESSAGE: 'ERR_MCP_MALFORMED_MESSAGE',
  ERR_MCP_OAUTH_FAILED: 'ERR_MCP_OAUTH_FAILED',
  ERR_MCP_CONFIG_INVALID: 'ERR_MCP_CONFIG_INVALID',
  ERR_MCP_SERVER_NOT_FOUND: 'ERR_MCP_SERVER_NOT_FOUND',
  ERR_MCP_CONNECTION_FAILED: 'ERR_MCP_CONNECTION_FAILED',
});

export class McpError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ retriable?: boolean, httpStatus?: number }} [options]
   */
  constructor(code, message, options = {}) {
    super(sanitizeErrorMessage(message));
    this.name = 'McpError';
    this.code = code;
    this.retriable = Boolean(options.retriable);
    if (options.httpStatus !== undefined) {
      this.httpStatus = options.httpStatus;
    }
  }
}
