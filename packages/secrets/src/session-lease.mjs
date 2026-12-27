import { KEYCHAIN_ERROR_CODES, KeychainError } from './errors.mjs';

const INSPECT_SYMBOL = Symbol.for('nodejs.util.inspect.custom');

/**
 * Zeroes out Buffer/Uint8Array instances and clears string properties on a secret object.
 * @param {unknown} target
 */
export function zeroOutSecretContainer(target) {
  if (!target) return;
  if (Buffer.isBuffer(target) || target instanceof Uint8Array) {
    target.fill(0);
    return;
  }
  if (typeof target === 'object') {
    const obj = /** @type {Record<string, unknown>} */ (target);
    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (Buffer.isBuffer(val) || val instanceof Uint8Array) {
        val.fill(0);
      } else if (typeof val === 'string') {
        obj[key] = '';
      } else if (val && typeof val === 'object') {
        zeroOutSecretContainer(val);
      }
      delete obj[key];
    }
  }
}

/**
 * Single-use secret wrapper (ADR-0002).
 * After `use(consumer)` or `dispose()`, internal buffers and fields are zeroed/cleared.
 */
export class SessionLease {
  /** @type {Record<string, unknown> | Buffer | null} */
  #secret;

  /**
   * @param {Record<string, unknown> | Buffer | string} secret
   */
  constructor(secret) {
    if (typeof secret === 'string') {
      this.#secret = Buffer.from(secret, 'utf8');
    } else if (Buffer.isBuffer(secret)) {
      this.#secret = Buffer.from(secret);
    } else if (secret && typeof secret === 'object' && !Array.isArray(secret)) {
      /** @type {Record<string, unknown>} */
      const copy = {};
      for (const [k, v] of Object.entries(secret)) {
        if (Buffer.isBuffer(v)) {
          copy[k] = Buffer.from(v);
        } else {
          copy[k] = v;
        }
      }
      this.#secret = copy;
    } else {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_INVALID_SECRET_INPUT,
        'SessionLease requires a string, Buffer, or plain object'
      );
    }
  }

  get isAvailable() {
    return this.#secret !== null;
  }

  /**
   * Grants one-time access to the secret, then zeroes/clears it in `finally`.
   * @template T
   * @param {(secret: Record<string, unknown> | Buffer) => T | Promise<T>} consumer
   * @returns {Promise<T>}
   */
  async use(consumer) {
    if (typeof consumer !== 'function') {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_INVALID_SECRET_INPUT,
        'SessionLease.use requires a consumer function'
      );
    }
    if (!this.#secret) {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_SESSION_LEASE_CONSUMED,
        'SessionLease has already been consumed or disposed'
      );
    }
    const secret = this.#secret;
    this.#secret = null;
    try {
      return await consumer(secret);
    } finally {
      zeroOutSecretContainer(secret);
    }
  }

  dispose() {
    if (this.#secret) {
      zeroOutSecretContainer(this.#secret);
      this.#secret = null;
    }
  }

  toJSON() {
    return {
      kind: 'SessionLease',
      available: this.#secret !== null,
    };
  }

  [INSPECT_SYMBOL]() {
    return this.toJSON();
  }
}
