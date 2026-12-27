/**
 * Политика `stopOnFallback` и прозрачная трассировка выбранной vs фактически использованной
 * модели без повтора побочных эффектов (P-005.2).
 *
 * Адаптация ветвления fallback из `src/agent/transport.ts:268-305, 620-628`
 * (PerplexiCode-Kilo 4.5.2, MIT).
 */

import { evaluateModelAvailability } from '@perkilo/models-catalog';

/**
 * @typedef {{
 *   requestedModelId: string,
 *   requestedComputeMode: string,
 *   effectiveModelId: string,
 *   effectiveComputeMode: string,
 *   fallbackApplied: boolean,
 *   fallbackChain: string[],
 *   reason?: string,
 *   allowAutoReplay: boolean
 * }} FallbackTrace
 */

/**
 * Оценивает допустимость маршрута на доступных аккаунтах и строит прозрачный след.
 * Никогда не выполняет автоматический повтор запроса, если уже были побочные эффекты.
 *
 * @param {{
 *   catalog: import('@perkilo/models-catalog').ModelCatalog,
 *   accounts: import('@perkilo/models-catalog').AccountAvailabilityInput[],
 *   requestedRoute: import('@perkilo/models-selection').ComputeRoute,
 *   stopOnFallback?: boolean,
 *   hasSideEffects?: boolean
 * }} options
 * @returns {{ action: 'proceed', trace: FallbackTrace } | { action: 'stop', code: 'ERR_FALLBACK_BLOCKED' | 'ERR_SIDE_EFFECT_REPLAY_BLOCKED', message: string, trace: FallbackTrace }}
 */
export function evaluateFallbackPolicy(options) {
  const { catalog, accounts, requestedRoute, stopOnFallback = false, hasSideEffects = false } = options;
  const requestedModel = catalog.getModelById(requestedRoute.modelId);
  const avail = requestedModel
    ? evaluateModelAvailability(requestedModel, accounts)
    : { state: accounts.some((a) => a.usable) ? 'unverified' : 'unavailable', reasons: ['no_accounts'] };

  if (avail.state !== 'unavailable') {
    return {
      action: 'proceed',
      trace: {
        requestedModelId: requestedRoute.modelId,
        requestedComputeMode: requestedRoute.computeMode,
        effectiveModelId: requestedRoute.modelId,
        effectiveComputeMode: requestedRoute.computeMode,
        fallbackApplied: false,
        fallbackChain: [requestedRoute.modelId],
        allowAutoReplay: !hasSideEffects,
      },
    };
  }

  // Запрет автоматического повтора, если в ходе шага уже были побочные эффекты (запись файлов/команды).
  if (hasSideEffects) {
    return {
      action: 'stop',
      code: 'ERR_SIDE_EFFECT_REPLAY_BLOCKED',
      message: `Cannot fall back or replay after side effects for ${requestedRoute.modelId}.`,
      trace: {
        requestedModelId: requestedRoute.modelId,
        requestedComputeMode: requestedRoute.computeMode,
        effectiveModelId: requestedRoute.modelId,
        effectiveComputeMode: requestedRoute.computeMode,
        fallbackApplied: false,
        fallbackChain: [requestedRoute.modelId],
        reason: 'side_effects_already_executed',
        allowAutoReplay: false,
      },
    };
  }

  if (stopOnFallback && requestedRoute.modelId !== 'turbo') {
    return {
      action: 'stop',
      code: 'ERR_FALLBACK_BLOCKED',
      message: `Stopped instead of falling back: ${requestedRoute.computeMode} (${requestedRoute.modelId}) is not available on connected accounts.`,
      trace: {
        requestedModelId: requestedRoute.modelId,
        requestedComputeMode: requestedRoute.computeMode,
        effectiveModelId: requestedRoute.modelId,
        effectiveComputeMode: requestedRoute.computeMode,
        fallbackApplied: false,
        fallbackChain: [requestedRoute.modelId],
        reason: 'stopOnFallback',
        allowAutoReplay: false,
      },
    };
  }

  // Попытка деградации: сначала fallbackSearchModelId (если non-search режим), затем Best ('turbo').
  if (requestedRoute.searchMode !== 'search') {
    const searchModel = catalog.getModelById(requestedRoute.fallbackSearchModelId);
    const searchAvail = searchModel ? evaluateModelAvailability(searchModel, accounts) : null;
    if (searchAvail && searchAvail.state !== 'unavailable') {
      return {
        action: 'proceed',
        trace: {
          requestedModelId: requestedRoute.modelId,
          requestedComputeMode: requestedRoute.computeMode,
          effectiveModelId: requestedRoute.fallbackSearchModelId,
          effectiveComputeMode: 'search',
          fallbackApplied: true,
          fallbackChain: [requestedRoute.modelId, requestedRoute.fallbackSearchModelId],
          reason: `Mode ${requestedRoute.computeMode} unavailable; fell back to search (${requestedRoute.fallbackSearchModelId})`,
          allowAutoReplay: true,
        },
      };
    }
  }

  const turboModel = catalog.getModelById('turbo');
  const turboAvail = turboModel ? evaluateModelAvailability(turboModel, accounts) : null;
  if (turboAvail && turboAvail.state !== 'unavailable') {
    return {
      action: 'proceed',
      trace: {
        requestedModelId: requestedRoute.modelId,
        requestedComputeMode: requestedRoute.computeMode,
        effectiveModelId: 'turbo',
        effectiveComputeMode: 'search',
        fallbackApplied: true,
        fallbackChain: [requestedRoute.modelId, 'turbo'],
        reason: `Model ${requestedRoute.modelId} unavailable; fell back to Best (turbo)`,
        allowAutoReplay: true,
      },
    };
  }

  return {
    action: 'stop',
    code: 'ERR_FALLBACK_BLOCKED',
    message: `No eligible accounts available for ${requestedRoute.modelId} or fallback.`,
    trace: {
      requestedModelId: requestedRoute.modelId,
      requestedComputeMode: requestedRoute.computeMode,
      effectiveModelId: requestedRoute.modelId,
      effectiveComputeMode: requestedRoute.computeMode,
      fallbackApplied: false,
      fallbackChain: [requestedRoute.modelId],
      reason: avail.reasons?.join(',') || 'no_eligible_account',
      allowAutoReplay: false,
    },
  };
}
