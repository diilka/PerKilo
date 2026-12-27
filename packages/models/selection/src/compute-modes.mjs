/**
 * Режимы вычислений Perplexity (`computeMode`) и построение маршрута запроса.
 * Адаптация `COMPUTE_MODES`, `normalizeComputeMode`, `isValidComputeModeInput`,
 * `getComputeModeOption`, `mapModelToComputerModel`, `mapComputerModelToSearchModel`,
 * `resolveComputeRoute` из `src/api/modelCatalog.ts` (PerplexiCode-Kilo 4.5.2, MIT).
 *
 * Отличие: функции принимают явный экземпляр `ModelCatalog` вместо глобального состояния.
 */

/**
 * @typedef {{ searchMode: string, requestMode: 'CONCISE' | 'COPILOT' | 'ASI', modelId?: string }} ComputeRouteCandidate
 * @typedef {{
 *   id: string,
 *   label: string,
 *   shortLabel: string,
 *   description: string,
 *   searchMode: string,
 *   requestMode: 'CONCISE' | 'COPILOT' | 'ASI',
 *   quotaBucket: string,
 *   requiredPlan: 'free' | 'pro' | 'max',
 *   defaultModelId?: string,
 *   harnessEffort?: string,
 *   fallbackRoutes: ComputeRouteCandidate[]
 * }} ComputeModeOption
 */

/** @type {ComputeModeOption[]} */
export const COMPUTE_MODES = [
  {
    id: 'search', label: 'Search (Standard)', shortLabel: 'Search',
    description: 'Standard Perplexity model query with optional Thinking and web search.',
    searchMode: 'search', requestMode: 'COPILOT', quotaBucket: 'pro_search', requiredPlan: 'free',
    fallbackRoutes: [{ searchMode: 'search', requestMode: 'COPILOT' }],
  },
  {
    id: 'computer', label: 'Computer (Auto)', shortLabel: 'Computer',
    description: 'Perplexity Computer (ASI) compute mode using the ASI variant of your selected model.',
    searchMode: 'asi', requestMode: 'ASI', quotaBucket: 'computer', requiredPlan: 'max', defaultModelId: 'pplx_asi',
    fallbackRoutes: [
      { searchMode: 'asi', requestMode: 'ASI' },
      { searchMode: 'browser_agent', requestMode: 'ASI', modelId: 'comet_browser_agent' },
      { searchMode: 'search', requestMode: 'COPILOT' },
    ],
  },
  {
    id: 'light', label: 'Compute · Light', shortLabel: 'Light',
    description: 'Perplexity Computer harness preset (Claude Sonnet 5.5 · medium effort).',
    searchMode: 'asi', requestMode: 'ASI', quotaBucket: 'computer', requiredPlan: 'max',
    defaultModelId: 'pplx_asi_sonnet', harnessEffort: 'medium',
    fallbackRoutes: [
      { searchMode: 'asi', requestMode: 'ASI', modelId: 'pplx_asi_sonnet' },
      { searchMode: 'browser_agent', requestMode: 'ASI', modelId: 'comet_browser_agent_sonnet' },
      { searchMode: 'search', requestMode: 'COPILOT', modelId: 'claude55sonnet' },
    ],
  },
  {
    id: 'standard', label: 'Compute · Standard', shortLabel: 'Standard',
    description: 'Perplexity Computer harness preset (Claude Opus 5.5 · medium effort).',
    searchMode: 'asi', requestMode: 'ASI', quotaBucket: 'computer', requiredPlan: 'max',
    defaultModelId: 'pplx_asi_opus', harnessEffort: 'medium',
    fallbackRoutes: [
      { searchMode: 'asi', requestMode: 'ASI', modelId: 'pplx_asi_opus' },
      { searchMode: 'browser_agent', requestMode: 'ASI', modelId: 'comet_browser_agent_opus' },
      { searchMode: 'search', requestMode: 'COPILOT', modelId: 'claude55opus' },
    ],
  },
  {
    id: 'high', label: 'Compute · High', shortLabel: 'High',
    description: 'Perplexity Computer harness preset (GPT-6.2 Astra · medium effort).',
    searchMode: 'asi', requestMode: 'ASI', quotaBucket: 'computer', requiredPlan: 'max',
    defaultModelId: 'pplx_asi_gpt_6_2_astra', harnessEffort: 'medium',
    fallbackRoutes: [
      { searchMode: 'asi', requestMode: 'ASI', modelId: 'pplx_asi_gpt_6_2_astra' },
      { searchMode: 'browser_agent', requestMode: 'ASI', modelId: 'comet_browser_agent' },
      { searchMode: 'search', requestMode: 'COPILOT', modelId: 'gpt6_2_astra' },
    ],
  },
  {
    id: 'ultra', label: 'Compute · Ultra', shortLabel: 'Ultra',
    description: 'Perplexity Computer harness preset (Claude Fable 5.2 · high effort).',
    searchMode: 'asi', requestMode: 'ASI', quotaBucket: 'computer', requiredPlan: 'max',
    defaultModelId: 'pplx_asi_fable_5', harnessEffort: 'high',
    fallbackRoutes: [
      { searchMode: 'asi', requestMode: 'ASI', modelId: 'pplx_asi_fable_5' },
      { searchMode: 'browser_agent', requestMode: 'ASI', modelId: 'comet_browser_agent_opus' },
      { searchMode: 'search', requestMode: 'COPILOT', modelId: 'claudefable52' },
    ],
  },
  {
    id: 'research', label: 'Deep Research', shortLabel: 'Research',
    description: 'Perplexity Deep Research mode for multi-step investigation and synthesis.',
    searchMode: 'research', requestMode: 'COPILOT', quotaBucket: 'research', requiredPlan: 'pro', defaultModelId: 'pplx_alpha',
    fallbackRoutes: [
      { searchMode: 'research', requestMode: 'COPILOT' },
      { searchMode: 'search', requestMode: 'COPILOT' },
    ],
  },
  {
    id: 'agentic_research', label: 'Agentic Research', shortLabel: 'Agentic Research',
    description: 'Multi-model agentic research synthesis on Perplexity Max.',
    searchMode: 'agentic_research', requestMode: 'COPILOT', quotaBucket: 'agentic_research', requiredPlan: 'max',
    defaultModelId: 'pplx_agentic_research',
    fallbackRoutes: [
      { searchMode: 'agentic_research', requestMode: 'COPILOT', modelId: 'pplx_agentic_research' },
      { searchMode: 'research', requestMode: 'COPILOT', modelId: 'pplx_alpha' },
      { searchMode: 'search', requestMode: 'COPILOT' },
    ],
  },
  {
    id: 'labs', label: 'Labs (Studio)', shortLabel: 'Labs',
    description: 'Perplexity Labs / Studio mode for creating files, apps, and structured artifacts.',
    searchMode: 'studio', requestMode: 'COPILOT', quotaBucket: 'labs', requiredPlan: 'pro', defaultModelId: 'pplx_beta',
    fallbackRoutes: [
      { searchMode: 'studio', requestMode: 'COPILOT' },
      { searchMode: 'search', requestMode: 'COPILOT' },
    ],
  },
];

