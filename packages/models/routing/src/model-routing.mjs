/**
 * Ролевая маршрутизация моделей (Multi-Model Action Routing).
 * Адаптация `src/core/modelRouting.ts` и обработчиков `controller.ts:1716-1740`
 * (PerplexiCode-Kilo 4.5.2, MIT).
 *
 * Инварианты (P-005.1):
 *  - `resetModelRoutingRoles` очищает только `roles: {}`, сохраняя `enabled` (без скрытого выключения);
 *  - `applyModelRoutingPreset` включает `enabled: true` и заполняет роли пресета;
 *  - приоритет разрешения: `subagentModelId` -> `routing.enabled ? role : base` -> `subtask` -> `baseSelection`.
 */

import { isValidComputeModeInput, normalizeComputeMode, getComputeModeOption } from '@perkilo/models-selection';

/**
 * @typedef {'architect' | 'code' | 'debug' | 'review' | 'ask' | 'orchestrator' | 'subtask' | 'quickEdit' | 'compact'} ModelActionRole
 * @typedef {{
 *   id: ModelActionRole,
 *   label: string,
 *   shortLabel: string,
 *   description: string,
 *   category: 'mode' | 'action'
 * }} ModelActionRoleMeta
 * @typedef {{ modelId?: string, thinking?: boolean, computeMode?: string }} ModelRouteRule
 * @typedef {{ enabled: boolean, roles: Partial<Record<ModelActionRole, ModelRouteRule>> }} ModelRoutingConfig
 * @typedef {{
 *   id: 'balanced' | 'flagship' | 'speed',
 *   name: string,
 *   requiredPlan: 'pro' | 'max',
 *   description: string,
 *   roles: Partial<Record<ModelActionRole, ModelRouteRule>>
 * }} ModelRoutingPreset
 */

/** @type {ModelActionRoleMeta[]} */
export const MODEL_ACTION_ROLES = [
  { id: 'architect', label: 'Architect / Plan', shortLabel: 'Architect', description: 'System design, planning and specifications (Architect mode)', category: 'mode' },
  { id: 'code', label: 'Code / Implement', shortLabel: 'Code', description: 'Writing, modifying and refactoring code (Code mode)', category: 'mode' },
  { id: 'debug', label: 'Debug / Diagnose', shortLabel: 'Debug', description: 'Root-cause investigation, logs and bug fixing (Debug mode)', category: 'mode' },
  { id: 'review', label: 'Code Review', shortLabel: 'Review', description: 'Review mode and default reviewer for pre-completion Cross-Model Review', category: 'mode' },
  { id: 'ask', label: 'Ask / Explain', shortLabel: 'Ask', description: 'Questions, explanations and documentation lookups (Ask mode)', category: 'mode' },
  { id: 'orchestrator', label: 'Orchestrator', shortLabel: 'Orchestrator', description: 'Task decomposition and multi-agent coordination (Orchestrator mode)', category: 'mode' },
  { id: 'subtask', label: 'Subagents (default)', shortLabel: 'Subagent', description: 'Fallback model for delegated subtasks when target mode has no override', category: 'action' },
  { id: 'quickEdit', label: 'Quick Edit (Cmd/Ctrl+I)', shortLabel: 'Quick Edit', description: 'Fast inline selection edits directly in the editor', category: 'action' },
  { id: 'compact', label: 'Compact (/compact)', shortLabel: 'Compact', description: 'Summarizing long conversations to reclaim prompt budget', category: 'action' },
];

/** @type {ModelActionRole[]} */
export const MODEL_ACTION_ROLE_IDS = MODEL_ACTION_ROLES.map((r) => r.id);

const MODE_ROLE_SET = new Set(['architect', 'code', 'debug', 'review', 'ask', 'orchestrator']);

