import { StorageError, STORAGE_ERROR_CODES } from './errors.mjs';

/**
 * Runs explicit step-by-step schema migrations from `doc.schemaVersion` to `targetVersion`.
 *
 * @template T
 * @param {unknown} rawDoc
 * @param {number} targetVersion
 * @param {Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>} migrations
 *   Map from source version N to a function migrating N -> N + 1.
 * @returns {{ data: T, migrated: boolean, fromVersion: number }}
 */
export function applySchemaMigrations(rawDoc, targetVersion, migrations = {}) {
  if (!rawDoc || typeof rawDoc !== 'object' || Array.isArray(rawDoc)) {
    throw new StorageError(
      STORAGE_ERROR_CODES.ERR_CORRUPTED_DATA,
      'Stored document must be a JSON object'
    );
  }

  const doc = /** @type {Record<string, unknown>} */ (rawDoc);
  const version = doc.schemaVersion;

  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    throw new StorageError(
      STORAGE_ERROR_CODES.ERR_UNSUPPORTED_SCHEMA_VERSION,
      `Invalid or missing schemaVersion: ${String(version)}`
    );
  }

  if (version > targetVersion) {
    throw new StorageError(
      STORAGE_ERROR_CODES.ERR_UNSUPPORTED_SCHEMA_VERSION,
      `Unsupported future schemaVersion ${version} (max supported: ${targetVersion})`
    );
  }

  if (version === targetVersion) {
    return {
      data: /** @type {T} */ (doc),
      migrated: false,
      fromVersion: version,
    };
  }

  let current = structuredClone(doc);
  for (let v = version; v < targetVersion; v += 1) {
    const migrateFn = migrations[v];
    if (typeof migrateFn !== 'function') {
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_MIGRATION_FAILED,
        `Missing migration handler from schemaVersion ${v} to ${v + 1}`
      );
    }
    try {
      current = migrateFn(current);
      current.schemaVersion = v + 1;
    } catch (err) {
      if (err instanceof StorageError) throw err;
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_MIGRATION_FAILED,
        `Migration ${v} -> ${v + 1} failed: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err }
      );
    }
  }

  return {
    data: /** @type {T} */ (current),
    migrated: true,
    fromVersion: version,
  };
}
