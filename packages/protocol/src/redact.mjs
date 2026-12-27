import { MAX_ERROR_MESSAGE_CHARS } from './constants.mjs';

const SECRET_PATTERNS = [
  /(__Secure-next-auth\.session-token=)([^\s;,'"\\]+)/gi,
  /(next-auth\.csrf-token=)([^\s;,'"\\]+)/gi,
  /(__Host-next-auth\.csrf-token=)([^\s;,'"\\]+)/gi,
  /(?<![A-Za-z0-9_"'])((?:authorization|cookie|set-cookie|x-api-key)\s*:\s*)([^\r\n;]+?)(?=$|[\r\n;])/gi,
  /(Bearer\s+)([A-Za-z0-9\-._~+/]+=*)/gi,
  /\b(?:pplx-[A-Za-z0-9_-]{12,}|sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
];

const SECRET_FIELD_NAMES = new Set([
  'sessiontoken',
  'csrftoken',
  'fullcookies',
  'cookie',
  'cookies',
  'authorization',
  'apikey',
  'secret',
  'password',
  'token',
  'access_token',
  'refresh_token',
]);

export function redactSecrets(input) {
  if (typeof input !== 'string') return '';
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (...args) => {
      // Only treat group 1 as a safe prefix when group 2 also captured the secret value.
      const hasTwoCaptureGroups = typeof args[2] === 'string' && typeof args[1] === 'string';
      if (hasTwoCaptureGroups) {
        return `${args[1]}[REDACTED]`;
      }
      return '[REDACTED]';
    });
  }
  return out;
}

export function containsSecretLeak(input) {
  if (typeof input !== 'string') return false;
  return SECRET_PATTERNS.some((pattern) => {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(input)) !== null) {
      const captured = String(match[2] ?? match[1] ?? match[0]).trim().replace(/^["']+|["',}]+$/g, '');
      if (!captured.startsWith('[REDACTED]')) {
        return true;
      }
      if (!pattern.global) break;
    }
    return false;
  });
}

export function hasSecretFieldName(obj) {
  if (!obj || typeof obj !== 'object') return false;
  for (const [key, value] of Object.entries(obj)) {
    if (SECRET_FIELD_NAMES.has(key.toLowerCase())) {
      return true;
    }
    if (value && typeof value === 'object' && hasSecretFieldName(value)) {
      return true;
    }
  }
  return false;
}

export function sanitizeErrorMessage(message) {
  const redacted = redactSecrets(String(message ?? 'Unknown error'))
    .replace(/[\r\n\0]+/g, ' ')
    .trim();
  if (redacted.length === 0) return 'Unknown error';
  if (redacted.length <= MAX_ERROR_MESSAGE_CHARS) return redacted;
  return `${redacted.slice(0, MAX_ERROR_MESSAGE_CHARS - 3)}...`;
}

export function createSafeErrorPayload({ code, message, retriable, requestId, details }) {
  return {
    code,
    message: sanitizeErrorMessage(message),
    retriable: Boolean(retriable),
    requestId,
    ...(details !== undefined ? { details: sanitizeErrorMessage(String(details)) } : {}),
  };
}