/** @type {ModelRoutingPreset[]} */
export const MODEL_ROUTING_PRESETS = [
  {
    id: 'balanced',
    name: 'Balanced (Pro)',
    requiredPlan: 'pro',
    description: 'GPT-6.2 Sol Thinking for planning, orchestration and review; Claude Sonnet 5.5 for coding and debugging; Gemini 4 Neon for Ask and compaction.',
    roles: {
      architect: { modelId: 'gpt6_2_sol', thinking: true },
      orchestrator: { modelId: 'gpt6_2_sol', thinking: true },
      code: { modelId: 'claude55sonnet', thinking: false },
      debug: { modelId: 'claude55sonnet', thinking: true },
      review: { modelId: 'gpt6_2_sol', thinking: true },
      ask: { modelId: 'geminineon', thinking: false },
      subtask: { modelId: 'claude55sonnet', thinking: false },
      quickEdit: { modelId: 'claude55sonnet', thinking: false },
      compact: { modelId: 'geminineon', thinking: false },
    },
  },
  {
    id: 'flagship',
    name: 'Flagship (Max)',
    requiredPlan: 'max',
    description: 'Claude Opus 5.5 Thinking for architecture; GPT-6.2 Astra Thinking for orchestration, debugging and cross-family review; Claude Sonnet 5.5 for coding; Gemini for Ask and compaction.',
    roles: {
      architect: { modelId: 'claude55opus', thinking: true },
      orchestrator: { modelId: 'gpt6_2_astra', thinking: true },
      code: { modelId: 'claude55sonnet', thinking: false },
      debug: { modelId: 'gpt6_2_astra', thinking: true },
      review: { modelId: 'gpt6_2_astra', thinking: true },
      ask: { modelId: 'gemini4carbon', thinking: false },
      subtask: { modelId: 'claude55sonnet', thinking: false },
      quickEdit: { modelId: 'claude55sonnet', thinking: false },
      compact: { modelId: 'geminineon', thinking: false },
    },
  },
  {
    id: 'speed',
    name: 'Speed & Quota Saver',
    requiredPlan: 'pro',
    description: 'Reserves Thinking models for Architect and Debug while running Code, Ask, Quick Edit and Compact on fast low-overhead models.',
    roles: {
      architect: { modelId: 'claude55sonnet', thinking: true },
      orchestrator: { modelId: 'claude55sonnet', thinking: false },
      code: { modelId: 'claude55sonnet', thinking: false },
      debug: { modelId: 'gpt6_2_sol', thinking: true },
      review: { modelId: 'gpt6_2_sol', thinking: false },
      ask: { modelId: 'turbo', thinking: false },
      subtask: { modelId: 'geminineon', thinking: false },
      quickEdit: { modelId: 'geminineon', thinking: false },
      compact: { modelId: 'turbo', thinking: false },
    },
  },
];

/** @returns {ModelRoutingConfig} */
export function defaultModelRouting() {
  return { enabled: false, roles: {} };
}

/**
 * @param {string | undefined} value
 * @returns {value is ModelActionRole}
 */
export function isModelActionRole(value) {
  return Boolean(value && MODEL_ACTION_ROLE_IDS.includes(/** @type {ModelActionRole} */ (value)));
}

const ROLE_ALIASES = /** @type {Record<string, ModelActionRole>} */ ({
  architect: 'architect', plan: 'architect', planner: 'architect', planning: 'architect',
  code: 'code', coding: 'code', implement: 'code',
  debug: 'debug', debugging: 'debug',
  review: 'review', reviewer: 'review',
  ask: 'ask', explain: 'ask', qa: 'ask',
  orchestrator: 'orchestrator', orchestrate: 'orchestrator',
  subtask: 'subtask', subtasks: 'subtask', subagent: 'subtask', subagents: 'subtask',
  quickedit: 'quickEdit', inline: 'quickEdit',
  compact: 'compact', compaction: 'compact', summarize: 'compact',
});

/**
 * @param {string} raw
 * @returns {ModelActionRole | undefined}
 */
export function normalizeRoleKey(raw) {
  const key = String(raw ?? '').trim();
  if (isModelActionRole(key)) return key;
  return ROLE_ALIASES[key.toLowerCase().replace(/[\s_-]+/g, '')];
}

