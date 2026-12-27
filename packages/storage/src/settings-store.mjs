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

export const SETTINGS_SCHEMA_VERSION = 1;

/**
 * Default migrations for settings.json (version N -> N + 1).
 * @type {Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>}
 */
export const DEFAULT_SETTINGS_MIGRATIONS = {};

export class SettingsStore {
  /**
   * @param {{
   *   baseDir?: string,
   *   targetVersion?: number,
   *   migrations?: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>,
   *   defaults?: Record<string, unknown>
   * }} [options]
   */
  constructor(options = {}) {
    this.baseDir = options.baseDir ?? getDefaultBaseDir();
    this.filePath = path.join(this.baseDir, 'settings.json');
    this.quarantineDir = path.join(this.baseDir, 'quarantine');
    this.targetVersion = options.targetVersion ?? SETTINGS_SCHEMA_VERSION;
    this.migrations = options.migrations ?? DEFAULT_SETTINGS_MIGRATIONS;
    this.defaults = scrubDeep(options.defaults ?? {});
    /** @type {Array<{ reason: string, quarantinedPath: string }>} */
    this.diagnostics = [];
  }

  /**
   * Loads settings from disk, applying migrations if needed.
   * If the file is corrupted or has an unsupported version, quarantines it and throws StorageError
   * (or returns defaults with diagnostics when `{ recoverToDefaults: true }` is passed).
   *
   * @param {{ recoverToDefaults?: boolean }} [options]
   * @returns {{ schemaVersion: number, updatedAt: number, settings: Record<string, unknown>, migrated: boolean, diagnostics: Array<{ reason: string, quarantinedPath: string }> }}
   */
  load(options = {}) {
    ensurePrivateDirSync(this.baseDir);
    if (!fs.existsSync(this.filePath)) {
      return {
        schemaVersion: this.targetVersion,
        updatedAt: Date.now(),
        settings: structuredClone(this.defaults),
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
        `Failed to read settings: ${err instanceof Error ? err.message : String(err)}`,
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
      if (options.recoverToDefaults) {
        return {
          schemaVersion: this.targetVersion,
          updatedAt: Date.now(),
          settings: structuredClone(this.defaults),
          migrated: false,
          diagnostics: [...this.diagnostics],
        };
      }
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_CORRUPTED_DATA,
        'Settings file contains invalid JSON and was quarantined',
        { cause: err, quarantinedPath }
      );
    }

    try {
      const { data, migrated } = applySchemaMigrations(parsed, this.targetVersion, this.migrations);
      const settingsObj = /** @type {Record<string, unknown>} */ (
        data.settings && typeof data.settings === 'object' && !Array.isArray(data.settings)
          ? data.settings
          : {}
      );
      const cleanSettings = scrubDeep({ ...this.defaults, ...settingsObj });
      const normalized = {
        schemaVersion: this.targetVersion,
        updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : Date.now(),
        settings: cleanSettings,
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
      if (options.recoverToDefaults) {
        return {
          schemaVersion: this.targetVersion,
          updatedAt: Date.now(),
          settings: structuredClone(this.defaults),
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
        'Settings migration failed and file was quarantined',
        { cause: err, quarantinedPath }
      );
    }
  }

  /**
   * Atomically saves the settings object after validating against secret fields and redacting strings.
   *
   * @param {Record<string, unknown>} nextSettings
   * @returns {{ schemaVersion: number, updatedAt: number, settings: Record<string, unknown> }}
   */
  save(nextSettings) {
    if (!nextSettings || typeof nextSettings !== 'object' || Array.isArray(nextSettings)) {
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_INVALID_ARGUMENT,
        'Settings must be a plain object'
      );
    }
    if (hasSecretFieldName(nextSettings)) {
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_SECRET_FIELD_FORBIDDEN,
        'Secrets cannot be stored in settings; use KeychainSecretStore instead'
      );
    }

    const payload = {
      schemaVersion: this.targetVersion,
      updatedAt: Date.now(),
      settings: scrubDeep(nextSettings),
    };
    atomicWriteFileSync(this.filePath, JSON.stringify(payload, null, 2));
    return payload;
  }

  /**
   * Reads a single setting key with fallback.
   * @template T
   * @param {string} key
   * @param {T} fallback
   * @returns {T}
   */
  get(key, fallback) {
    const { settings } = this.load({ recoverToDefaults: true });
    if (Object.hasOwn(settings, key)) {
      return /** @type {T} */ (settings[key]);
    }
    return fallback;
  }

  /**
   * Updates a single setting key atomically.
   * @param {string} key
   * @param {unknown} value
   */
  set(key, value) {
    if (hasSecretFieldName({ [key]: value })) {
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_SECRET_FIELD_FORBIDDEN,
        `Secret key "${key}" cannot be stored in settings`
      );
    }
    const { settings } = this.load({ recoverToDefaults: true });
    settings[key] = scrubDeep(value);
    return this.save(settings);
  }
}
