import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { KEYCHAIN_ERROR_CODES, KeychainError } from './errors.mjs';
import { SessionLease, zeroOutSecretContainer } from './session-lease.mjs';

export const DEFAULT_SERVICE_PREFIX = 'ai.perkilo.desktop';
const SECURITY_BIN = '/usr/bin/security';

/**
 * Escapes an argument for `/usr/bin/security -i` interactive stdin commands.
 * Rejects control characters (CR/LF/NUL) to prevent command injection.
 * @param {string} value
 * @returns {string}
 */
function quoteInteractiveArg(value) {
  if (/[\r\n\0]/.test(value)) {
    throw new KeychainError(
      KEYCHAIN_ERROR_CODES.ERR_INVALID_SECRET_INPUT,
      'Keychain identifier contains forbidden control characters'
    );
  }
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

/**
 * Runs `/usr/bin/security` and captures stdout/stderr/exitCode.
 * @param {string[]} args
 * @param {Buffer | null} [stdinData]
 * @returns {Promise<{ code: number | null, stdout: Buffer, stderr: string }>}
 */
function execSecurity(args, stdinData = null) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(SECURITY_BIN, args, {
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (err) {
      reject(err);
      return;
    }

    /** @type {Buffer[]} */
    const stdoutChunks = [];
    /** @type {Buffer[]} */
    const stderrChunks = [];

    child.stdout.on('data', (chunk) => stdoutChunks.push(Buffer.from(chunk)));
    child.stderr.on('data', (chunk) => stderrChunks.push(Buffer.from(chunk)));

    child.on('error', (err) => {
      reject(err);
    });

    child.on('close', (code) => {
      const stdout = Buffer.concat(stdoutChunks);
      const stderr = Buffer.concat(stderrChunks).toString('utf8').trim();
      for (const c of stdoutChunks) c.fill(0);
      for (const c of stderrChunks) c.fill(0);
      resolve({ code, stdout, stderr });
    });

    if (stdinData) {
      child.stdin.write(stdinData, () => {
        zeroOutSecretContainer(stdinData);
        child.stdin.end();
      });
    } else {
      child.stdin.end();
    }
  });
}

/**
 * Maps `/usr/bin/security` failure codes and stderr to explicit KeychainError.
 * @param {number | null} code
 * @param {string} stderr
 * @param {string} operation
 * @returns {KeychainError}
 */
function mapSecurityError(code, stderr, operation) {
  const lower = stderr.toLowerCase();
  // 36 = errSecInteractionNotAllowed, 128 = user cancelled auth prompt
  if (
    code === 36 ||
    code === 128 ||
    lower.includes('interaction is not allowed') ||
    lower.includes('keychain is locked') ||
    lower.includes('errsecauthfailed') ||
    lower.includes('user canceled')
  ) {
    return new KeychainError(
      KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_LOCKED,
      `macOS Keychain is locked or access was denied during ${operation}`,
      { retriable: true }
    );
  }
  return new KeychainError(
    KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_UNAVAILABLE,
    `macOS Keychain unavailable during ${operation} (exit ${String(code)})`,
    { retriable: false }
  );
}

/**
 * Production macOS Keychain backend using `/usr/bin/security`.
 * Never passes secret values in `argv`; writes secrets via `security -i` stdin using `-X <hex>`.
 */
export class MacOsSecurityBackend {
  /**
   * @param {{ securityBin?: string }} [options]
   */
  constructor(options = {}) {
    this.securityBin = options.securityBin ?? SECURITY_BIN;
  }

