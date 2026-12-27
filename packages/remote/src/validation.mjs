import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import * as path from 'node:path';
import { containsSecretLeak } from '@perkilo/protocol';
import { REMOTE_ERROR_CODES, RemoteError, RemoteSecurityViolationError } from './errors.mjs';

export const REMOTE_PROTOCOL_VERSION = '1.0';
export const SUPPORTED_REMOTE_PROTOCOL_VERSIONS = Object.freeze(['1.0']);
export const DEFAULT_MAX_REMOTE_MESSAGE_BYTES = 8 * 1024 * 1024;

const FORBIDDEN_SECRET_KEYS = new Set([
  'sessiontoken',
  'csrftoken',
  'fullcookies',
  'cookie',
  'cookies',
  'perplexitycookie',
  'pplxcookie',
  'perplexitysession',
]);

const FORBIDDEN_SECRET_VALUE_RE =
  /(__Secure-next-auth\.session-token\s*=|next-auth\.csrf-token\s*=|pplx\.visitor-id\s*=)/i;

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/**
 * Enforces strict locality of Perplexity session credentials: cookies, CSRF tokens,
 * and Perplexity session secrets must never cross the remote transport in either direction.
 * Adapted from PerplexiCode-Kilo `src/core/remoteCore.ts` (`assertNoSessionSecretsOnWire`).
 *
 * @param {unknown} value
 * @param {string} [keyPath]
 */
export function assertNoSessionSecretsOnWire(value, keyPath = 'root') {
  if (value === null || value === undefined) return;
  if (typeof value === 'string') {
    if (FORBIDDEN_SECRET_VALUE_RE.test(value) || containsSecretLeak(value)) {
      throw new RemoteSecurityViolationError(
        `Blocked attempt to transmit Perplexity session or secret material in '${keyPath}'. Perplexity sessions must remain on the local client.`
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoSessionSecretsOnWire(value[i], `${keyPath}[${i}]`);
    }
    return;
  }
  if (typeof value === 'object') {
    const obj = /** @type {Record<string, unknown>} */ (value);
    for (const [k, v] of Object.entries(obj)) {
      const normalizedKey = k.replace(/[-_]/g, '').toLowerCase();
      if (FORBIDDEN_SECRET_KEYS.has(normalizedKey) && typeof v === 'string' && v.trim().length > 0) {
        throw new RemoteSecurityViolationError(
          `Blocked attempt to transmit credential field '${keyPath}.${k}' across remote transport. Perplexity sessions must remain on the local client.`
        );
      }
      assertNoSessionSecretsOnWire(v, `${keyPath}.${k}`);
    }
  }
}

/**
 * Constant-time token comparison over fixed-length SHA-256 digests so token length is not leaked.
 * Adapted from PerplexiCode-Kilo `src/core/remoteCore.ts` (`verifyBearerTokenConstantTime`).
 *
 * @param {string} expected
 * @param {string | undefined} candidate
 * @returns {boolean}
 */
export function verifyBearerTokenConstantTime(expected, candidate) {
  if (!expected || !candidate) return false;
  const a = createHash('sha256').update(expected, 'utf8').digest();
  const b = createHash('sha256').update(candidate, 'utf8').digest();
  return timingSafeEqual(a, b);
}

/**
 * @returns {string}
 */
export function generateServeToken() {
  return randomBytes(32).toString('hex');
}

/**
 * Validates and normalizes a remote core endpoint.
 * Allowed:
 *  - `unix:///abs/path/to/serve.sock` or `/abs/path/to/serve.sock`
 *  - `wss://<host>[:<port>][/<path>]`
 *  - `ws://127.0.0.1:...`, `ws://localhost:...`, `ws://[::1]:...` (loopback only)
 *
 * @param {string} rawEndpoint
 * @returns {{
 *   kind: 'unix' | 'ws' | 'wss',
 *   normalized: string,
 *   socketPath?: string,
 *   url?: URL,
 * }}
 */
export function validateRemoteEndpoint(rawEndpoint) {
  if (typeof rawEndpoint !== 'string') {
    throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT, 'Remote endpoint must be a string.');
  }
  if (/[\0\r\n\t]/.test(rawEndpoint)) {
    throw new RemoteError(
      REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT,
      'Remote endpoint contains forbidden control characters.'
    );
  }
  const trimmed = rawEndpoint.trim();
  if (!trimmed) {
    throw new RemoteError(
      REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT,
      'Remote endpoint is empty.'
    );
  }

  if (trimmed.startsWith('ws://') || trimmed.startsWith('wss://')) {
    let parsed;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT, `Invalid WebSocket URL: ${trimmed}`);
    }
    if (!parsed.hostname) {
      throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT, 'WebSocket URL must include a hostname.');
    }
    if (parsed.username || parsed.password) {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT,
        'Credentials in WebSocket URL are forbidden; use Keychain-stored bearer token.'
      );
    }
    const isTls = parsed.protocol === 'wss:';
    if (!isTls && !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT,
        `Insecure ws:// endpoint "${parsed.hostname}" is forbidden for non-loopback hosts; use wss://.`
      );
    }
    return {
      kind: isTls ? 'wss' : 'ws',
      normalized: parsed.toString(),
      url: parsed,
    };
  }

  if (trimmed.includes('://') && !trimmed.startsWith('unix://')) {
    throw new RemoteError(
      REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT,
      `Unsupported remote endpoint scheme in "${trimmed}". Use unix://, wss://, or loopback ws://.`
    );
  }

  const rawPath = trimmed.startsWith('unix://') ? trimmed.slice('unix://'.length) : trimmed;
  if (!rawPath || !path.isAbsolute(rawPath)) {
    throw new RemoteError(
      REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT,
      `Unix socket endpoint must be an absolute path: "${trimmed}".`
    );
  }
  const normalizedPath = path.resolve(rawPath);
  if (rawPath.split(/[\\/]/).includes('..')) {
    throw new RemoteError(
      REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT,
      `Unix socket endpoint must not contain ".." segments: "${trimmed}".`
    );
  }
  return {
    kind: 'unix',
    normalized: `unix://${normalizedPath}`,
    socketPath: normalizedPath,
  };
}

/**
 * Checks whether a remote node protocol version is compatible with this client.
 * @param {unknown} version
 * @returns {boolean}
 */
export function isProtocolVersionCompatible(version) {
  return typeof version === 'string' && SUPPORTED_REMOTE_PROTOCOL_VERSIONS.includes(version);
}
