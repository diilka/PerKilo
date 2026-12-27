import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { MCP_ERROR_CODES, McpError } from './errors.mjs';

const CREDENTIAL_KEY_PREFIX = 'perkilo.mcp.v1.';

/**
 * Computes a configuration-bound key so changing command/url/args invalidates old bindings.
 * @param {string} file
 * @param {string} name
 * @param {unknown} spec
 * @param {string} variable
 * @returns {string}
 */
export function mcpCredentialKey(file, name, spec, variable) {
  const hash = createHash('sha256')
    .update(JSON.stringify([path.resolve(file), name, spec]))
    .digest('hex');
  return `${CREDENTIAL_KEY_PREFIX}${hash}.${variable}`;
}

/**
 * Reads the raw server spec from a JSON config file without expanding secrets.
 * @param {string} file
 * @param {string} name
 * @returns {unknown}
 */
export function readMcpCredentialSpec(file, name) {
  try {
    const raw = fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '');
    const root = JSON.parse(raw);
    if (root && typeof root === 'object' && !Array.isArray(root)) {
      if (root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)) {
        return root.mcpServers[name];
      }
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Keychain-backed MCP credential store (ADR-0002, fail-closed, no plaintext fallback).
 * Stores opaque per-configuration secret bindings via `@perkilo/secrets` (`KeychainSecretStore`)
 * and keeps only `${ENV_VAR}` placeholders in JSON config files.
 */
export class McpCredentialStore {
  /**
   * @param {import('@perkilo/secrets').KeychainSecretStore} secretStore
   */
  constructor(secretStore) {
    if (!secretStore || typeof secretStore.getSecretLease !== 'function' || typeof secretStore.setSecret !== 'function') {
      throw new McpError(
        MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID,
        'McpCredentialStore requires a KeychainSecretStore instance.'
      );
    }
    this.secretStore = secretStore;
    /** @type {Map<string, Record<string, string>>} */
    this.values = new Map();
    /** @type {Map<string, string>} */
    this.specs = new Map();
  }

  /**
   * @param {string} file
   * @param {string} name
   * @returns {string}
   */
  #cacheKey(file, name) {
    return JSON.stringify([path.resolve(file), name]);
  }

  /**
   * @param {string} file
   * @param {string} name
   * @returns {string}
   */
  #manifestKey(file, name) {
    const digest = createHash('sha256').update(this.#cacheKey(file, name)).digest('hex');
    return `perkilo.mcp.bindings.${digest}`;
  }

  /**
   * @param {string} key
   * @returns {Promise<string | undefined>}
   */
  async #readSecretString(key) {
    const lease = await this.secretStore.getSecretLease(key);
    if (!lease) return undefined;
    return lease.use((buf) => (Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf)));
  }

  /**
   * @param {string} file
   * @param {string} name
   * @returns {Promise<string[]>}
   */
  async #storedKeys(file, name) {
    const raw = await this.#readSecretString(this.#manifestKey(file, name));
    if (!raw) return [];
    let keys;
    try {
      keys = JSON.parse(raw);
    } catch {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'Invalid MCP credential binding manifest.');
    }
    if (!Array.isArray(keys) || !keys.every((k) => typeof k === 'string' && k.startsWith(CREDENTIAL_KEY_PREFIX))) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'Invalid MCP credential binding manifest.');
    }
    return keys;
  }

  /**
   * Restores bound secret variables from Keychain into the runtime cache for one server.
   * @param {string} file
   * @param {string} name
   * @param {string[]} variables
   */
  async restore(file, name, variables) {
    const key = this.#cacheKey(file, name);
    this.values.delete(key);
    this.specs.delete(key);
    const spec = readMcpCredentialSpec(file, name);
    if (!spec) return;
    /** @type {Record<string, string>} */
    const env = {};
    for (const variable of variables) {
      const value = await this.#readSecretString(mcpCredentialKey(file, name, spec, variable));
      if (value) {
        env[variable] = value;
      }
    }
    this.values.set(key, env);
    this.specs.set(key, JSON.stringify(spec));
  }

  /**
   * Saves secret variables in Keychain bound to the exact current server spec.
   * @param {string} file
   * @param {string} name
   * @param {Record<string, string>} secrets
   */
  async save(file, name, secrets) {
    const spec = readMcpCredentialSpec(file, name);
    if (!spec) {
      throw new McpError(
        MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID,
        'Cannot save MCP credentials without a saved server configuration.'
      );
    }
    const entries = Object.entries(secrets);
    for (const [variable] of entries) {
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(variable)) {
        throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'Invalid credential variable name.');
      }
    }

    const manifest = this.#manifestKey(file, name);
    const previousManifest = await this.#readSecretString(manifest);
    const existingKeys = await this.#storedKeys(file, name);
    /** @type {Map<string, string | undefined>} */
    const previousValues = new Map();
    for (const k of existingKeys) {
      previousValues.set(k, await this.#readSecretString(k));
    }
    /** @type {Set<string>} */
    const newKeys = new Set();
    for (const [variable] of entries) {
      const k = mcpCredentialKey(file, name, spec, variable);
      newKeys.add(k);
      if (!previousValues.has(k)) {
        previousValues.set(k, await this.#readSecretString(k));
      }
    }

    try {
      const allKeys = [...new Set([...existingKeys, ...previousValues.keys()])];
      if (allKeys.length > 0) {
        await this.secretStore.setSecret(manifest, JSON.stringify(allKeys));
      }
      for (const k of existingKeys) {
        if (!newKeys.has(k)) {
          await this.secretStore.deleteSecret(k);
        }
      }
      for (const [variable, value] of entries) {
        await this.secretStore.setSecret(mcpCredentialKey(file, name, spec, variable), value);
      }
      if (newKeys.size > 0) {
        await this.secretStore.setSecret(manifest, JSON.stringify([...newKeys]));
      } else {
        await this.secretStore.deleteSecret(manifest);
      }
    } catch {
      for (const [k, prevVal] of previousValues) {
        if (prevVal === undefined) {
          await this.secretStore.deleteSecret(k).catch(() => undefined);
        } else {
          await this.secretStore.setSecret(k, prevVal).catch(() => undefined);
        }
      }
      if (previousManifest === undefined) {
        await this.secretStore.deleteSecret(manifest).catch(() => undefined);
      } else {
        await this.secretStore.setSecret(manifest, previousManifest).catch(() => undefined);
      }
      throw new McpError(
        MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED,
        'Could not save MCP credentials securely in Keychain.'
      );
    }

    await this.restore(file, name, Object.keys(secrets));
  }

  /**
   * Returns cached env for the exact parsed spec snapshot (empty if spec changed).
   * @param {string} file
   * @param {string} name
   * @param {unknown} [spec]
   * @returns {Record<string, string>}
   */
  env(file, name, spec = readMcpCredentialSpec(file, name)) {
    const key = this.#cacheKey(file, name);
    if (!spec || this.specs.get(key) !== JSON.stringify(spec)) {
      return {};
    }
    return { ...this.values.get(key) };
  }

  /**
   * Removes all Keychain credentials bound to `(file, name)`.
   * @param {string} file
   * @param {string} name
   * @param {string[]} [variables]
   */
  async remove(file, name, variables = []) {
    const cacheKey = this.#cacheKey(file, name);
    this.values.delete(cacheKey);
    this.specs.delete(cacheKey);
    const spec = readMcpCredentialSpec(file, name);
    const keys = new Set(await this.#storedKeys(file, name).catch(() => []));
    if (spec) {
      for (const variable of variables) {
        keys.add(mcpCredentialKey(file, name, spec, variable));
      }
    }
    for (const k of keys) {
      await this.secretStore.deleteSecret(k).catch(() => undefined);
    }
    await this.secretStore.deleteSecret(this.#manifestKey(file, name)).catch(() => undefined);
  }
}