  #assertAvailable() {
    if (process.platform !== 'darwin' || !fs.existsSync(this.securityBin)) {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_UNAVAILABLE,
        'macOS Keychain (/usr/bin/security) is unavailable on this host',
        { retriable: false }
      );
    }
  }

  /**
   * @param {string} service
   * @param {string} account
   * @param {Buffer} secretBuffer
   */
  async #writeSingle(service, account, secretBuffer) {
    const hex = secretBuffer.toString('hex');
    const cmdLine = `add-generic-password -U -a ${quoteInteractiveArg(account)} -s ${quoteInteractiveArg(service)} -X ${hex}\n`;
    const stdinBuf = Buffer.from(cmdLine, 'utf8');

    try {
      const { code, stderr } = await execSecurity(['-i'], stdinBuf);
      if (code !== 0) {
        throw mapSecurityError(code, stderr, 'setSecret');
      }
    } catch (err) {
      if (err instanceof KeychainError) throw err;
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_UNAVAILABLE,
        `Keychain execution failed: ${err instanceof Error ? err.message : String(err)}`,
        { retriable: false, cause: err }
      );
    } finally {
      zeroOutSecretContainer(stdinBuf);
    }
  }

  /**
   * @param {string} service
   * @param {string} account
   * @returns {Promise<Buffer | null>}
   */
  async #readSingle(service, account) {
    try {
      const { code, stdout, stderr } = await execSecurity([
        'find-generic-password',
        '-a',
        account,
        '-s',
        service,
        '-w',
      ]);
      if (code === 44) {
        zeroOutSecretContainer(stdout);
        return null;
      }
      if (code !== 0) {
        zeroOutSecretContainer(stdout);
        throw mapSecurityError(code, stderr, 'getSecret');
      }
      let end = stdout.length;
      if (end > 0 && stdout[end - 1] === 0x0a) end -= 1;
      if (end > 0 && stdout[end - 1] === 0x0d) end -= 1;
      const result = Buffer.from(stdout.subarray(0, end));
      zeroOutSecretContainer(stdout);
      return result;
    } catch (err) {
      if (err instanceof KeychainError) throw err;
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_UNAVAILABLE,
        `Keychain execution failed: ${err instanceof Error ? err.message : String(err)}`,
        { retriable: false, cause: err }
      );
    }
  }

  /**
   * @param {string} service
   * @param {string} account
   * @returns {Promise<boolean>}
   */
  async #deleteSingle(service, account) {
    try {
      const { code, stderr } = await execSecurity([
        'delete-generic-password',
        '-a',
        account,
        '-s',
        service,
      ]);
      if (code === 44) {
        return false;
      }
      if (code !== 0) {
        throw mapSecurityError(code, stderr, 'deleteSecret');
      }
      return true;
    } catch (err) {
      if (err instanceof KeychainError) throw err;
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_UNAVAILABLE,
        `Keychain execution failed: ${err instanceof Error ? err.message : String(err)}`,
        { retriable: false, cause: err }
      );
    }
  }

  /**
   * @param {string} service
   * @param {string} account
   * @param {Buffer} secretBuffer
   */
  async setSecret(service, account, secretBuffer) {
    this.#assertAvailable();
    const CHUNK_BYTES = 1400;
    if (secretBuffer.length <= CHUNK_BYTES) {
      await this.#writeSingle(service, account, secretBuffer);
      return;
    }
    const totalChunks = Math.ceil(secretBuffer.length / CHUNK_BYTES);
    for (let i = 0; i < totalChunks; i += 1) {
      const slice = secretBuffer.subarray(i * CHUNK_BYTES, (i + 1) * CHUNK_BYTES);
      await this.#writeSingle(service, `${account}.__chunk.${i}`, slice);
    }
    const marker = Buffer.from(`__PERKILO_CHUNKED__:${totalChunks}`, 'utf8');
    try {
      await this.#writeSingle(service, account, marker);
    } finally {
      zeroOutSecretContainer(marker);
    }
  }

  /**
   * @param {string} service
   * @param {string} account
   * @returns {Promise<Buffer | null>}
   */
  async getSecret(service, account) {
    this.#assertAvailable();
    const head = await this.#readSingle(service, account);
    if (!head) return null;
    const prefix = '__PERKILO_CHUNKED__:';
    if (head.length < 40 && head.toString('utf8').startsWith(prefix)) {
      const count = Number(head.toString('utf8').slice(prefix.length));
      zeroOutSecretContainer(head);
      if (!Number.isInteger(count) || count <= 0 || count > 64) {
        return null;
      }
      /** @type {Buffer[]} */
      const parts = [];
      try {
        for (let i = 0; i < count; i += 1) {
          const part = await this.#readSingle(service, `${account}.__chunk.${i}`);
          if (!part) return null;
          parts.push(part);
        }
        return Buffer.concat(parts);
      } finally {
        for (const p of parts) zeroOutSecretContainer(p);
      }
    }
    return head;
  }

  /**
   * @param {string} service
   * @param {string} account
   * @returns {Promise<boolean>}
   */
  async deleteSecret(service, account) {
    this.#assertAvailable();
    const head = await this.#readSingle(service, account);
    let chunkCount = 0;
    if (head) {
      const prefix = '__PERKILO_CHUNKED__:';
      if (head.length < 40 && head.toString('utf8').startsWith(prefix)) {
        const parsed = Number(head.toString('utf8').slice(prefix.length));
        if (Number.isInteger(parsed) && parsed > 0 && parsed <= 64) {
          chunkCount = parsed;
        }
      }
      zeroOutSecretContainer(head);
    }
    const deleted = await this.#deleteSingle(service, account);
    for (let i = 0; i < chunkCount; i += 1) {
      await this.#deleteSingle(service, `${account}.__chunk.${i}`).catch(() => false);
    }
    return deleted;
  }
}

