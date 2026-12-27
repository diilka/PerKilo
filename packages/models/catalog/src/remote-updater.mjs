/**
 * Каталог моделей приложения: bundled fallback + проверяемое обновление.
 * Адаптация `src/api/remoteCatalogUpdater.ts` (PerplexiCode-Kilo 4.5.2, MIT).
 *
 * Отличия от исходника:
 *  - каталог приложения НЕ смешивается с release-манифестом обновлений приложения (STEP-011);
 *  - URL удалённого каталога не имеет значения по умолчанию: пока владелец не настроил источник,
 *    обновление возвращает `remote_not_configured` и каталог остаётся bundled (offline-first).
 *    Исходный URL расширения сохранён лишь как `LEGACY_REMOTE_CATALOG_URL` для решения владельца;
 *  - только https, жёсткие лимиты размера (каталог и манифест SHA-256), таймаут, ≤3 редиректов;
 *  - защита от отката: `snapshot_date` обязателен и не может быть старее активного снимка;
 *  - кэш пишется атомарно (0600) только ПОСЛЕ полной проверки; повреждённый ответ/кэш никогда не
 *    затирает последний валидный кэш (повреждённый кэш карантинится и игнорируется);
 *  - нет глобального изменяемого состояния: `CatalogManager` владеет активным `ModelCatalog`.
 *
 *  Примечание по доверию: SHA-256, полученный из того же источника, защищает от повреждения и
 *  частичной загрузки, но не от компрометации самого источника; подпись манифеста — решение
 *  владельца (см. отчёт STEP-026).
 */

import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicWriteFileSync, ensurePrivateDirSync, quarantineFileSync } from '@perkilo/storage';
import { buildModelsFromConfig } from './catalog-builder.mjs';
import { normalizeModelsConfigPayload } from './config-normalizer.mjs';
import { ModelCatalog } from './model-catalog.mjs';

export const LEGACY_REMOTE_CATALOG_URL =
  'https://raw.githubusercontent.com/MRX7999/PerplexiCode-Kilo/master/src/api/bundledModelsConfig.json';
export const MAX_CATALOG_BYTES = 5 * 1024 * 1024;
export const MAX_SHA_MANIFEST_BYTES = 4 * 1024;
export const DEFAULT_FETCH_TIMEOUT_MS = 15_000;
export const CACHE_FILE_NAME = 'models-catalog-cache.json';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data');

export class CatalogVerificationError extends Error {
  /**
   * @param {string} message
   * @param {string} [code]
   */
  constructor(message, code = 'verification_failed') {
    super(message);
    this.name = 'CatalogVerificationError';
    this.code = code;
  }
}

/**
 * @param {string} raw
 * @returns {string}
 */
export function parseSha256Digest(raw) {
  const trimmed = (raw || '').trim();
  if (!trimmed) {
    throw new CatalogVerificationError('Empty SHA-256 manifest.', 'bad_manifest');
  }
  if (trimmed.startsWith('{')) {
    try {
      const obj = JSON.parse(trimmed);
      if (typeof obj?.sha256 === 'string' && /^[a-fA-F0-9]{64}$/.test(obj.sha256.trim())) {
        return obj.sha256.trim().toLowerCase();
      }
    } catch {
      // fall through
    }
  }
  const match = /^([a-fA-F0-9]{64})(?:\s+.*)?$/m.exec(trimmed);
  if (!match) {
    throw new CatalogVerificationError('Invalid SHA-256 manifest format: expected 64-character hex digest.', 'bad_manifest');
  }
  return match[1].toLowerCase();
}

/**
 * @param {Uint8Array} rawJsonBytes
 * @param {string} expectedSha256Input
 * @param {{ maxBytes?: number }} [options]
 */
export function verifyAndParseRemoteCatalog(rawJsonBytes, expectedSha256Input, options = {}) {
  const maxBytes = options.maxBytes ?? MAX_CATALOG_BYTES;
  if (rawJsonBytes.length === 0) {
    throw new CatalogVerificationError('Model catalog is empty.', 'empty');
  }
  if (rawJsonBytes.length > maxBytes) {
    throw new CatalogVerificationError(`Model catalog exceeds the ${maxBytes}-byte limit.`, 'too_large');
  }
  const expectedHex = parseSha256Digest(expectedSha256Input);
  const actualHex = createHash('sha256').update(rawJsonBytes).digest('hex').toLowerCase();
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = Buffer.from(actualHex, 'hex');
  if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
    throw new CatalogVerificationError(
      `Model catalog SHA-256 mismatch: expected ${expectedHex}, got ${actualHex}.`,
      'sha_mismatch'
    );
  }
  /** @type {unknown} */
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(rawJsonBytes).toString('utf8'));
  } catch (err) {
    throw new CatalogVerificationError(
      `Model catalog is not valid JSON: ${err instanceof Error ? err.message : 'parse error'}`,
      'bad_json'
    );
  }
  const config = normalizeModelsConfigPayload(parsed);
  if (!config || Object.keys(config.models).length === 0) {
    throw new CatalogVerificationError('Model catalog failed schema validation (empty models map).', 'bad_schema');
  }
  const models = buildModelsFromConfig(config);
  if (models.length === 0) {
    throw new CatalogVerificationError('Model catalog built zero usable models.', 'bad_schema');
  }
  const snapshotDate = /** @type {{ snapshot_date?: unknown }} */ (parsed).snapshot_date;
  if (typeof snapshotDate !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(snapshotDate)) {
    throw new CatalogVerificationError('Model catalog requires a valid snapshot_date (YYYY-MM-DD).', 'bad_schema');
  }
  return { sha256: actualHex, snapshotDate, config, models };
}

