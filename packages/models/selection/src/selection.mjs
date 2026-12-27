/**
 * Управление выбором модели и независимыми параметрами запроса (`thinking`,
 * трёхсостоянийный `webSearch: true | false | null`, `computeMode`).
 *
 * Адаптация логики `setModel`, `setThinking`, `setWebSearch`, `setComputeMode` из
 * `src/agent/controller.ts:1688-1715` (PerplexiCode-Kilo 4.5.2, MIT).
 *
 * Жёсткие инварианты (P-004.1, P-004.2):
 *  - `webSearch` имеет 3 независимых состояния: `true` (принудительно вкл), `false` (выкл),
 *    `null` (auto / по умолчанию провайдера). `null` НИКОГДА не сводится к `false`.
 *  - Неизвестный `baseModelId` сохраняется без молчаливой подмены на `turbo`/другую модель.
 */

import { isValidComputeModeInput, normalizeComputeMode, resolveComputeRoute } from './compute-modes.mjs';

/**
 * @typedef {{
 *   baseModelId: string,
 *   thinking: boolean,
 *   webSearch: boolean | null,
 *   computeMode?: string
 * }} ModelSelection
 */

/** @type {ModelSelection} */
export const DEFAULT_MODEL_SELECTION = Object.freeze({
  baseModelId: 'turbo',
  thinking: false,
  webSearch: null,
  computeMode: undefined,
});

/**
 * Нормализует `webSearch` с сохранением трёх состояний (`true`, `false`, `null`).
 * @param {unknown} value
 * @returns {boolean | null}
 */
export function normalizeWebSearch(value) {
  if (value === true) return true;
  if (value === false) return false;
  return null;
}

/**
 * Нормализует объект выбора модели без потери `webSearch: null` и без подмены неизвестного ID.
 * @param {unknown} raw
 * @param {import('@perkilo/models-catalog').ModelCatalog} [catalog]
 * @returns {ModelSelection}
 */
export function normalizeModelSelection(raw, catalog) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ...DEFAULT_MODEL_SELECTION };
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const rawId = typeof obj.baseModelId === 'string' ? obj.baseModelId.trim() : '';
  const baseModelId = rawId
    ? (catalog ? catalog.getBaseModelId(rawId) : rawId)
    : DEFAULT_MODEL_SELECTION.baseModelId;

  const thinking = Boolean(obj.thinking);
  const webSearch = normalizeWebSearch(obj.webSearch);
  let computeMode;
  if (typeof obj.computeMode === 'string' && obj.computeMode.trim() && isValidComputeModeInput(obj.computeMode)) {
    const normalized = normalizeComputeMode(obj.computeMode);
    computeMode = normalized === 'search' ? undefined : normalized;
  }

  return {
    baseModelId,
    thinking,
    webSearch,
    ...(computeMode ? { computeMode } : {}),
  };
}

/**
 * Обновляет выбранную модель (P-004.1). Если передан thinking-ID и `thinking` не указан явно,
 * включает `thinking` только если каталог подтверждает thinking-вариант.
 * @param {ModelSelection} current
 * @param {string} modelId
 * @param {boolean | undefined} thinking
 * @param {import('@perkilo/models-catalog').ModelCatalog} [catalog]
 * @returns {ModelSelection}
 */
export function setSelectedModel(current, modelId, thinking, catalog) {
  const trimmed = typeof modelId === 'string' ? modelId.trim() : '';
  if (!trimmed) {
    return { ...current };
  }
  const baseModelId = catalog ? catalog.getBaseModelId(trimmed) : trimmed;
  const inferredThinking = thinking !== undefined
    ? Boolean(thinking)
    : (catalog ? catalog.isThinkingModelId(trimmed) : current.thinking);
  const catalogEntry = catalog?.getModelById(baseModelId);
  const nextThinking = catalogEntry
    ? Boolean(inferredThinking && catalogEntry.supportsThinking)
    : inferredThinking;

  return {
    ...current,
    baseModelId,
    thinking: nextThinking,
  };
}

/**
 * @param {ModelSelection} current
 * @param {boolean} value
 * @returns {ModelSelection}
 */
export function setThinkingEnabled(current, value) {
  return {
    ...current,
    thinking: Boolean(value),
  };
}

/**
 * @param {ModelSelection} current
 * @param {boolean | null | undefined} value
 * @returns {ModelSelection}
 */
export function setWebSearchMode(current, value) {
  return {
    ...current,
    webSearch: value === null || value === undefined ? null : Boolean(value),
  };
}

/**
 * @param {ModelSelection} current
 * @param {string | null | undefined} mode
 * @returns {ModelSelection}
 */
export function setComputeModeSelection(current, mode) {
  if (!mode || !isValidComputeModeInput(mode)) {
    const next = { ...current };
    delete next.computeMode;
    return next;
  }
  const normalized = normalizeComputeMode(mode);
  if (normalized === 'search') {
    const next = { ...current };
    delete next.computeMode;
    return next;
  }
  return {
    ...current,
    computeMode: normalized,
  };
}

/**
 * Разрешает эффективные параметры запроса с учётом каталога.
 * @param {import('@perkilo/models-catalog').ModelCatalog} catalog
 * @param {ModelSelection} selection
 */
export function resolveSelectionForRequest(catalog, selection) {
  const normalized = normalizeModelSelection(selection, catalog);
  const resolved = catalog.resolve(normalized.baseModelId, normalized.thinking);
  const route = resolveComputeRoute(
    catalog,
    normalized.baseModelId,
    normalized.thinking,
    normalized.computeMode
  );
  const sources = normalized.webSearch === true
    ? ['web']
    : normalized.webSearch === false
      ? []
      : null;

  return {
    selection: normalized,
    known: resolved.known,
    label: catalog.getModelLabel(route.modelId, normalized.thinking),
    route,
    webSearch: normalized.webSearch,
    sources,
  };
}
