/**
 * Контролируемая миграция аккаунтов P-020.1.
 *
 * Адаптация `src/migration/legacyImport.ts` (PerplexiCode-Kilo 4.5.2, MIT). В расширении перенос
 * шёл через «migration bridge» VSIX, который после модального подтверждения экспортировал аккаунты
 * старого расширения. В desktop моста нет, поэтому:
 *  - источник — ТОЛЬКО явно выбранный пользователем файл экспорта (версия формата 1);
 *    автопоиск и чтение чужих профилей/хранилищ браузеров/IDE не выполняются;
 *  - `previewLegacyImport` ничего не записывает (счётчики new/duplicate/invalid);
 *  - `runLegacyImport` требует `confirmed: true`, сверяет SHA-256 файла с просмотренным preview,
 *    импортирует поаккаунтно (частичный сбой не откатывает уже импортированное и не прерывает
 *    остальное) и НИКОГДА не изменяет и не удаляет исходный файл;
 *  - стратегия ротации применяется только если пользователь не задавал её ранее.
 */

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { ACCOUNT_ERROR_CODES, AccountError } from './errors.mjs';
import { isRotationStrategy } from './rotation-engine.mjs';
import { validateCredentials } from './account-manager.mjs';

export const LEGACY_EXPORT_FORMAT_VERSION = 1;
export const MAX_LEGACY_EXPORT_BYTES = 5 * 1024 * 1024;
export const MAX_LEGACY_EXPORT_ACCOUNTS = 200;

/**
 * @typedef {{
 *   meta: Record<string, unknown>,
 *   sessionToken: string,
 *   csrfToken?: string,
 *   fullCookies?: string
 * }} LegacyAccountEntry
 */

/**
 * @param {string} sourcePath
 * @returns {{ entries: LegacyAccountEntry[], rotationStrategy?: string, sha256: string }}
 */
export function readLegacyExport(sourcePath) {
  if (typeof sourcePath !== 'string' || sourcePath.length === 0 || !sourcePath.endsWith('.json')) {
    throw new AccountError(ACCOUNT_ERROR_CODES.ERR_IMPORT_FAILED, 'Import source must be an explicitly chosen .json export file');
  }
  let stat;
  try {
    stat = fs.lstatSync(sourcePath);
  } catch {
    throw new AccountError(ACCOUNT_ERROR_CODES.ERR_IMPORT_FAILED, 'Import source is not readable');
  }
  if (!stat.isFile() || stat.isSymbolicLink()) {
    throw new AccountError(ACCOUNT_ERROR_CODES.ERR_IMPORT_FAILED, 'Import source must be a regular file (symlinks are rejected)');
  }
  if (stat.size > MAX_LEGACY_EXPORT_BYTES) {
    throw new AccountError(ACCOUNT_ERROR_CODES.ERR_IMPORT_FAILED, 'Import source exceeds the size limit');
  }
  const bytes = fs.readFileSync(sourcePath);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new AccountError(ACCOUNT_ERROR_CODES.ERR_IMPORT_FAILED, 'Import source is not valid JSON');
  }
  const doc = /** @type {Record<string, unknown> | null} */ (parsed && typeof parsed === 'object' ? parsed : null);
  if (!doc || doc.formatVersion !== LEGACY_EXPORT_FORMAT_VERSION || !Array.isArray(doc.accounts)) {
    throw new AccountError(
      ACCOUNT_ERROR_CODES.ERR_IMPORT_FAILED,
      `Unsupported export format (expected formatVersion ${LEGACY_EXPORT_FORMAT_VERSION})`
    );
  }
  if (doc.accounts.length > MAX_LEGACY_EXPORT_ACCOUNTS) {
    throw new AccountError(ACCOUNT_ERROR_CODES.ERR_IMPORT_FAILED, 'Import source contains too many accounts');
  }
  /** @type {LegacyAccountEntry[]} */
  const entries = [];
  for (const raw of doc.accounts) {
    const item = /** @type {Record<string, unknown>} */ (raw && typeof raw === 'object' ? raw : {});
    entries.push({
      meta: item.meta && typeof item.meta === 'object' ? /** @type {Record<string, unknown>} */ (item.meta) : {},
      sessionToken: typeof item.sessionToken === 'string' ? item.sessionToken : '',
      csrfToken: typeof item.csrfToken === 'string' ? item.csrfToken : undefined,
      fullCookies: typeof item.fullCookies === 'string' ? item.fullCookies : undefined,
    });
  }
  return {
    entries,
    rotationStrategy: typeof doc.rotationStrategy === 'string' ? doc.rotationStrategy : undefined,
    sha256,
  };
}