export const COMPUTE_MODE_IDS = Object.freeze(COMPUTE_MODES.map((m) => m.id));

/** @param {unknown} value */
function toToken(value) {
  return String(value ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
}

const COMPUTE_TOKEN_MAP = /** @type {Record<string, string>} */ ({
  computer: 'computer', compute: 'computer', asi: 'computer', pplx_asi: 'computer',
  light: 'light', compute_light: 'light', computer_light: 'light',
  standard: 'standard', compute_standard: 'standard', computer_standard: 'standard',
  high: 'high', compute_high: 'high', computer_high: 'high',
  ultra: 'ultra', compute_ultra: 'ultra', computer_ultra: 'ultra', max: 'ultra',
  research: 'research', deep_research: 'research',
  agentic_research: 'agentic_research', agentic: 'agentic_research',
  labs: 'labs', studio: 'labs',
  search: 'search', default: 'search', auto: 'search',
});

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isValidComputeModeInput(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(COMPUTE_TOKEN_MAP, toToken(value));
}

/**
 * Нормализует режим. Неизвестное значение трактуется как `search` (как в исходнике); для строгой
 * проверки пользовательского ввода используйте `isValidComputeModeInput`.
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeComputeMode(value) {
  const token = toToken(value);
  return Object.prototype.hasOwnProperty.call(COMPUTE_TOKEN_MAP, token) ? COMPUTE_TOKEN_MAP[token] : 'search';
}

/**
 * @param {unknown} mode
 * @returns {ComputeModeOption}
 */
export function getComputeModeOption(mode) {
  const normalized = normalizeComputeMode(mode);
  return COMPUTE_MODES.find((m) => m.id === normalized) ?? COMPUTE_MODES[0];
}

const CHAT_TO_ASI_MODEL_MAP = /** @type {Record<string, string>} */ ({
  turbo: 'pplx_asi',
  gpt6_2_sol: 'pplx_asi_gpt_6_2_sol', gpt6_2_sol_thinking: 'pplx_asi_gpt_6_2_sol',
  gpt6_1_sol: 'pplx_asi_gpt_6_1_sol', gpt6_1_sol_thinking: 'pplx_asi_gpt_6_1_sol',
  gpt6_2_astra: 'pplx_asi_gpt_6_2_astra', gpt6_2_astra_thinking: 'pplx_asi_gpt_6_2_astra',
  gpt6_astra: 'pplx_asi_astra', gpt6_astra_thinking: 'pplx_asi_astra',
  gemini4carbon: 'pplx_asi_gemini_4_carbon', gemini4carbonthinking: 'pplx_asi_gemini_4_carbon',
  geminineon: 'pplx_asi_gemini_neon', geminineonthinking: 'pplx_asi_gemini_neon',
  gemini4argon: 'pplx_asi_gemini_4_argon', gemini4argonthinking: 'pplx_asi_gemini_4_argon',
  gemini38flash: 'pplx_asi_gemini_3_8_flash', gemini38flashthinking: 'pplx_asi_gemini_3_8_flash',
  claude55sonnet: 'pplx_asi_sonnet', claude55sonnetthinking: 'pplx_asi_sonnet',
  claude55opus: 'pplx_asi_opus', claude55opusthinking: 'pplx_asi_opus',
  claudefable52: 'pplx_asi_fable_5', claudefable52thinking: 'pplx_asi_fable_5',
  claudefable51: 'pplx_asi_fable_5', claudefable51thinking: 'pplx_asi_fable_5',
  kimik3thinking: 'pplx_asi_kimi_k3',
  glm_5_3_thinking: 'pplx_asi_glm',
  grok47: 'pplx_asi_grok', grok47thinking: 'pplx_asi_grok',
});

const ASI_TO_CHAT_MODEL_MAP = /** @type {Record<string, string>} */ ({
  pplx_asi: 'turbo',
  pplx_asi_gpt_6_2_sol: 'gpt6_2_sol',
  pplx_asi_gpt_6_1_sol: 'gpt6_1_sol', pplx_asi_gpt_6_1_sol_fast: 'gpt6_1_sol', pplx_asi_gpt_6_1_sol_ultrafast: 'gpt6_1_sol',
  pplx_asi_gpt_6_2_astra: 'gpt6_2_astra',
  pplx_asi_astra: 'gpt6_astra', pplx_asi_astra_fast: 'gpt6_astra', pplx_asi_astra_ultrafast: 'gpt6_astra',
  pplx_asi_gemini_4_carbon: 'gemini4carbon',
  pplx_asi_gemini_neon: 'geminineon',
  pplx_asi_gemini_4_argon: 'gemini4argon',
  pplx_asi_gemini_3_8_flash: 'gemini38flash',
  pplx_asi_sonnet: 'claude55sonnet',
  pplx_asi_opus: 'claude55opus', pplx_asi_opus_fast: 'claude55opus',
  pplx_asi_fable_5: 'claudefable52',
  pplx_asi_kimi_k3: 'kimik3thinking',
  pplx_asi_glm: 'glm_5_3_thinking', pplx_asi_glm_5_3: 'glm_5_3_thinking',
  pplx_asi_grok: 'grok47',
  pplx_asi_deepseek_v4_pro: 'turbo',
});

/**
 * @param {import('@perkilo/models-catalog').ModelCatalog} catalog
 * @param {string} modelId
 * @returns {string}
 */
export function mapModelToComputerModel(catalog, modelId) {
  const trimmed = modelId.trim();
  if (trimmed.startsWith('pplx_asi')) return trimmed;
  const base = catalog.getBaseModelId(trimmed);
  return CHAT_TO_ASI_MODEL_MAP[trimmed] || CHAT_TO_ASI_MODEL_MAP[base] || 'pplx_asi';
}

/**
 * @param {import('@perkilo/models-catalog').ModelCatalog} catalog
 * @param {string} modelId
 * @param {boolean} [thinking]
 * @returns {string}
 */
export function mapComputerModelToSearchModel(catalog, modelId, thinking = false) {
  const trimmed = modelId.trim();
  const mapped = ASI_TO_CHAT_MODEL_MAP[trimmed];
  if (mapped) return catalog.getResolvedModelId(mapped, thinking);
  if (
    trimmed === 'pplx_alpha' || trimmed === 'pplx_agentic_research' || trimmed === 'pplx_beta' ||
    trimmed.startsWith('comet_browser_agent')
  ) {
    return 'turbo';
  }
  return catalog.getResolvedModelId(trimmed, thinking);
}

/**
 * @typedef {{
 *   computeMode: string,
 *   modelId: string,
 *   fallbackSearchModelId: string,
 *   searchMode: string,
 *   requestMode: 'CONCISE' | 'COPILOT' | 'ASI',
 *   quotaBucket: string,
 *   requiredPlan: string
 * }} ComputeRoute
 */

/**
 * @param {import('@perkilo/models-catalog').ModelCatalog} catalog
 * @param {string} baseModelId
 * @param {boolean} thinking
 * @param {unknown} computeMode
 * @returns {ComputeRoute}
 */
export function resolveComputeRoute(catalog, baseModelId, thinking, computeMode) {
  const modeOption = getComputeModeOption(computeMode);
  const catalogModel = catalog.getModelById(baseModelId);

  if (modeOption.id === 'search') {
    if (catalogModel && catalogModel.searchMode !== 'search') {
      return {
        computeMode:
          catalogModel.searchMode === 'asi' ? 'computer' : catalogModel.searchMode === 'studio' ? 'labs' : 'research',
        modelId: catalogModel.id,
        fallbackSearchModelId: mapComputerModelToSearchModel(catalog, catalogModel.id, thinking),
        searchMode: catalogModel.searchMode,
        requestMode: catalogModel.requestMode,
        quotaBucket: catalogModel.quotaBucket,
        requiredPlan: catalogModel.requiredPlan,
      };
    }
    const resolvedId = catalog.getResolvedModelId(baseModelId, thinking);
    return {
      computeMode: 'search',
      modelId: resolvedId,
      fallbackSearchModelId: resolvedId,
      searchMode: 'search',
      requestMode: resolvedId === 'turbo' ? 'CONCISE' : (catalogModel?.requestMode || 'COPILOT'),
      quotaBucket: resolvedId === 'turbo' ? 'free_queries' : (catalogModel?.quotaBucket || 'pro_search'),
      requiredPlan: catalogModel?.requiredPlan || 'free',
    };
  }

  if (['light', 'standard', 'high', 'ultra'].includes(modeOption.id)) {
    const harness = catalog.config.computer_harness?.modes?.[modeOption.id];
    const modelId = harness?.orchestrator_model || modeOption.defaultModelId || 'pplx_asi';
    return {
      computeMode: modeOption.id,
      modelId,
      fallbackSearchModelId: mapComputerModelToSearchModel(catalog, modelId, thinking),
      searchMode: 'asi',
      requestMode: 'ASI',
      quotaBucket: 'computer',
      requiredPlan: 'max',
    };
  }

  if (modeOption.id === 'computer') {
    const modelId = mapModelToComputerModel(catalog, baseModelId);
    return {
      computeMode: 'computer',
      modelId,
      fallbackSearchModelId: mapComputerModelToSearchModel(catalog, modelId, thinking),
      searchMode: 'asi',
      requestMode: 'ASI',
      quotaBucket: 'computer',
      requiredPlan: 'max',
    };
  }

  if (modeOption.id === 'agentic_research') {
    return {
      computeMode: 'agentic_research',
      modelId: 'pplx_agentic_research',
      fallbackSearchModelId: catalog.getResolvedModelId(baseModelId, thinking),
      searchMode: 'agentic_research',
      requestMode: 'COPILOT',
      quotaBucket: 'agentic_research',
      requiredPlan: 'max',
    };
  }

  if (modeOption.id === 'research') {
    const modelId = baseModelId === 'turbo' || !baseModelId ? 'pplx_alpha' : catalog.getResolvedModelId(baseModelId, thinking);
    return {
      computeMode: 'research',
      modelId,
      fallbackSearchModelId: catalog.getResolvedModelId(baseModelId === 'pplx_alpha' ? 'turbo' : baseModelId, thinking),
      searchMode: 'research',
      requestMode: 'COPILOT',
      quotaBucket: 'research',
      requiredPlan: catalogModel?.requiredPlan === 'max' ? 'max' : 'pro',
    };
  }

  // labs / studio
  const modelId = baseModelId === 'turbo' || !baseModelId ? 'pplx_beta' : catalog.getResolvedModelId(baseModelId, thinking);
  return {
    computeMode: 'labs',
    modelId,
    fallbackSearchModelId: catalog.getResolvedModelId(baseModelId === 'pplx_beta' ? 'turbo' : baseModelId, thinking),
    searchMode: 'studio',
    requestMode: 'COPILOT',
    quotaBucket: 'labs',
    requiredPlan: catalogModel?.requiredPlan === 'max' ? 'max' : 'pro',
  };
}