/**
 * Injectable in-memory backend for unit/integration tests.
 * Supports simulating locked or unavailable Keychain states without touching the real macOS Keychain.
 */
export class InMemoryKeychainBackend {
  /**
   * @param {{ state?: 'available' | 'locked' | 'unavailable' }} [options]
   */
  constructor(options = {}) {
    this.state = options.state ?? 'available';
    /** @type {Map<string, Buffer>} */
    this.items = new Map();
  }

  /**
   * @param {'available' | 'locked' | 'unavailable'} nextState
   */
  setState(nextState) {
    this.state = nextState;
  }

  #checkState() {
    if (this.state === 'locked') {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_LOCKED,
        'Keychain is locked (simulated)',
        { retriable: true }
      );
    }
    if (this.state === 'unavailable') {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_UNAVAILABLE,
        'Keychain is unavailable (simulated)',
        { retriable: false }
      );
    }
  }

  /**
   * @param {string} service
   * @param {string} account
   * @param {Buffer} secretBuffer
   */
  async setSecret(service, account, secretBuffer) {
    this.#checkState();
    this.items.set(`${service}\0${account}`, Buffer.from(secretBuffer));
  }

  /**
   * @param {string} service
   * @param {string} account
   * @returns {Promise<Buffer | null>}
   */
  async getSecret(service, account) {
    this.#checkState();
    const stored = this.items.get(`${service}\0${account}`);
    return stored ? Buffer.from(stored) : null;
  }

  /**
   * @param {string} service
   * @param {string} account
   * @returns {Promise<boolean>}
   */
  async deleteSecret(service, account) {
    this.#checkState();
    return this.items.delete(`${service}\0${account}`);
  }
}

/**
 * Isolated macOS Keychain secret store (ADR-0002).
 * Fail-closed: never falls back to plaintext files when Keychain is locked or unavailable.
 */
