import { createHash } from 'node:crypto';
import { REMOTE_ERROR_CODES, RemoteError } from './errors.mjs';
import { validateRemoteEndpoint } from './validation.mjs';

const REMOTE_TOKEN_KEY_PREFIX = 'perkilo.remote.token.v1.';

/**
 * Computes a deterministic Keychain account key bound to the normalized endpoint (and optional nodeId).
 * @param {string} endpoint
 * @param {string} [nodeId]
 * @returns {string}
 */
export function remoteTokenKey(endpoint, nodeId = '') {
  const normalized = validateRemoteEndpoint(endpoint).normalized;
  const digest = createHash('sha256').update(JSON.stringify([normalized, nodeId || ''])).digest('hex');
  return `${REMOTE_TOKEN_KEY_PREFIX}${digest}`;
}

/**
 * Keychain-backed remote bearer token store (ADR-0002, fail-closed, no plaintext fallback).
 * Stores bearer tokens exclusively via `@perkilo/secrets` (`KeychainSecretStore` / `SessionLease`).
 */
export class RemoteCredentialsStore {
  /**
   * @param {import('@perkilo/secrets').KeychainSecretStore} secretStore
   */
  constructor(secretStore) {
    if (
      !secretStore ||
      typeof secretStore.getSecretLease !== 'function' ||
      typeof secretStore.setSecret !== 'function' ||
      typeof secretStore.deleteSecret !== 'function'
    ) {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_AUTH_FAILED,
        'RemoteCredentialsStore requires a KeychainSecretStore instance.'
      );
    }
    this.secretStore = secretStore;
  }

  /**
   * Stores a bearer token for an endpoint in OS Keychain.
   * @param {string} endpoint
   * @param {string} token
   * @param {string} [nodeId]
   * @returns {Promise<void>}
   */
  async setToken(endpoint, token, nodeId = '') {
    if (typeof token !== 'string' || token.trim().length < 8) {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_AUTH_FAILED,
        'Remote bearer token must be a string of at least 8 characters.'
      );
    }
    const key = remoteTokenKey(endpoint, nodeId);
    await this.secretStore.setSecret(key, token.trim());
  }

  /**
   * Reads a single-use SessionLease for the stored bearer token.
   * @param {string} endpoint
   * @param {string} [nodeId]
   * @returns {Promise<import('@perkilo/secrets').SessionLease | null>}
   */
  async getTokenLease(endpoint, nodeId = '') {
    const key = remoteTokenKey(endpoint, nodeId);
    return this.secretStore.getSecretLease(key);
  }

  /**
   * Checks whether a token exists without exposing its value.
   * @param {string} endpoint
   * @param {string} [nodeId]
   * @returns {Promise<boolean>}
   */
  async hasToken(endpoint, nodeId = '') {
    const lease = await this.getTokenLease(endpoint, nodeId);
    if (!lease) return false;
    lease.dispose();
    return true;
  }

  /**
   * Deletes the stored bearer token for an endpoint.
   * @param {string} endpoint
   * @param {string} [nodeId]
   * @returns {Promise<boolean>}
   */
  async deleteToken(endpoint, nodeId = '') {
    const key = remoteTokenKey(endpoint, nodeId);
    return this.secretStore.deleteSecret(key);
  }
}
