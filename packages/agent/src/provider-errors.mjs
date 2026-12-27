import {
  containsSecretLeak,
  createSafeErrorPayload,
  redactSecrets,
} from '@perkilo/protocol';

const PROVIDER_KIND_TO_ERROR = Object.freeze({
  AUTH_EXPIRED: { code: 'ERR_AUTH_REQUIRED', retriable: false, fallback: 'Provider authentication expired or missing.' },
  ERR_AUTH_REQUIRED: { code: 'ERR_AUTH_REQUIRED', retriable: false, fallback: 'Provider authentication required.' },
  ERR_AUTH_FAILED: { code: 'ERR_AUTH_FAILED', retriable: false, fallback: 'Provider authentication failed.' },
  RATE_LIMIT: { code: 'ERR_INTERNAL', retriable: true, fallback: 'Provider rate limit exceeded.' },
  TIMEOUT: { code: 'ERR_INTERNAL', retriable: true, fallback: 'Provider request timed out.' },
  STREAM_INVALID: { code: 'ERR_INTERNAL', retriable: true, fallback: 'Provider stream terminated unexpectedly.' },
  POLICY_BLOCKED: { code: 'ERR_PERMISSION_DENIED', retriable: false, fallback: 'Action blocked by policy.' },
  ERR_PERMISSION_DENIED: { code: 'ERR_PERMISSION_DENIED', retriable: false, fallback: 'Permission denied.' },
  ERR_KEYCHAIN_LOCKED: { code: 'ERR_KEYCHAIN_LOCKED', retriable: true, fallback: 'macOS Keychain is locked.' },
  ERR_KEYCHAIN_UNAVAILABLE: { code: 'ERR_KEYCHAIN_UNAVAILABLE', retriable: false, fallback: 'macOS Keychain is unavailable.' },
  ERR_PROJECT_CHANGED: { code: 'ERR_PROJECT_CHANGED', retriable: false, fallback: 'Active project changed; operation invalidated.' },
  ERR_CANCELLED: { code: 'ERR_CANCELLED', retriable: false, fallback: 'Operation cancelled.' },
  ABORTED: { code: 'ERR_CANCELLED', retriable: false, fallback: 'Operation cancelled.' },
  aborted: { code: 'ERR_CANCELLED', retriable: false, fallback: 'Operation cancelled.' },
});

/**
 * Produces a redacted, leak-free log line.
 * @param {string} line
 * @returns {string}
 */
export function safeLogLine(line) {
  const redacted = redactSecrets(String(line ?? ''));
  if (containsSecretLeak(redacted)) {
    return '[REDACTED_LOG_LINE]';
  }
  return redacted;
}

/**
 * Maps any provider, keychain, broker, or runtime error into a protocol-safe ErrorPayload.
 * Guarantees no tokens, cookies, or credential strings leak into logs or UI.
 *
 * @param {unknown} err
 * @param {string} requestId
 * @returns {import('@perkilo/protocol').ErrorPayload}
 */
export function mapProviderError(err, requestId = 'unknown') {
  const safeRequestId = typeof requestId === 'string' && /^[A-Za-z0-9._:-]+$/.test(requestId)
    ? requestId
    : 'unknown';

  const errObj = /** @type {Record<string, unknown> | null} */ (
    err && typeof err === 'object' ? err : null
  );
  const rawCode = typeof errObj?.code === 'string'
    ? errObj.code
    : typeof errObj?.kind === 'string'
      ? errObj.kind
      : '';

  const mapped = PROVIDER_KIND_TO_ERROR[/** @type {keyof typeof PROVIDER_KIND_TO_ERROR} */ (rawCode)] ?? {
    code: 'ERR_INTERNAL',
    retriable: Boolean(errObj?.retriable),
    fallback: 'Provider or agent execution failed.',
  };

  const rawMessage = err instanceof Error
    ? err.message
    : typeof errObj?.message === 'string'
      ? errObj.message
      : String(err ?? mapped.fallback);

  let redacted = redactSecrets(rawMessage).trim();
  if (!redacted || containsSecretLeak(redacted)) {
    redacted = mapped.fallback;
  }

  return createSafeErrorPayload({
    code: /** @type {import('@perkilo/protocol').ErrorCode} */ (mapped.code),
    message: redacted,
    retriable: typeof errObj?.retriable === 'boolean' ? errObj.retriable : mapped.retriable,
    requestId: safeRequestId,
  });
}