export class KeychainSecretStore {
  /**
   * @param {{
   *   namespace?: string,
   *   servicePrefix?: string,
   *   backend?: {
   *     setSecret: (service: string, account: string, secretBuffer: Buffer) => Promise<void>,
   *     getSecret: (service: string, account: string) => Promise<Buffer | null>,
   *     deleteSecret: (service: string, account: string) => Promise<boolean>
   *   }
   * }} [options]
   */
  constructor(options = {}) {
    const prefix = options.servicePrefix ?? DEFAULT_SERVICE_PREFIX;
    const ns = options.namespace ?? 'accounts';
    if (!/^[a-z0-9._-]+$/i.test(ns)) {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_INVALID_SECRET_INPUT,
        'Invalid Keychain namespace'
      );
    }
    this.serviceName = `${prefix}.${ns}`;
    this.backend = options.backend ?? new MacOsSecurityBackend();
  }

  /**
   * Stores a secret string or Buffer in Keychain and zeroes temporary buffers.
   * @param {string} account
   * @param {string | Buffer} secret
   */
  async setSecret(account, secret) {
    if (typeof account !== 'string' || account.trim().length === 0) {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_INVALID_SECRET_INPUT,
        'Account identifier must be a non-empty string'
      );
    }
    const buf =
      typeof secret === 'string'
        ? Buffer.from(secret, 'utf8')
        : Buffer.isBuffer(secret)
          ? Buffer.from(secret)
          : null;
    if (!buf || buf.length === 0) {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_INVALID_SECRET_INPUT,
        'Secret value must be a non-empty string or Buffer'
      );
    }

    try {
      await this.backend.setSecret(this.serviceName, account, buf);
    } finally {
      zeroOutSecretContainer(buf);
    }
  }

  /**
   * Retrieves a secret wrapped in a single-use SessionLease (or null if not found).
   * @param {string} account
   * @returns {Promise<SessionLease | null>}
   */
  async getSecretLease(account) {
    if (typeof account !== 'string' || account.trim().length === 0) {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_INVALID_SECRET_INPUT,
        'Account identifier must be a non-empty string'
      );
    }
    const buf = await this.backend.getSecret(this.serviceName, account);
    if (!buf) {
      return null;
    }
    const lease = new SessionLease(buf);
    zeroOutSecretContainer(buf);
    return lease;
  }

  /**
   * Deletes a secret from Keychain.
   * @param {string} account
   * @returns {Promise<boolean>}
   */
  async deleteSecret(account) {
    if (typeof account !== 'string' || account.trim().length === 0) {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_INVALID_SECRET_INPUT,
        'Account identifier must be a non-empty string'
      );
    }
    return this.backend.deleteSecret(this.serviceName, account);
  }

  /**
   * Stores Perplexity account credentials in Keychain as JSON under `account:<id>`.
   * @param {string} accountId
   * @param {{ sessionToken: string, csrfToken?: string, fullCookies?: string }} credentials
   */
  async storeAccountCredentials(accountId, credentials) {
    if (!credentials || typeof credentials.sessionToken !== 'string' || !credentials.sessionToken) {
      throw new KeychainError(
        KEYCHAIN_ERROR_CODES.ERR_INVALID_SECRET_INPUT,
        'Account credentials require a non-empty sessionToken'
      );
    }
    const payload = JSON.stringify({
      sessionToken: credentials.sessionToken,
      csrfToken: credentials.csrfToken ?? 'auto',
      ...(credentials.fullCookies ? { fullCookies: credentials.fullCookies } : {}),
    });
    const buf = Buffer.from(payload, 'utf8');
    try {
      await this.setSecret(`account:${accountId}`, buf);
    } finally {
      zeroOutSecretContainer(buf);
    }
  }

  /**
   * Retrieves Perplexity account credentials wrapped in a SessionLease.
   * @param {string} accountId
   * @returns {Promise<SessionLease | null>}
   */
  async getAccountCredentialsLease(accountId) {
    const rawLease = await this.getSecretLease(`account:${accountId}`);
    if (!rawLease) return null;
    return rawLease.use((buf) => {
      const parsed = JSON.parse(Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf));
      return new SessionLease(parsed);
    });
  }

  /**
   * Deletes Perplexity account credentials from Keychain.
   * @param {string} accountId
   * @returns {Promise<boolean>}
   */
  async deleteAccountCredentials(accountId) {
    return this.deleteSecret(`account:${accountId}`);
  }
}