/**
 * Предпросмотр без записи. В результат не попадают токены/cookie.
 * @param {{ sourcePath: string, accountManager: import('./account-manager.mjs').AccountManager }} input
 */
export async function previewLegacyImport(input) {
  const loaded = readLegacyExport(input.sourcePath);
  /** @type {Array<{ alias: string, state: 'new' | 'duplicate' | 'invalid' }>} */
  const items = [];
  const seen = new Set();
  for (const entry of loaded.entries) {
    const alias = typeof entry.meta.alias === 'string' ? entry.meta.alias.slice(0, 64) : 'Account';
    try {
      validateCredentials(entry);
    } catch {
      items.push({ alias, state: 'invalid' });
      continue;
    }
    if (typeof entry.meta.id !== 'string' || seen.has(entry.sessionToken)) {
      items.push({ alias, state: entry.meta.id ? 'duplicate' : 'invalid' });
      continue;
    }
    seen.add(entry.sessionToken);
    const duplicate = await input.accountManager.serial(() => input.accountManager.findDuplicateId(entry.sessionToken));
    items.push({ alias, state: duplicate ? 'duplicate' : 'new' });
  }
  return {
    sha256: loaded.sha256,
    total: items.length,
    newCount: items.filter((i) => i.state === 'new').length,
    duplicateCount: items.filter((i) => i.state === 'duplicate').length,
    invalidCount: items.filter((i) => i.state === 'invalid').length,
    rotationStrategy: isRotationStrategy(loaded.rotationStrategy) ? loaded.rotationStrategy : undefined,
    items,
  };
}

/**
 * @param {{
 *   sourcePath: string,
 *   confirmed?: boolean,
 *   expectedSha256?: string,
 *   accountManager: import('./account-manager.mjs').AccountManager
 * }} input
 */
export async function runLegacyImport(input) {
  if (input.confirmed !== true) {
    throw new AccountError(ACCOUNT_ERROR_CODES.ERR_CONFIRMATION_REQUIRED, 'Import requires explicit confirmation');
  }
  const loaded = readLegacyExport(input.sourcePath);
  if (input.expectedSha256 && input.expectedSha256 !== loaded.sha256) {
    throw new AccountError(
      ACCOUNT_ERROR_CODES.ERR_IMPORT_FAILED,
      'Import source changed after preview; run the preview again'
    );
  }
  let imported = 0;
  let duplicates = 0;
  let invalid = 0;
  let failed = 0;
  for (const entry of loaded.entries) {
    try {
      const result = await input.accountManager.importAccount(entry.meta, {
        sessionToken: entry.sessionToken,
        csrfToken: entry.csrfToken,
        fullCookies: entry.fullCookies,
      });
      if (result === 'imported') imported += 1;
      else if (result === 'duplicate') duplicates += 1;
      else invalid += 1;
    } catch {
      // Частичный сбой (например, Keychain заблокирован) не прерывает остальные и не откатывает прошлое.
      failed += 1;
    }
  }
  let rotationApplied = false;
  if (
    isRotationStrategy(loaded.rotationStrategy) &&
    input.accountManager.preferences.load().rotationStrategy === undefined
  ) {
    input.accountManager.setRotationStrategy(loaded.rotationStrategy);
    rotationApplied = true;
  }
  return {
    status: imported > 0 ? /** @type {const} */ ('imported') : /** @type {const} */ ('nothing-to-import'),
    imported,
    duplicates,
    invalid,
    failed,
    rotationApplied,
    sourceModified: false,
    sourceSha256: loaded.sha256,
  };
}
