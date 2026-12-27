/**
 * Разделение «модель есть в каталоге» и «модель доступна аккаунту» (P-004.1).
 *
 * Каталог (bundled/remote-verified) сообщает только, какие модели существуют. Доступность
 * определяется по безопасным метаданным аккаунтов (`AccountManager.getAvailabilityInputs()`):
 * план, список доступных/заблокированных моделей, флаги возможностей. Оценка не делает сетевых
 * вызовов и никогда не подменяет модель: недоступная модель остаётся выбранной и помечается.
 *
 * Состояния:
 *  - `available`   — хотя бы один пригодный аккаунт подтверждает доступ (список моделей или план);
 *  - `unverified`  — план/список неизвестны: провайдер решит сам; UI обязан показать это явно;
 *  - `unavailable` — ни один аккаунт не подходит; `reasons` объясняет почему.
 */

/** @typedef {import('./catalog-builder.mjs').ModelInfo} ModelInfo */
/**
 * @typedef {{
 *   id: string,
 *   alias?: string,
 *   status?: string,
 *   usable: boolean,
 *   plan: string,
 *   availableModelIds?: string[],
 *   blockedModelIds?: string[],
 *   canUseComputer?: boolean,
 *   canUseLabs?: boolean,
 *   canUseResearch?: boolean,
 *   canUseAgenticResearch?: boolean
 * }} AccountAvailabilityInput
 */

const PLAN_RANK = /** @type {Record<string, number>} */ ({ unknown: -1, free: 0, pro: 1, max: 2, enterprise: 3 });

export const AVAILABILITY_REASON_LABELS = Object.freeze({
  no_accounts: 'Нет подключённых аккаунтов',
  account_unusable: 'Аккаунты отключены, на cooldown или без доступа к секретам',
  blocked_by_account: 'Провайдер отклонил модель для аккаунта',
  not_in_account_models: 'Модель отсутствует в списке доступных аккаунту',
  plan_too_low: 'Нужен более высокий тариф',
  feature_unavailable: 'Режим недоступен аккаунту',
});

/**
 * @param {ModelInfo} model
 * @param {AccountAvailabilityInput} account
 * @returns {{ result: 'ok' | 'unverified' | 'no', reason?: keyof typeof AVAILABILITY_REASON_LABELS, basis?: 'model_list' | 'plan' }}
 */
export function evaluateModelOnAccount(model, account) {
  if (!account.usable) {
    return { result: 'no', reason: 'account_unusable' };
  }
  const ids = [model.id, model.thinkingModelId].filter((v) => typeof v === 'string');
  if (account.blockedModelIds?.some((b) => ids.includes(b))) {
    return { result: 'no', reason: 'blocked_by_account' };
  }
  if (model.searchMode === 'asi' && account.canUseComputer === false) {
    return { result: 'no', reason: 'feature_unavailable' };
  }
  if (model.searchMode === 'studio' && account.canUseLabs === false) {
    return { result: 'no', reason: 'feature_unavailable' };
  }
  if (model.searchMode === 'research' && account.canUseResearch === false) {
    return { result: 'no', reason: 'feature_unavailable' };
  }
  if (model.searchMode === 'agentic_research' && account.canUseAgenticResearch === false) {
    return { result: 'no', reason: 'feature_unavailable' };
  }
  if (Array.isArray(account.availableModelIds) && account.availableModelIds.length > 0) {
    return account.availableModelIds.some((id) => ids.includes(id))
      ? { result: 'ok', basis: 'model_list' }
      : { result: 'no', reason: 'not_in_account_models' };
  }
  const rank = PLAN_RANK[account.plan] ?? -1;
  const required = PLAN_RANK[model.requiredPlan] ?? 0;
  if (rank < 0) {
    return required <= 0 ? { result: 'ok', basis: 'plan' } : { result: 'unverified' };
  }
  return rank >= required ? { result: 'ok', basis: 'plan' } : { result: 'no', reason: 'plan_too_low' };
}

/**
 * @param {ModelInfo} model
 * @param {AccountAvailabilityInput[]} accounts
 */
export function evaluateModelAvailability(model, accounts) {
  /** @type {string[]} */
  const availableOn = [];
  /** @type {string[]} */
  const unverifiedOn = [];
  /** @type {Set<keyof typeof AVAILABILITY_REASON_LABELS>} */
  const reasons = new Set();
  if (accounts.length === 0) {
    reasons.add('no_accounts');
  }
  for (const account of accounts) {
    const verdict = evaluateModelOnAccount(model, account);
    if (verdict.result === 'ok') availableOn.push(account.id);
    else if (verdict.result === 'unverified') unverifiedOn.push(account.id);
    else if (verdict.reason) reasons.add(verdict.reason);
  }
  const state = availableOn.length > 0 ? 'available' : unverifiedOn.length > 0 ? 'unverified' : 'unavailable';
  const reasonList = state === 'unavailable' ? [...reasons] : [];
  return {
    inCatalog: true,
    state: /** @type {'available' | 'unverified' | 'unavailable'} */ (state),
    availableOn,
    unverifiedOn,
    reasons: reasonList,
    reasonLabels: reasonList.map((r) => AVAILABILITY_REASON_LABELS[r]),
    requiredPlan: model.requiredPlan,
  };
}

/**
 * Каталог с отдельным полем доступности (безопасный DTO для UI).
 * @param {import('./model-catalog.mjs').ModelCatalog} catalog
 * @param {AccountAvailabilityInput[]} accounts
 */
export function listModelsWithAvailability(catalog, accounts) {
  return catalog.models.map((model) => ({
    id: model.id,
    label: model.label,
    category: model.category,
    description: model.description,
    provider: model.provider ?? null,
    searchMode: model.searchMode,
    requestMode: model.requestMode,
    quotaBucket: model.quotaBucket,
    requiredPlan: model.requiredPlan,
    supportsThinking: model.supportsThinking,
    thinkingModelId: model.thinkingModelId,
    surfaced: model.surfaced !== false,
    isNew: model.isNew === true,
    availability: evaluateModelAvailability(model, accounts),
  }));
}
