import { redactSecrets } from '@perkilo/protocol';

const SECRET_KEY_PATTERN = /^(sessiontoken|csrftoken|fullcookies|cookie|cookies|authorization|apikey|api_key|password|secret|token|access_token|refresh_token)$/i;
const MAX_PARAM_CHARS = 4000;

/**
 * Checks whether an object recursively contains any secret field names.
 * @param {unknown} obj
 * @returns {boolean}
 */
export function hasSecretFieldName(obj) {
  if (!obj || typeof obj !== 'object') return false;
  for (const [key, value] of Object.entries(obj)) {
    if (SECRET_KEY_PATTERN.test(key)) {
      return true;
    }
    if (value && typeof value === 'object' && hasSecretFieldName(value)) {
      return true;
    }
  }
  return false;
}

/**
 * Recursively scrubs secrets from arbitrary JSON-serializable values.
 *
 * @template T
 * @param {T} value
 * @param {string} [keyName]
 * @returns {T}
 */
export function scrubDeep(value, keyName) {
  if (keyName && SECRET_KEY_PATTERN.test(keyName)) {
    return /** @type {T} */ ('[REDACTED]');
  }
  if (typeof value === 'string') {
    return /** @type {T} */ (redactSecrets(value));
  }
  if (Array.isArray(value)) {
    return /** @type {T} */ (value.map((item) => scrubDeep(item)));
  }
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') {
        continue;
      }
      out[k] = scrubDeep(v, k);
    }
    return /** @type {T} */ (out);
  }
  return value;
}

/**
 * Redacts a journal event, including truncating oversized tool_start params safely.
 *
 * @param {Record<string, unknown>} event
 * @returns {Record<string, unknown>}
 */
export function redactJournalEvent(event) {
  const scrubbed = scrubDeep(event);
  if (scrubbed && scrubbed.type === 'tool_start' && scrubbed.params && typeof scrubbed.params === 'object') {
    /** @type {Record<string, unknown>} */
    const nextParams = {};
    for (const [k, v] of Object.entries(/** @type {Record<string, unknown>} */ (scrubbed.params))) {
      if (typeof v === 'string' && v.length > MAX_PARAM_CHARS) {
        nextParams[k] = `${v.slice(0, MAX_PARAM_CHARS)}… [${v.length} chars]`;
      } else {
        nextParams[k] = v;
      }
    }
    scrubbed.params = nextParams;
  }
  return scrubbed;
}