/**
 * @param {string | undefined} modeSlug
 * @returns {ModelActionRole | undefined}
 */
export function roleForModeSlug(modeSlug) {
  if (!modeSlug) return undefined;
  const lower = modeSlug.trim().toLowerCase();
  return MODE_ROLE_SET.has(lower) ? /** @type {ModelActionRole} */ (lower) : undefined;
}

/**
 * @param {string | undefined} id
 * @returns {ModelRoutingPreset | undefined}
 */
export function getModelRoutingPreset(id) {
  if (!id) return undefined;
  const lower = id.trim().toLowerCase();
  return MODEL_ROUTING_PRESETS.find((preset) => preset.id === lower);
}

/**
 * @param {string} id
 * @returns {ModelRoutingConfig | undefined}
 */
export function applyModelRoutingPreset(id) {
  const preset = getModelRoutingPreset(id);
  if (!preset) return undefined;
  /** @type {Partial<Record<ModelActionRole, ModelRouteRule>>} */
  const roles = {};
  for (const [role, rule] of Object.entries(preset.roles)) {
    roles[/** @type {ModelActionRole} */ (role)] = { ...rule };
  }
  return { enabled: true, roles };
}

/**
 * Очищает переопределения ролей, не выключая мастер-переключатель `enabled` (P-005.1).
 * @param {ModelRoutingConfig | undefined} current
 * @returns {ModelRoutingConfig}
 */
export function resetModelRoutingRoles(current) {
  return {
    enabled: Boolean(current?.enabled),
    roles: {},
  };
}

/**
 * @param {ModelRouteRule | undefined} rule
 * @returns {boolean}
 */
export function isRuleEmpty(rule) {
  if (!rule) return true;
  return !rule.modelId && rule.thinking === undefined && !rule.computeMode;
}

/**
 * @param {unknown} raw
 * @returns {ModelRouteRule | undefined}
 */
export function normalizeModelRouteRule(raw) {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed || trimmed === 'inherit' || trimmed === 'default' || trimmed === 'none') {
      return undefined;
    }
    let rest = trimmed;
    /** @type {string | undefined} */
    let computeMode;
    const atIndex = rest.lastIndexOf('@');
    if (atIndex >= 0) {
      const candidateCompute = rest.slice(atIndex + 1).trim();
      if (isValidComputeModeInput(candidateCompute)) {
        computeMode = normalizeComputeMode(candidateCompute);
        rest = rest.slice(0, atIndex).trim();
      }
    }
    /** @type {boolean | undefined} */
    let thinking;
    const colonIndex = rest.indexOf(':');
    /** @type {string | undefined} */
    let modelId = rest || undefined;
    if (colonIndex >= 0) {
      modelId = rest.slice(0, colonIndex).trim() || undefined;
      const flag = rest.slice(colonIndex + 1).trim().toLowerCase();
      if (['thinking', 'think', 'on', 'true'].includes(flag)) thinking = true;
      else if (['nothink', 'nothinking', 'no-thinking', 'off', 'false'].includes(flag)) thinking = false;
    }
    if (modelId === 'inherit' || modelId === 'default') modelId = undefined;
    /** @type {ModelRouteRule} */
    const rule = {};
    if (modelId) rule.modelId = modelId;
    if (thinking !== undefined) rule.thinking = thinking;
    if (computeMode) rule.computeMode = computeMode;
    return isRuleEmpty(rule) ? undefined : rule;
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  /** @type {ModelRouteRule} */
  const rule = {};
  if (typeof obj.modelId === 'string' && obj.modelId.trim()) rule.modelId = obj.modelId.trim();
  else if (typeof obj.model === 'string' && obj.model.trim()) rule.modelId = obj.model.trim();
  if (typeof obj.thinking === 'boolean') rule.thinking = obj.thinking;
  if (typeof obj.computeMode === 'string' && obj.computeMode.trim() && isValidComputeModeInput(obj.computeMode)) {
    rule.computeMode = normalizeComputeMode(obj.computeMode);
  }
  return isRuleEmpty(rule) ? undefined : rule;
}