/**
 * Загружает bundled-каталог из пакета и проверяет его целостность по `.sha256`.
 * Работает полностью offline.
 * @param {{ dataDir?: string }} [options]
 * @returns {ModelCatalog}
 */
export function loadBundledCatalog(options = {}) {
  const dir = options.dataDir ?? DATA_DIR;
  const bytes = fs.readFileSync(path.join(dir, 'bundledModelsConfig.json'));
  const sha = fs.readFileSync(path.join(dir, 'bundledModelsConfig.json.sha256'), 'utf8');
  const verified = verifyAndParseRemoteCatalog(bytes, sha);
  return new ModelCatalog({
    config: verified.config,
    models: verified.models,
    source: 'bundled',
    snapshotDate: verified.snapshotDate,
    sha256: verified.sha256,
  });
}

/**
 * @param {string} urlStr
 * @param {{ timeoutMs?: number, maxBytes?: number }} [options]
 * @param {number} [redirectsLeft]
 * @returns {Promise<Buffer>}
 */
export function fetchBytesHttps(urlStr, options = {}, redirectsLeft = 3) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? MAX_CATALOG_BYTES;
  return new Promise((resolve, reject) => {
    /** @type {URL} */
    let parsed;
    try {
      parsed = new URL(urlStr);
    } catch {
      reject(new CatalogVerificationError('Invalid catalog URL.', 'invalid_url'));
      return;
    }
    if (parsed.protocol !== 'https:') {
      reject(new CatalogVerificationError('Only https:// catalog URLs are allowed.', 'invalid_url'));
      return;
    }
    const req = https.get(
      parsed,
      { headers: { Accept: 'application/json, text/plain', 'User-Agent': 'PerKilo-CatalogUpdater/1' }, timeout: timeoutMs },
      (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          if (redirectsLeft <= 0) {
            reject(new CatalogVerificationError('Too many redirects.', 'network'));
            return;
          }
          fetchBytesHttps(new URL(res.headers.location, parsed).toString(), options, redirectsLeft - 1).then(resolve, reject);
          return;
        }
        if (status !== 200) {
          res.resume();
          reject(new CatalogVerificationError(`Catalog request failed with HTTP ${status}.`, 'network'));
          return;
        }
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          res.resume();
          reject(new CatalogVerificationError('Remote catalog exceeds the size limit.', 'too_large'));
          return;
        }
        /** @type {Buffer[]} */
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy(new CatalogVerificationError('Remote catalog exceeds the size limit.', 'too_large'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => resolve(Buffer.concat(chunks)));
        res.on('error', reject);
      }
    );
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new CatalogVerificationError('Catalog request timed out.', 'network')));
  });
}

/**
 * @param {string | undefined} url
 * @returns {boolean}
 */
