/**
 * Нормализация снимка конфигурации моделей Perplexity.
 * Адаптация `normalizeModelsConfigPayload` и вспомогательных функций из
 * `src/api/modelsConfigFetcher.ts` (PerplexiCode-Kilo 4.5.2, MIT) без сетевой части и без cookie.
 * Добавлены жёсткие лимиты на число и длину записей (защита от раздутого/враждебного ответа).
 */

export const MAX_MODEL_DEFINITIONS = 2000;
export const MAX_CONFIG_ENTRIES = 500;
export const MAX_STRING_CHARS = 512;

export const SEARCH_MODES = Object.freeze([
  'search',
  'research',
  'agentic_research',
  'studio',
  'study',
  'document_review',
  'browser_agent',
  'asi',
]);
const HARNESS_KEYS = /** @type {const} */ (['light', 'standard', 'high', 'ultra']);

/**
 * @typedef {{ label: string, description?: string | null, mode: string, provider?: string | null }} ModelDefinition
 * @typedef {{
 *   label: string,
 *   description?: string | null,
 *   subheading?: string | null,
 *   has_new_tag?: boolean,
 *   subscription_tier?: string | null,
 *   non_reasoning_model?: string | null,
 *   reasoning_model?: string | null,
 *   text_only_model?: boolean
 * }} ModelConfigEntry
 * @typedef {{ orchestrator_model: string, orchestrator_effort?: string | null, label: string, description?: string | null }} HarnessEntry
 * @typedef {{
 *   fetchedAt?: string,
 *   config_schema?: string,
 *   models: Record<string, ModelDefinition>,
 *   config: ModelConfigEntry[],
 *   default_models?: Record<string, string>,
 *   agentic_research_compare_models?: string[],
 *   computer_harness?: { default_mode?: string, modes?: Record<string, HarnessEntry> }
 * }} ModelsConfigSnapshot
 */

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
function cleanString(value) {
  if (typeof value !== 'string') {
    return undefined;
  }
  const trimmed = value.trim();
  return trimmed.length > MAX_STRING_CHARS ? trimmed.slice(0, MAX_STRING_CHARS) : trimmed;
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
export function normalizeSearchMode(value) {
  const mode = cleanString(value);
  return mode && SEARCH_MODES.includes(mode) ? mode : undefined;
}

/**
 * @param {unknown} value
 * @returns {Record<string, ModelDefinition>}
 */
function normalizeModelsRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  /** @type {Record<string, ModelDefinition>} */
  const models = Object.create(null);
  let count = 0;
  for (const [rawId, rawModel] of Object.entries(value)) {
    const id = cleanString(rawId);
    if (!id || id === '__proto__' || id === 'constructor' || id === 'prototype') {
      continue;
    }
    if (!rawModel || typeof rawModel !== 'object' || Array.isArray(rawModel)) {
      continue;
    }
    const model = /** @type {Record<string, unknown>} */ (rawModel);
    const mode = normalizeSearchMode(model.mode);
    const label = cleanString(model.label) ?? id;
    if (!mode || !label) {
      continue;
    }
    models[id] = {
      label,
      description: cleanString(model.description),
      mode,
      provider: cleanString(model.provider) ?? null,
    };
    count += 1;
    if (count >= MAX_MODEL_DEFINITIONS) {
      break;
    }
  }
  return models;
}

/**
 * @param {unknown} value
 * @returns {ModelConfigEntry[]}
 */
function normalizeConfigEntries(value) {
  if (!Array.isArray(value)) {
    return [];
  }
  /** @type {ModelConfigEntry[]} */
  const out = [];
  for (const entry of value.slice(0, MAX_CONFIG_ENTRIES)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    const record = /** @type {Record<string, unknown>} */ (entry);
    const label = cleanString(record.label);
    if (!label) {
      continue;
    }
    out.push({
      label,
      description: cleanString(record.description),
      subheading: cleanString(record.subheading),
      has_new_tag: record.has_new_tag === true,
      subscription_tier: cleanString(record.subscription_tier),
      non_reasoning_model: cleanString(record.non_reasoning_model),
      reasoning_model: cleanString(record.reasoning_model),
      text_only_model: record.text_only_model === true,
    });
  }
  return out;
}

/**
 * @param {unknown} value
 * @returns {Record<string, string> | undefined}
 */
function normalizeDefaultModels(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  /** @type {Record<string, string>} */
  const normalized = {};
  for (const [mode, modelId] of Object.entries(value)) {
    const normalizedMode = normalizeSearchMode(mode);
    const id = cleanString(modelId);
    if (normalizedMode && id) {
      normalized[normalizedMode] = id;
    }
  }
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/**
 * @param {unknown} value
 * @returns {ModelsConfigSnapshot['computer_harness']}
 */
function normalizeComputerHarness(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  const rawModes =
    record.modes && typeof record.modes === 'object' && !Array.isArray(record.modes)
      ? /** @type {Record<string, unknown>} */ (record.modes)
      : undefined;
  /** @type {Record<string, HarnessEntry>} */
  const modes = {};
  for (const key of HARNESS_KEYS) {
    const entry = rawModes?.[key];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      continue;
    }
    const obj = /** @type {Record<string, unknown>} */ (entry);
    const orchestrator = cleanString(obj.orchestrator_model);
    if (!orchestrator) {
      continue;
    }
    modes[key] = {
      orchestrator_model: orchestrator,
      orchestrator_effort: cleanString(obj.orchestrator_effort) ?? null,
      label: cleanString(obj.label) || key,
      description: cleanString(obj.description) ?? null,
    };
  }
  if (Object.keys(modes).length === 0) {
    return undefined;
  }
  const rawDefault = cleanString(record.default_mode);
  return {
    default_mode: rawDefault && /** @type {readonly string[]} */ (HARNESS_KEYS).includes(rawDefault) ? rawDefault : undefined,
    modes,
  };
}

/**
 * @param {unknown} value
 * @returns {ModelsConfigSnapshot | undefined}
 */
export function normalizeModelsConfigPayload(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return undefined;
  }
  const record = /** @type {Record<string, unknown>} */ (value);
  const models = normalizeModelsRecord(record.models);
  const config = normalizeConfigEntries(record.config);
  if (Object.keys(models).length === 0 && config.length === 0) {
    return undefined;
  }
  const compare = Array.isArray(record.agentic_research_compare_models)
    ? record.agentic_research_compare_models.map(cleanString).filter((e) => typeof e === 'string' && e.length > 0)
    : undefined;
  return {
    config_schema: cleanString(record.config_schema),
    models,
    config,
    default_models: normalizeDefaultModels(record.default_models),
    agentic_research_compare_models: /** @type {string[] | undefined} */ (compare),
    computer_harness: normalizeComputerHarness(record.computer_harness),
  };
}
