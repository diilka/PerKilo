/**
 * Построение каталога моделей из снимка конфигурации.
 * Адаптация `buildModelsFromConfig`, `buildBestModelFromConfig` и вспомогательных функций из
 * `src/api/modelCatalog.ts` (PerplexiCode-Kilo 4.5.2, MIT).
 *
 * Отличия: категории/сортировка сохранены; шаблоны `MODEL_TEMPLATES` (устаревшие алиасы)
 * не переносятся — вместо них минимальный явный `LEGACY_MODEL_ALIASES`; если конфигурация не дала
 * ни одной модели, возвращается только `BEST_FALLBACK_MODEL` (а не «угаданные» модели).
 */

/**
 * @typedef {{
 *   id: string,
 *   label: string,
 *   category: string,
 *   description: string,
 *   searchMode: string,
 *   requestMode: 'CONCISE' | 'COPILOT' | 'ASI',
 *   quotaBucket: string,
 *   requiredPlan: 'free' | 'pro' | 'max' | 'enterprise' | 'unknown',
 *   supportsThinking: boolean,
 *   thinkingModelId?: string,
 *   provider?: string | null,
 *   sortOrder?: number,
 *   surfaced?: boolean,
 *   isNew?: boolean
 * }} ModelInfo
 */

/** @type {ModelInfo} */
export const BEST_FALLBACK_MODEL = Object.freeze({
  id: 'turbo',
  label: 'Best',
  category: 'Featured Search Models',
  description: 'Automatically selects the best Perplexity model for the query.',
  searchMode: 'search',
  requestMode: 'CONCISE',
  quotaBucket: 'free_queries',
  requiredPlan: 'free',
  supportsThinking: false,
  provider: 'PERPLEXITY',
  sortOrder: 0,
  surfaced: true,
  isNew: false,
});

/** Явные устаревшие алиасы (источник: MODEL_TEMPLATES.aliases для `turbo`). */
export const LEGACY_MODEL_ALIASES = Object.freeze({
  default: 'turbo',
  best: 'turbo',
  baseline: 'turbo',
  pplx_pro: 'turbo',
});

const CATEGORY_ORDER = [
  'Featured Search Models',
  'Perplexity',
  'OpenAI',
  'Anthropic',
  'Google',
  'Moonshot AI',
  'xAI',
  'NVIDIA',
  'Z.ai',
  'Computer Models',
  'Research & Labs',
  'Additional Search Models',
  'Search Models',
  'Max Models',
];

const NON_CHAT_MODEL_IDS = new Set([
  'pplx_pro',
  'pplx_pro_upgraded',
  'chatgpt_tools',
  'claudecode',
  'codex',
  'nanobananapro',
  'nanobanana2',
  'sora2',
  'sora2pro',
  'veo31',
  'veo31fast',
]);

/** @param {string} category */
export function getCategoryOrder(category) {
  const index = CATEGORY_ORDER.indexOf(category);
  return index === -1 ? CATEGORY_ORDER.length : index;
}

/**
 * @param {number | undefined} left
 * @param {number | undefined} right
 */
function compareOptionalNumber(left, right) {
  if (typeof left === 'number' && typeof right === 'number') return left - right;
  if (typeof left === 'number') return -1;
  if (typeof right === 'number') return 1;
  return 0;
}

/**
 * @param {ModelInfo} left
 * @param {ModelInfo} right
 */
export function compareModels(left, right) {
  const sortOrder = compareOptionalNumber(left.sortOrder, right.sortOrder);
  if (sortOrder !== 0) return sortOrder;
  const categoryOrder = getCategoryOrder(left.category) - getCategoryOrder(right.category);
  if (categoryOrder !== 0) return categoryOrder;
  return left.label.localeCompare(right.label);
}

/** @param {Array<string | null | undefined>} values */
function firstNonEmptyString(...values) {
  return values.find((v) => typeof v === 'string' && v.trim().length > 0)?.trim() || '';
}