function isHttpsUrl(url) {
  if (!url) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

export class CatalogManager {
  /**
   * @param {{
   *   cacheDir: string,
   *   catalogUrl?: string,
   *   sha256Url?: string,
   *   timeoutMs?: number,
   *   maxBytes?: number,
   *   bundledDataDir?: string,
   *   now?: () => number,
   *   fetchBytesFn?: (url: string, options: { timeoutMs?: number, maxBytes?: number }) => Promise<Uint8Array>
   * }} options
   */
  constructor(options) {
    this.cacheDir = options.cacheDir;
    this.catalogUrl = options.catalogUrl;
    this.sha256Url = options.sha256Url ?? (options.catalogUrl ? `${options.catalogUrl}.sha256` : undefined);
    this.timeoutMs = options.timeoutMs;
    this.maxBytes = options.maxBytes ?? MAX_CATALOG_BYTES;
    this.now = options.now ?? Date.now;
    this.fetchBytesFn = options.fetchBytesFn ?? ((url, opts) => fetchBytesHttps(url, opts));
    this.bundled = loadBundledCatalog({ dataDir: options.bundledDataDir });
    /** @type {ModelCatalog} */
    this.active = this.bundled;
    /** @type {{ at: string, outcome: 'updated' | 'up_to_date' | 'failed' | 'not_configured', error?: string } | null} */
    this.lastUpdate = null;
    /** @type {string | undefined} */
    this.cacheError = undefined;
  }

  get cacheFile() {
    return path.join(this.cacheDir, CACHE_FILE_NAME);
  }

  /**
   * Активирует проверенный кэш (если есть и не старее bundled). Никогда не бросает исключений.
   */
  loadCache() {
    this.cacheError = undefined;
    if (!fs.existsSync(this.cacheFile)) {
      return { loaded: false };
    }
    try {
      const cached = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8'));
      if (typeof cached?.sha256 !== 'string' || typeof cached?.rawJson !== 'string') {
        throw new CatalogVerificationError('Cached model catalog is missing sha256 or rawJson.', 'bad_cache');
      }
      const verified = verifyAndParseRemoteCatalog(Buffer.from(cached.rawJson, 'utf8'), cached.sha256, {
        maxBytes: this.maxBytes,
      });
      if (verified.snapshotDate < this.bundled.snapshotDate) {
        // Кэш старее встроенного снимка — остаёмся на bundled, кэш не удаляем.
        return { loaded: false, reason: 'cache_older_than_bundled' };
      }
      this.active = new ModelCatalog({
        config: verified.config,
        models: verified.models,
        source: 'remote-verified',
        snapshotDate: verified.snapshotDate,
        sha256: verified.sha256,
      });
      return { loaded: true };
    } catch (err) {
      this.cacheError = err instanceof Error ? err.message : 'cache invalid';
      try {
        quarantineFileSync(this.cacheFile, path.join(this.cacheDir, 'quarantine'), {
          reason: 'invalid_catalog_cache',
          details: { error: this.cacheError },
        });
      } catch {
        // Карантин best-effort: каталог остаётся bundled в любом случае.
      }
      this.active = this.bundled;
      return { loaded: false, reason: 'cache_invalid' };
    }
  }

  /**
   * Явное обновление (вызывается только по действию пользователя). Не бросает исключений:
   * при любой ошибке активный каталог и кэш остаются прежними.
   */
  async updateFromRemote() {
    const at = new Date(this.now()).toISOString();
    if (!isHttpsUrl(this.catalogUrl) || !isHttpsUrl(this.sha256Url)) {
      const configured = Boolean(this.catalogUrl);
      this.lastUpdate = { at, outcome: configured ? 'failed' : 'not_configured', error: configured ? 'invalid_url' : undefined };
      return this.result({ updated: false, reason: configured ? 'invalid_url' : 'remote_not_configured' });
    }
    try {
      const [rawJsonBytes, rawShaBytes] = await Promise.all([
        this.fetchBytesFn(/** @type {string} */ (this.catalogUrl), { timeoutMs: this.timeoutMs, maxBytes: this.maxBytes }),
        this.fetchBytesFn(/** @type {string} */ (this.sha256Url), { timeoutMs: this.timeoutMs, maxBytes: MAX_SHA_MANIFEST_BYTES }),
      ]);
      if (rawShaBytes.length > MAX_SHA_MANIFEST_BYTES) {
        throw new CatalogVerificationError('SHA-256 manifest exceeds the size limit.', 'too_large');
      }
      const verified = verifyAndParseRemoteCatalog(rawJsonBytes, Buffer.from(rawShaBytes).toString('utf8'), {
        maxBytes: this.maxBytes,
      });
      if (verified.snapshotDate < this.active.snapshotDate) {
        throw new CatalogVerificationError(
          `Remote snapshot ${verified.snapshotDate} is older than the active ${this.active.snapshotDate}.`,
          'stale_snapshot'
        );
      }
      if (this.active.source === 'remote-verified' && this.active.sha256 === verified.sha256) {
        this.lastUpdate = { at, outcome: 'up_to_date' };
        return this.result({ updated: false, reason: 'up_to_date' });
      }
      ensurePrivateDirSync(this.cacheDir);
      atomicWriteFileSync(
        this.cacheFile,
        JSON.stringify(
          {
            sha256: verified.sha256,
            snapshotDate: verified.snapshotDate,
            sourceUrl: this.catalogUrl,
            fetchedAt: at,
            rawJson: Buffer.from(rawJsonBytes).toString('utf8'),
          },
          null,
          2
        )
      );
      this.active = new ModelCatalog({
        config: verified.config,
        models: verified.models,
        source: 'remote-verified',
        snapshotDate: verified.snapshotDate,
        sha256: verified.sha256,
      });
      this.lastUpdate = { at, outcome: 'updated' };
      return this.result({ updated: true });
    } catch (err) {
      const code = err instanceof CatalogVerificationError ? err.code : 'network';
      this.lastUpdate = { at, outcome: 'failed', error: code };
      return this.result({
        updated: false,
        reason: code,
        error: err instanceof Error ? err.message.slice(0, 300) : 'update failed',
      });
    }
  }

  /**
   * @param {{ updated: boolean, reason?: string, error?: string }} base
   */
  result(base) {
    return {
      ...base,
      usedFallback: this.active.source === 'bundled',
      source: this.active.source,
      snapshotDate: this.active.snapshotDate,
      sha256: this.active.sha256,
      modelCount: this.active.models.length,
    };
  }

  getStatus() {
    return {
      source: this.active.source,
      snapshotDate: this.active.snapshotDate,
      sha256: this.active.sha256,
      modelCount: this.active.models.length,
      bundledSnapshotDate: this.bundled.snapshotDate,
      remoteConfigured: isHttpsUrl(this.catalogUrl),
      lastUpdate: this.lastUpdate,
      cacheError: this.cacheError,
    };
  }
}
