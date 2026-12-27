import fs from 'node:fs';
import path from 'node:path';
import {
  atomicWriteFileSync,
  ensurePrivateDirSync,
  getDefaultBaseDir,
  quarantineFileSync,
} from './atomic-fs.mjs';
import { StorageError, STORAGE_ERROR_CODES } from './errors.mjs';
import { applySchemaMigrations } from './migrations.mjs';
import { hasSecretFieldName, scrubDeep } from './redact-utils.mjs';

export const ACCOUNTS_SCHEMA_VERSION = 1;

const ALLOWED_META_FIELDS = [
  'id',
  'alias',
  'status',
  'addedAt',
  'lastUsedAt',
  'queriestoday',
  'queriesTotalLifetime',
  'cooldownUntil',
  'errorCount',
  'color',
  'capabilities',
  'quotas',
];

/**
 * Strips any non-metadata or secret fields from an account record.
 * @param {Record<string, unknown>} raw
 * @returns {Record<string, unknown>}
 */
function sanitizeAccountMeta(raw) {
  /** @type {Record<string, unknown>} */
  const clean = {};
  for (const field of ALLOWED_META_FIELDS) {
    if (raw[field] !== undefined) {
      clean[field] = scrubDeep(raw[field]);
    }
  }
  return clean;
}

export class AccountMetaStore {
  /**
   * @param {{
   *   baseDir?: string,
   *   targetVersion?: number,
   *   migrations?: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>
   * }} [options]
   */
  constructor(options = {}) {
    this.baseDir = options.baseDir ?? getDefaultBaseDir();
    this.filePath = path.join(this.baseDir, 'accounts.json');
    this.quarantineDir = path.join(this.baseDir, 'quarantine');
    this.targetVersion = options.targetVersion ?? ACCOUNTS_SCHEMA_VERSION;
    this.migrations = options.migrations ?? {};
    /** @type {Array<{ reason: string, quarantinedPath: string }>} */
    this.diagnostics = [];
  }

  /**
   * Loads non-secret account metadata from disk.
   * @param {{ recoverToEmpty?: boolean }} [options]
   * @returns {{ schemaVersion: number, updatedAt: number, accounts: Array<Record<string, unknown>>, migrated: boolean, diagnostics: Array<{ reason: string, quarantinedPath: string }> }}
   */
  load(options = {}) {
    ensurePrivateDirSync(this.baseDir);
    if (!fs.existsSync(this.filePath)) {
      return {
        schemaVersion: this.targetVersion,
        updatedAt: Date.now(),
        accounts: [],
        migrated: false,
        diagnostics: [...this.diagnostics],
      };
    }

    let rawText;
    try {
      rawText = fs.readFileSync(this.filePath, 'utf8');
    } catch (err) {
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_IO_FAILED,
        `Failed to read accounts metadata: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err }
      );
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      const quarantinedPath = quarantineFileSync(this.filePath, this.quarantineDir, {
        reason: 'invalid_json',
        details: { error: err instanceof Error ? err.message : String(err) },
      });
      this.diagnostics.push({ reason: 'invalid_json', quarantinedPath });
      if (options.recoverToEmpty) {
        return {
          schemaVersion: this.targetVersion,
          updatedAt: Date.now(),
          accounts: [],
          migrated: false,
          diagnostics: [...this.diagnostics],
        };
      }
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_CORRUPTED_DATA,
        'Accounts metadata file contains invalid JSON and was quarantined',
        { cause: err, quarantinedPath }
      );
    }

    try {
      const { data, migrated } = applySchemaMigrations(parsed, this.targetVersion, this.migrations);
      /** @type {Array<unknown>} */
      const rawList = Array.isArray(data.accounts) ? data.accounts : [];
      const accounts = rawList
        .filter(
          /** @returns {item is Record<string, unknown>} */
          (item) => Boolean(item) && typeof item === 'object' && typeof (/** @type {Record<string, unknown>} */ (item)).id === 'string'
        )
        .map((item) => sanitizeAccountMeta(item));

      const normalized = {
        schemaVersion: this.targetVersion,
        updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
        accounts,
      };
      if (migrated) {
        atomicWriteFileSync(this.filePath, JSON.stringify(normalized, null, 2));
      }
      return {
        ...normalized,
        migrated,
        diagnostics: [...this.diagnostics],
      };
    } catch (err) {
      const quarantinedPath = quarantineFileSync(this.filePath, this.quarantineDir, {
        reason: err instanceof StorageError ? err.code : 'migration_error',
        details: { error: err instanceof Error ? err.message : String(err) },
      });
      this.diagnostics.push({
        reason: err instanceof StorageError ? err.code : 'migration_error',
        quarantinedPath,
      });
      if (options.recoverToEmpty) {
        return {
          schemaVersion: this.targetVersion,
          updatedAt: Date.now(),
          accounts: [],
          migrated: false,
          diagnostics: [...this.diagnostics],
        };
      }
      if (err instanceof StorageError) {
        err.quarantinedPath = quarantinedPath;
        throw err;
      }
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_CORRUPTED_DATA,
        'Accounts metadata migration failed and file was quarantined',
        { cause: err, quarantinedPath }
      );
    }
  }

  /**
   * Saves non-secret account metadata atomically. Rejects objects containing secret fields.
   * @param {Array<Record<string, unknown>>} accounts
   */
  save(accounts) {
    if (!Array.isArray(accounts)) {
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_INVALID_ARGUMENT,
        'Accounts must be an array'
      );
    }
    for (const acc of accounts) {
      if (hasSecretFieldName(acc)) {
        throw new StorageError(
          STORAGE_ERROR_CODES.ERR_SECRET_FIELD_FORBIDDEN,
          'Account metadata must not contain secret fields (sessionToken/csrfToken/fullCookies); store them in KeychainSecretStore'
        );
      }
    }

    const sanitized = accounts
      .filter((acc) => acc && typeof acc === 'object' && typeof acc.id === 'string')
      .map((acc) => sanitizeAccountMeta(acc));

    const payload = {
      schemaVersion: this.targetVersion,
      updatedAt: Date.now(),
      accounts: sanitized,
    };
    atomicWriteFileSync(this.filePath, JSON.stringify(payload, null, 2));
    return payload;
  }
}
