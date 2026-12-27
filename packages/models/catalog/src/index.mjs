/**
 * @typedef {import('./catalog-builder.mjs').ModelInfo} ModelInfo
 * @typedef {import('./config-normalizer.mjs').ModelsConfigSnapshot} ModelsConfigSnapshot
 * @typedef {import('./availability.mjs').AccountAvailabilityInput} AccountAvailabilityInput
 */

export {
  MAX_MODEL_DEFINITIONS,
  MAX_CONFIG_ENTRIES,
  MAX_STRING_CHARS,
  SEARCH_MODES,
  normalizeSearchMode,
  normalizeModelsConfigPayload,
} from './config-normalizer.mjs';
export {
  BEST_FALLBACK_MODEL,
  LEGACY_MODEL_ALIASES,
  getCategoryOrder,
  compareModels,
  buildModelsFromConfig,
} from './catalog-builder.mjs';
export { ModelCatalog } from './model-catalog.mjs';
export {
  AVAILABILITY_REASON_LABELS,
  evaluateModelOnAccount,
  evaluateModelAvailability,
  listModelsWithAvailability,
} from './availability.mjs';
export {
  LEGACY_REMOTE_CATALOG_URL,
  MAX_CATALOG_BYTES,
  MAX_SHA_MANIFEST_BYTES,
  DEFAULT_FETCH_TIMEOUT_MS,
  CACHE_FILE_NAME,
  CatalogVerificationError,
  parseSha256Digest,
  verifyAndParseRemoteCatalog,
  loadBundledCatalog,
  fetchBytesHttps,
  CatalogManager,
} from './remote-updater.mjs';
