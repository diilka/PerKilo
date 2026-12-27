/**
 * Типы безопасных DTO аккаунтов и проверка соответствия аккаунта требованиям запроса.
 * Адаптация `getQuotaItem`, `planSatisfiesRequirement`, `accountCanSatisfyRequirement`,
 * `markModelUnavailable` из `src/api/capabilityFetcher.ts` (PerplexiCode-Kilo 4.5.2, MIT).
 *
 * Отличие: переопределение плана (`planOverride`) вынесено в явный параметр `options.planOverride`,
 * а не в модульное глобальное состояние.
 */

/** @typedef {'active' | 'rate_limited' | 'expired' | 'error' | 'disabled'} AccountStatus */
/** @typedef {'free' | 'pro' | 'max' | 'enterprise' | 'unknown'} AccountPlan */
/** @typedef {'free_queries' | 'pro_search' | 'research' | 'agentic_research' | 'labs' | 'computer' | 'study' | 'document_review'} QuotaBucket */
/** @typedef {{ available: boolean, kind: string, remaining?: number, label?: string }} QuotaSnapshotItem */
/**
 * @typedef {{
 *   fetchedAt?: string,
 *   freeQueries?: QuotaSnapshotItem,
 *   modes?: Record<string, QuotaSnapshotItem>,
 *   sources?: Record<string, QuotaSnapshotItem>
 * }} AccountQuotaSnapshot
 */
/**
 * @typedef {{
 *   fetchedAt?: string,
 *   plan: AccountPlan,
 *   displayName?: string,
 *   email?: string,
 *   canUseComputer?: boolean,
 *   canUseLabs?: boolean,
 *   canUseResearch?: boolean,
 *   canUseAgenticResearch?: boolean,
 *   availableModelIds?: string[],
 *   blockedModelIds?: string[]
 * }} AccountCapabilities
 */
/**
 * Состояние аккаунта в памяти main-процесса: только безопасные метаданные, без секретов.
 * `credentialState` существует лишь в памяти (не сохраняется в accounts.json).
 * @typedef {{
 *   id: string,
 *   alias: string,
 *   status: AccountStatus,
 *   addedAt: string,
 *   lastUsedAt?: string,
 *   queriestoday: number,
 *   queriesTotalLifetime: number,
 *   cooldownUntil?: string,
 *   errorCount: number,
 *   color?: string,
 *   capabilities?: AccountCapabilities,
 *   quotas?: AccountQuotaSnapshot,
 *   credentialState?: 'ok' | 'missing' | 'keychain_locked' | 'keychain_unavailable'
 * }} AccountState
 */
/**
 * @typedef {{
 *   modelId: string,
 *   featureMode: string,
 *   quotaBucket: QuotaBucket,
 *   requiredPlan: AccountPlan
 * }} AccountSelectionRequirements
 */

/** @type {Record<AccountPlan, number>} */
const PLAN_RANK = { unknown: -1, free: 0, pro: 1, max: 2, enterprise: 3 };

/**
 * @param {AccountPlan | undefined} plan
 * @returns {number}
 */
export function planRank(plan) {
  return PLAN_RANK[plan ?? 'unknown'] ?? -1;
}

/**
 * Неизвестный план трактуется разрешительно (сам провайдер отвергнет недоступную модель,
 * а молчаливой подмены модели при этом нет — см. @perkilo/models-selection).
 * @param {AccountPlan | undefined} plan
 * @param {AccountPlan} requiredPlan
 * @param {AccountPlan} [planOverride]
 * @returns {boolean}
 */
export function planSatisfiesRequirement(plan, requiredPlan, planOverride) {
  const effective = planOverride && planOverride !== 'unknown' ? planOverride : (plan ?? 'unknown');
  if (effective === 'unknown') {
    return true;
  }
  return planRank(effective) >= planRank(requiredPlan);
}

/**
 * @param {AccountState} account
 * @param {QuotaBucket} bucket
 * @returns {QuotaSnapshotItem | undefined}
 */
export function getQuotaItem(account, bucket) {
  if (bucket === 'free_queries') {
    return account.quotas?.freeQueries;
  }
  const modeQuota = account.quotas?.modes?.[bucket];
  if (modeQuota) {
    return modeQuota;
  }
  if (bucket === 'computer') {
    if (account.capabilities?.canUseComputer === false) {
      return { available: false, kind: 'none', remaining: 0 };
    }
    if (account.capabilities?.canUseComputer === true) {
      return { available: true, kind: 'unknown' };
    }
  }
  return undefined;
}

/**
 * @param {AccountState} account
 * @param {AccountSelectionRequirements} [requirement]
 * @param {{ planOverride?: AccountPlan }} [options]
 * @returns {boolean}
 */
export function accountCanSatisfyRequirement(account, requirement, options = {}) {
  if (!requirement) {
    return true;
  }
  const capabilities = account.capabilities;
  if (capabilities?.blockedModelIds?.includes(requirement.modelId)) {
    return false;
  }
  if (capabilities && !planSatisfiesRequirement(capabilities.plan, requirement.requiredPlan, options.planOverride)) {
    return false;
  }
  if (capabilities) {
    if (requirement.featureMode === 'studio' && capabilities.canUseLabs === false) return false;
    if (requirement.featureMode === 'asi' && capabilities.canUseComputer === false) return false;
    if (requirement.featureMode === 'research' && capabilities.canUseResearch === false) return false;
    if (requirement.featureMode === 'agentic_research' && capabilities.canUseAgenticResearch === false) return false;
  }
  const quota = getQuotaItem(account, requirement.quotaBucket);
  if (quota) {
    return quota.available;
  }
  if (requirement.quotaBucket === 'computer' && capabilities) {
    return capabilities.canUseComputer !== false;
  }
  return true;
}

/**
 * Явная пометка модели недоступной для аккаунта (после отказа провайдера).
 * @param {AccountState} account
 * @param {string} modelId
 */
export function markModelUnavailable(account, modelId) {
  if (!account.capabilities) {
    account.capabilities = { plan: 'unknown', blockedModelIds: [modelId] };
    return;
  }
  const blocked = new Set(account.capabilities.blockedModelIds || []);
  blocked.add(modelId);
  account.capabilities.blockedModelIds = [...blocked];
}

/**
 * Маскирует e-mail для показа в UI (`a***@d***.com`).
 * @param {string | undefined} email
 * @returns {string | undefined}
 */
export function maskEmail(email) {
  if (typeof email !== 'string' || !email.includes('@')) {
    return undefined;
  }
  const [local, domain] = email.split('@');
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  return `${local.slice(0, 1)}***@${host.slice(0, 1)}***${tld}`;
}