/** @param {string | null | undefined} value */
function normalizeConfigModelId(value) {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

/**
 * @param {string | null | undefined} value
 * @returns {'free' | 'pro' | 'max' | 'enterprise'}
 */
function normalizeRequiredPlan(value) {
  const normalized = (value || '').trim().toLowerCase();
  if (normalized === 'free' || normalized === 'pro' || normalized === 'max' || normalized === 'enterprise') {
    return normalized;
  }
  return 'pro';
}

/** @param {string} label */
function toFamilyKey(label) {
  return label
    .toLowerCase()
    .replace(/\s+(thinking|low thinking)$/i, '')
    .replace(/\s+\d+(\.\d+)?$/i, '')
    .replace(/[^a-z0-9]+/g, '')
    .trim();
}

/**
 * @param {string} label
 * @param {Map<string, ModelInfo['requiredPlan']>} familyPlanHints
 * @returns {ModelInfo['requiredPlan']}
 */
function inferAdditionalModelPlan(label, familyPlanHints) {
  const hint = familyPlanHints.get(toFamilyKey(label));
  if (hint) return hint;
  return /\bopus\b/i.test(label) ? 'max' : 'pro';
}

/** @param {string | null | undefined} provider */
function getAdditionalCategory(provider) {
  switch ((provider || '').trim().toUpperCase()) {
    case 'PERPLEXITY':
    case 'SONAR':
      return 'Perplexity';
    case 'OPENAI':
      return 'OpenAI';
    case 'ANTHROPIC':
      return 'Anthropic';
    case 'GOOGLE':
      return 'Google';
    case 'MOONSHOT_AI':
      return 'Moonshot AI';
    case 'XAI':
      return 'xAI';
    case 'NVIDIA':
      return 'NVIDIA';
    case 'ZAI':
      return 'Z.ai';
    default:
      return 'Additional Search Models';
  }
}

/** @param {string} modelId */
function looksLikeInternalModel(modelId) {
  const lowered = modelId.toLowerCase();
  return lowered.includes('internal_testing') || NON_CHAT_MODEL_IDS.has(lowered);
}

/**
 * @param {Record<string, import('./config-normalizer.mjs').ModelDefinition>} defs
 * @param {string | undefined} defaultSearchModelId
 * @returns {ModelInfo | undefined}
 */
function buildBestModelFromConfig(defs, defaultSearchModelId) {
  const preferred = [normalizeConfigModelId(defaultSearchModelId), 'turbo', 'pplx_pro', 'pplx_pro_upgraded'].filter(
    (e) => typeof e === 'string' && e.length > 0
  );
  const definitionId = preferred.find((c) => defs[/** @type {string} */ (c)]?.mode === 'search');
  if (!definitionId) return undefined;
  const definition = defs[definitionId];
  return {
    id: defs.turbo?.mode === 'search' ? 'turbo' : definitionId,
    label: 'Best',
    category: 'Featured Search Models',
    description: firstNonEmptyString(definition.description, BEST_FALLBACK_MODEL.description),
    searchMode: 'search',
    requestMode: 'CONCISE',
    quotaBucket: 'free_queries',
    requiredPlan: 'free',
    supportsThinking: false,
    provider: definition.provider || 'PERPLEXITY',
    surfaced: true,
    isNew: false,
  };
}

/**
 * @param {import('./config-normalizer.mjs').ModelsConfigSnapshot} modelsConfig
 * @returns {ModelInfo[]}
 */
export function buildModelsFromConfig(modelsConfig) {
  const defs = modelsConfig.models || {};
  /** @type {Map<string, ModelInfo>} */
  const models = new Map();
  const represented = new Set();
  /** @type {Map<string, ModelInfo['requiredPlan']>} */
  const familyPlanHints = new Map();
  let order = 0;

  const best = buildBestModelFromConfig(defs, modelsConfig.default_models?.search);
  if (best) {
    models.set(best.id, { ...best, sortOrder: order++ });
    for (const aliasId of ['turbo', 'pplx_pro', 'pplx_pro_upgraded']) {
      if (defs[aliasId]?.mode === 'search') represented.add(aliasId);
    }
    familyPlanHints.set(toFamilyKey(best.label), best.requiredPlan);
  }

  for (const entry of modelsConfig.config || []) {
    const nonReasoningId = normalizeConfigModelId(entry.non_reasoning_model);
    const reasoningId = normalizeConfigModelId(entry.reasoning_model);
    const primaryId = nonReasoningId || reasoningId;
    if (!primaryId) continue;
    const primaryDef = defs[primaryId];
    const reasoningDef = reasoningId ? defs[reasoningId] : undefined;
    const mode = primaryDef?.mode || reasoningDef?.mode;
    if (mode !== 'search') continue;

    const label = firstNonEmptyString(entry.label, primaryDef?.label, reasoningDef?.label, primaryId);
    const description = firstNonEmptyString(
      entry.description,
      primaryDef?.description,
      reasoningDef?.description,
      `${label} on Perplexity.`
    );
    const requiredPlan = normalizeRequiredPlan(entry.subscription_tier);
    familyPlanHints.set(toFamilyKey(label), requiredPlan);

    if (nonReasoningId) {
      models.set(nonReasoningId, {
        id: nonReasoningId,
        label,
        category: 'Featured Search Models',
        description,
        searchMode: 'search',
        requestMode: 'COPILOT',
        quotaBucket: nonReasoningId === 'turbo' ? 'free_queries' : 'pro_search',
        requiredPlan,
        supportsThinking: Boolean(reasoningId),
        thinkingModelId: reasoningId || undefined,
        provider: primaryDef?.provider || reasoningDef?.provider || null,
        sortOrder: order++,
        surfaced: true,
        isNew: entry.has_new_tag === true,
      });
      represented.add(nonReasoningId);
      if (reasoningId) represented.add(reasoningId);
      continue;
    }
    if (!reasoningId) continue;
    models.set(reasoningId, {
      id: reasoningId,
      label,
      category: 'Featured Search Models',
      description,
      searchMode: 'search',
      requestMode: 'COPILOT',
      quotaBucket: 'pro_search',
      requiredPlan,
      supportsThinking: false,
      provider: reasoningDef?.provider || primaryDef?.provider || null,
      sortOrder: order++,
      surfaced: true,
      isNew: entry.has_new_tag === true,
    });
    represented.add(reasoningId);
  }

  const additional = Object.entries(defs)
    .filter(([id, def]) => def.mode === 'search' && !represented.has(id) && !looksLikeInternalModel(id))
    .sort((l, r) => l[1].label.localeCompare(r[1].label));
  const seenLabels = new Set([...models.values()].map((m) => m.label.toLowerCase()));
  for (const [id, def] of additional) {
    const baseLabel = firstNonEmptyString(def.label, id);
    const label = seenLabels.has(baseLabel.toLowerCase()) ? `${baseLabel} (${id})` : baseLabel;
    seenLabels.add(label.toLowerCase());
    models.set(id, {
      id,
      label,
      category: getAdditionalCategory(def.provider),
      description: firstNonEmptyString(def.description, `${label} is available in Perplexity's authenticated model config.`),
      searchMode: 'search',
      requestMode: 'COPILOT',
      quotaBucket: id === 'turbo' ? 'free_queries' : 'pro_search',
      requiredPlan: inferAdditionalModelPlan(label, familyPlanHints),
      supportsThinking: false,
      provider: def.provider || null,
      sortOrder: 1_000 + order++,
      surfaced: false,
      isNew: false,
    });
  }

  const computeDefs = Object.entries(defs)
    .filter(
      ([id, def]) =>
        ['asi', 'research', 'agentic_research', 'studio'].includes(def.mode) &&
        !represented.has(id) &&
        !looksLikeInternalModel(id) &&
        !id.endsWith('_fast') &&
        !id.endsWith('_ultrafast') &&
        id !== 'pplx_asi_glm'
    )
    .sort((l, r) => l[1].label.localeCompare(r[1].label));
  for (const [id, def] of computeDefs) {
    const baseLabel = firstNonEmptyString(def.label, id);
    const isAsi = def.mode === 'asi';
    const displayLabel = isAsi && !/computer/i.test(baseLabel) ? `${baseLabel} (Computer)` : baseLabel;
    const label = seenLabels.has(displayLabel.toLowerCase()) ? `${displayLabel} (${id})` : displayLabel;
    seenLabels.add(label.toLowerCase());
    const quotaBucket = isAsi
      ? 'computer'
      : def.mode === 'studio'
        ? 'labs'
        : def.mode === 'agentic_research'
          ? 'agentic_research'
          : 'research';
    models.set(id, {
      id,
      label,
      category: isAsi ? 'Computer Models' : 'Research & Labs',
      description: firstNonEmptyString(
        def.description,
        isAsi ? `${baseLabel} in Perplexity Computer (ASI) mode.` : `${baseLabel} mode on Perplexity.`
      ),
      searchMode: def.mode,
      requestMode: isAsi ? 'ASI' : 'COPILOT',
      quotaBucket,
      requiredPlan: isAsi || def.mode === 'agentic_research' ? 'max' : 'pro',
      supportsThinking: false,
      provider: def.provider || 'PERPLEXITY',
      sortOrder: 2_000 + order++,
      surfaced: false,
      isNew: false,
    });
  }

  if (models.size === 0) {
    return [{ ...BEST_FALLBACK_MODEL }];
  }
  return [...models.values()].sort(compareModels);
}