/**
 * @param {unknown} raw
 * @returns {ModelRoutingConfig}
 */
export function normalizeModelRouting(raw) {
  const out = defaultModelRouting();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const obj = /** @type {Record<string, unknown>} */ (raw);
  if (typeof obj.enabled === 'boolean') out.enabled = obj.enabled;
  const rawRoles = obj.roles && typeof obj.roles === 'object' && !Array.isArray(obj.roles)
    ? /** @type {Record<string, unknown>} */ (obj.roles)
    : obj;
  for (const [key, value] of Object.entries(rawRoles)) {
    if (key === 'enabled' || key === 'roles') continue;
    const role = normalizeRoleKey(key);
    if (!role) continue;
    const rule = normalizeModelRouteRule(value);
    if (rule) out.roles[role] = rule;
  }
  return out;
}

/**
 * @param {ModelRoutingConfig | undefined} base
 * @param {unknown} incoming
 * @returns {ModelRoutingConfig}
 */
export function mergeModelRouting(base, incoming) {
  /** @type {ModelRoutingConfig} */
  const merged = {
    enabled: base?.enabled ?? false,
    roles: { ...(base?.roles || {}) },
  };
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return merged;
  const obj = /** @type {Record<string, unknown>} */ (incoming);
  if (typeof obj.enabled === 'boolean') merged.enabled = obj.enabled;
  const rawRoles = obj.roles && typeof obj.roles === 'object' && !Array.isArray(obj.roles)
    ? /** @type {Record<string, unknown>} */ (obj.roles)
    : obj;
  for (const [key, value] of Object.entries(rawRoles)) {
    if (key === 'enabled' || key === 'roles') continue;
    const role = normalizeRoleKey(key);
    if (!role) continue;
    if (value === null || value === '' || value === 'inherit') {
      delete merged.roles[role];
      continue;
    }
    const rule = normalizeModelRouteRule(value);
    if (rule) merged.roles[role] = rule;
  }
  return merged;
}

/**
 * @param {string} spec
 * @returns {Array<{ role: ModelActionRole, rule: ModelRouteRule | undefined }>}
 */
export function parseModelRouteEntries(spec) {
  /** @type {Array<{ role: ModelActionRole, rule: ModelRouteRule | undefined }>} */
  const out = [];
  for (const part of spec.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) {
      throw new Error(`Invalid --model-route '${trimmed}'. Expected role=model[:thinking][@compute].`);
    }
    const rawRole = trimmed.slice(0, eq).trim();
    const rawRule = trimmed.slice(eq + 1).trim();
    const role = normalizeRoleKey(rawRole);
    if (!role) {
      throw new Error(`Unknown routing role '${rawRole}'. Valid roles: ${MODEL_ACTION_ROLE_IDS.join(', ')}.`);
    }
    out.push({ role, rule: normalizeModelRouteRule(rawRule) });
  }
  return out;
}

/**
 * @param {import('@perkilo/models-selection').ModelSelection} base
 * @param {ModelRouteRule} rule
 * @param {import('@perkilo/models-catalog').ModelCatalog} [catalog]
 * @returns {import('@perkilo/models-selection').ModelSelection}
 */
function applyRuleToSelection(base, rule, catalog) {
  const baseModelId = rule.modelId || base.baseModelId;
  const catalogEntry = catalog?.getModelById(baseModelId);
  const rawThinking = rule.thinking !== undefined ? rule.thinking : base.thinking;
  const thinking = catalogEntry ? Boolean(rawThinking && catalogEntry.supportsThinking) : Boolean(rawThinking);
  const computeMode = rule.computeMode !== undefined
    ? (rule.computeMode === 'search' ? undefined : rule.computeMode)
    : base.computeMode;
  return {
    baseModelId,
    thinking,
    webSearch: base.webSearch,
    ...(computeMode ? { computeMode } : {}),
  };
}

/**
 * Разрешает эффективный выбор модели для конкретного действия или режима.
 * @param {{
 *   baseSelection: import('@perkilo/models-selection').ModelSelection,
 *   routing?: ModelRoutingConfig,
 *   role?: ModelActionRole,
 *   mode?: string,
 *   isSubtask?: boolean,
 *   subagentModelId?: string,
 *   catalog?: import('@perkilo/models-catalog').ModelCatalog
 * }} options
 */
export function resolveActionModelSelection(options) {
  const { baseSelection, routing, isSubtask, catalog } = options;
  const effectiveRole = options.role || roleForModeSlug(options.mode);

  const subagentModel = options.subagentModelId?.trim();
  if (subagentModel) {
    return {
      selection: applyRuleToSelection(baseSelection, { modelId: subagentModel }, catalog),
      routed: true,
      source: /** @type {const} */ ('subagent'),
      role: effectiveRole,
      matchedRule: /** @type {ModelRouteRule} */ ({ modelId: subagentModel }),
    };
  }

  if (!routing?.enabled) {
    return { selection: baseSelection, routed: false, source: /** @type {const} */ ('default'), role: effectiveRole };
  }

  if (effectiveRole) {
    const roleRule = routing.roles?.[effectiveRole];
    if (roleRule && !isRuleEmpty(roleRule)) {
      return {
        selection: applyRuleToSelection(baseSelection, roleRule, catalog),
        routed: true,
        source: /** @type {const} */ ('role'),
        role: effectiveRole,
        matchedRule: roleRule,
      };
    }
  }

  if (isSubtask) {
    const subtaskRule = routing.roles?.subtask;
    if (subtaskRule && !isRuleEmpty(subtaskRule)) {
      return {
        selection: applyRuleToSelection(baseSelection, subtaskRule, catalog),
        routed: true,
        source: /** @type {const} */ ('subtask'),
        role: /** @type {ModelActionRole} */ ('subtask'),
        matchedRule: subtaskRule,
      };
    }
  }

  return { selection: baseSelection, routed: false, source: /** @type {const} */ ('default'), role: effectiveRole };
}

/**
 * @param {ModelRouteRule | undefined} rule
 * @param {import('@perkilo/models-catalog').ModelCatalog} [catalog]
 * @returns {string}
 */
export function formatModelRouteRule(rule, catalog) {
  if (!rule || isRuleEmpty(rule)) return 'inherit';
  /** @type {string[]} */
  const parts = [];
  if (rule.modelId) {
    const label = catalog ? catalog.getModelLabel(rule.modelId, rule.thinking === true) : rule.modelId;
    parts.push(label);
    if (rule.thinking === false) parts.push('no thinking');
  } else if (rule.thinking !== undefined) {
    parts.push(rule.thinking ? 'thinking on' : 'thinking off');
  }
  if (rule.computeMode) {
    parts.push(getComputeModeOption(rule.computeMode).shortLabel);
  }
  return parts.join(' · ');
}

/**
 * @param {ModelRoutingConfig | undefined} routing
 * @returns {number}
 */
export function countConfiguredRoutes(routing) {
  if (!routing?.roles) return 0;
  return MODEL_ACTION_ROLE_IDS.filter((role) => !isRuleEmpty(routing.roles[role])).length;
}

/**
 * @param {ModelRoutingConfig | undefined} routing
 * @param {import('@perkilo/models-catalog').ModelCatalog} [catalog]
 * @returns {string}
 */
export function formatModelRoutingSummary(routing, catalog) {
  if (!routing?.enabled) {
    const count = countConfiguredRoutes(routing);
    return count > 0 ? `off (${count} role override(s) saved)` : 'off';
  }
  const entries = MODEL_ACTION_ROLE_IDS
    .map((role) => {
      const rule = routing.roles[role];
      return !isRuleEmpty(rule) ? `${role}=${formatModelRouteRule(rule, catalog)}` : undefined;
    })
    .filter((entry) => Boolean(entry));
  if (entries.length === 0) return 'on (all roles inherit picker)';
  return `on (${entries.join(', ')})`;
}
