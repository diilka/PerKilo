import test from 'node:test';
import assert from 'node:assert/strict';
import { loadBundledCatalog } from '@perkilo/models-catalog';
import {
  COMPUTE_MODES,
  DEFAULT_MODEL_SELECTION,
  getComputeModeOption,
  isValidComputeModeInput,
  mapComputerModelToSearchModel,
  mapModelToComputerModel,
  normalizeComputeMode,
  normalizeModelSelection,
  normalizeWebSearch,
  resolveComputeRoute,
  resolveSelectionForRequest,
  setComputeModeSelection,
  setSelectedModel,
  setThinkingEnabled,
  setWebSearchMode,
} from '@perkilo/models-selection';
import {
  MODEL_ACTION_ROLE_IDS,
  MODEL_ROUTING_PRESETS,
  applyModelRoutingPreset,
  countConfiguredRoutes,
  defaultModelRouting,
  evaluateFallbackPolicy,
  formatModelRouteRule,
  formatModelRoutingSummary,
  inferModelFamily,
  mergeModelRouting,
  normalizeModelRouteRule,
  normalizeModelRouting,
  parseModelRouteEntries,
  resetModelRoutingRoles,
  resolveActionModelSelection,
  runCrossModelReview,
  selectCrossReviewModel,
} from '@perkilo/models-routing';

const catalog = loadBundledCatalog();

test('P-004.1 / P-004.2: выбор модели, thinking, трёхсостоянийный webSearch (true/false/null) и computeMode', () => {
  // webSearch: три независимых состояния; null НЕ сводится к false
  assert.equal(DEFAULT_MODEL_SELECTION.webSearch, null);
  assert.equal(normalizeWebSearch(null), null);
  assert.equal(normalizeWebSearch(undefined), null);
  assert.equal(normalizeWebSearch(true), true);
  assert.equal(normalizeWebSearch(false), false);
  assert.equal(normalizeWebSearch(0), null);

  let sel = normalizeModelSelection({}, catalog);
  assert.equal(sel.baseModelId, 'turbo');
  assert.equal(sel.webSearch, null);
  assert.deepEqual(resolveSelectionForRequest(catalog, sel).sources, null);

  sel = setWebSearchMode(sel, false);
  assert.equal(sel.webSearch, false);
  assert.deepEqual(resolveSelectionForRequest(catalog, sel).sources, []);

  sel = setWebSearchMode(sel, true);
  assert.equal(sel.webSearch, true);
  assert.deepEqual(resolveSelectionForRequest(catalog, sel).sources, ['web']);

  sel = setWebSearchMode(sel, null);
  assert.equal(sel.webSearch, null);
  assert.deepEqual(resolveSelectionForRequest(catalog, sel).sources, null);

  // Выбор модели с thinking-вариантом и без молчаливой подмены неизвестной модели
  sel = setSelectedModel(sel, 'claude55sonnetthinking', undefined, catalog);
  assert.equal(sel.baseModelId, 'claude55sonnet');
  assert.equal(sel.thinking, true);
  assert.equal(resolveSelectionForRequest(catalog, sel).route.modelId, 'claude55sonnetthinking');

  sel = setThinkingEnabled(sel, false);
  assert.equal(resolveSelectionForRequest(catalog, sel).route.modelId, 'claude55sonnet');

  const unknownSel = setSelectedModel(sel, 'nonexistent_model_x', true, catalog);
  assert.equal(unknownSel.baseModelId, 'nonexistent_model_x');
  assert.equal(resolveSelectionForRequest(catalog, unknownSel).known, false);
  assert.equal(resolveSelectionForRequest(catalog, unknownSel).route.modelId, 'nonexistent_model_x');

  // computeMode: поиск, ASI, harness presets, research, agentic_research, labs
  assert.equal(COMPUTE_MODES.length, 9);
  assert.equal(isValidComputeModeInput('compute-ultra'), true);
  assert.equal(isValidComputeModeInput('deep_research'), true);
  assert.equal(isValidComputeModeInput('bogus_mode'), false);
  assert.equal(normalizeComputeMode('studio'), 'labs');
  assert.equal(getComputeModeOption('high').shortLabel, 'High');

  sel = setComputeModeSelection(sel, 'computer');
  assert.equal(sel.computeMode, 'computer');
  const asiRoute = resolveComputeRoute(catalog, 'claude55sonnet', true, sel.computeMode);
  assert.equal(asiRoute.modelId, 'pplx_asi_sonnet');
  assert.equal(asiRoute.searchMode, 'asi');
  assert.equal(asiRoute.requestMode, 'ASI');
  assert.equal(asiRoute.fallbackSearchModelId, 'claude55sonnetthinking');

  const ultraRoute = resolveComputeRoute(catalog, 'turbo', false, 'ultra');
  assert.equal(ultraRoute.modelId, 'pplx_asi_fable_5');
  assert.equal(ultraRoute.requiredPlan, 'max');

  const researchRoute = resolveComputeRoute(catalog, 'turbo', false, 'research');
  assert.equal(researchRoute.modelId, 'pplx_alpha');
  assert.equal(researchRoute.searchMode, 'research');

  const labsRoute = resolveComputeRoute(catalog, 'turbo', false, 'labs');
  assert.equal(labsRoute.modelId, 'pplx_beta');
  assert.equal(labsRoute.searchMode, 'studio');

  sel = setComputeModeSelection(sel, 'search');
  assert.equal(sel.computeMode, undefined);
  assert.equal(mapModelToComputerModel(catalog, 'gpt6_2_astra_thinking'), 'pplx_asi_gpt_6_2_astra');
  assert.equal(mapComputerModelToSearchModel(catalog, 'pplx_asi_opus', true), 'claude55opusthinking');
});

test('P-005.1: ролевая маршрутизация, пресеты, наследование и resetModelRoutingRoles без скрытого выключения', () => {
  assert.equal(MODEL_ACTION_ROLE_IDS.length, 9);
  assert.equal(MODEL_ROUTING_PRESETS.length, 3);

  const baseSelection = { baseModelId: 'turbo', thinking: false, webSearch: null };

  // Когда routing.enabled === false, используется baseSelection (кроме subagentModelId)
  const offRouting = normalizeModelRouting({ enabled: false, roles: { architect: 'claude55opus:thinking' } });
  const resOff = resolveActionModelSelection({ catalog, baseSelection, routing: offRouting, mode: 'architect' });
  assert.equal(resOff.routed, false);
  assert.equal(resOff.selection.baseModelId, 'turbo');

  // Применяем пресет Balanced -> включает enabled: true
  const balanced = applyModelRoutingPreset('balanced');
  assert.ok(balanced);
  assert.equal(balanced.enabled, true);
  assert.equal(countConfiguredRoutes(balanced), 9);

  const arch = resolveActionModelSelection({ catalog, baseSelection, routing: balanced, mode: 'architect' });
  assert.equal(arch.routed, true);
  assert.equal(arch.source, 'role');
  assert.equal(arch.selection.baseModelId, 'gpt6_2_sol');
  assert.equal(arch.selection.thinking, true);

  // Наследование webSearch из baseSelection при ролевой маршрутизации
  const baseWithWebFalse = { baseModelId: 'turbo', thinking: false, webSearch: false };
  const code = resolveActionModelSelection({ catalog, baseSelection: baseWithWebFalse, routing: balanced, mode: 'code' });
  assert.equal(code.selection.baseModelId, 'claude55sonnet');
  assert.equal(code.selection.webSearch, false);

  // Subtask fallback: если целевой режим неизвестен или не переопределён, но isSubtask === true
  const partial = mergeModelRouting(defaultModelRouting(), {
    enabled: true,
    roles: { subtask: 'geminineon:nothink@research', architect: 'claude55opus:thinking@ultra' },
  });
  const sub = resolveActionModelSelection({ catalog, baseSelection, routing: partial, mode: 'custom', isSubtask: true });
  assert.equal(sub.source, 'subtask');
  assert.equal(sub.selection.baseModelId, 'geminineon');
  assert.equal(sub.selection.computeMode, 'research');

  // Явный subagentModelId имеет наивысший приоритет
  const subagent = resolveActionModelSelection({
    catalog,
    baseSelection,
    routing: partial,
    mode: 'architect',
    subagentModelId: 'grok47',
  });
  assert.equal(subagent.source, 'subagent');
  assert.equal(subagent.selection.baseModelId, 'grok47');

  // resetModelRoutingRoles очищает роли, но сохраняет enabled: true!
  const afterReset = resetModelRoutingRoles(partial);
  assert.equal(afterReset.enabled, true);
  assert.equal(countConfiguredRoutes(afterReset), 0);
  assert.equal(formatModelRoutingSummary(afterReset, catalog), 'on (all roles inherit picker)');

  // Парсинг и форматирование строковых правил
  const parsed = parseModelRouteEntries('architect=claude55opus:thinking@ultra,code=inherit');
  assert.equal(parsed[0].role, 'architect');
  assert.deepEqual(parsed[0].rule, { modelId: 'claude55opus', thinking: true, computeMode: 'ultra' });
  assert.equal(parsed[1].rule, undefined);
  assert.equal(normalizeModelRouteRule('@labs')?.computeMode, 'labs');
  assert.ok(formatModelRouteRule(parsed[0].rule, catalog).includes('Claude Opus 5.5 Thinking'));
});

test('P-005.2: stopOnFallback, запрет replay при side effects и прозрачная трассировка', () => {
  const proAcc = [{ id: 'a1', usable: true, plan: 'pro', blockedModelIds: [] }];
  const maxAcc = [{ id: 'a2', usable: true, plan: 'max', blockedModelIds: [] }];

  const asiRoute = resolveComputeRoute(catalog, 'claude55sonnet', false, 'computer');

  // 1. С Max-аккаунтом fallback не нужен
  const ok = evaluateFallbackPolicy({ catalog, accounts: maxAcc, requestedRoute: asiRoute, stopOnFallback: true });
  assert.equal(ok.action, 'proceed');
  assert.equal(ok.trace.fallbackApplied, false);
  assert.equal(ok.trace.requestedModelId, 'pplx_asi_sonnet');
  assert.equal(ok.trace.effectiveModelId, 'pplx_asi_sonnet');

  // 2. С Pro-аккаунтом и stopOnFallback: true -> жёсткая остановка без подмены
  const stopped = evaluateFallbackPolicy({ catalog, accounts: proAcc, requestedRoute: asiRoute, stopOnFallback: true });
  assert.equal(stopped.action, 'stop');
  if (stopped.action === 'stop') {
    assert.equal(stopped.code, 'ERR_FALLBACK_BLOCKED');
  }
  assert.equal(stopped.trace.fallbackApplied, false);

  // 3. С Pro-аккаунтом и stopOnFallback: false -> прозрачная деградация ASI -> search
  const degraded = evaluateFallbackPolicy({ catalog, accounts: proAcc, requestedRoute: asiRoute, stopOnFallback: false });
  assert.equal(degraded.action, 'proceed');
  assert.equal(degraded.trace.fallbackApplied, true);
  assert.equal(degraded.trace.requestedComputeMode, 'computer');
  assert.equal(degraded.trace.effectiveComputeMode, 'search');
  assert.equal(degraded.trace.effectiveModelId, 'claude55sonnet');
  assert.deepEqual(degraded.trace.fallbackChain, ['pplx_asi_sonnet', 'claude55sonnet']);

  // 4. При уже выполненных side effects авто-replay / fallback заблокирован
  const replayBlocked = evaluateFallbackPolicy({
    catalog,
    accounts: proAcc,
    requestedRoute: asiRoute,
    stopOnFallback: false,
    hasSideEffects: true,
  });
  assert.equal(replayBlocked.action, 'stop');
  if (replayBlocked.action === 'stop') {
    assert.equal(replayBlocked.code, 'ERR_SIDE_EFFECT_REPLAY_BLOCKED');
  }
  assert.equal(replayBlocked.trace.allowAutoReplay, false);
});

test('P-005.3: crossModelReview — выбор другого семейства, вердикты, отмена и сбой без скрытых вызовов', async () => {
  assert.equal(inferModelFamily('claude55sonnet', catalog), 'anthropic');
  assert.equal(inferModelFamily('pplx_asi_astra', catalog), 'openai');
  assert.equal(inferModelFamily('geminineon', catalog), 'google');

  // При author = claude55sonnet не должен выбрать одно семейство даже если preferred тоже anthropic
  const picked = selectCrossReviewModel('claude55sonnet', 'claude55opus', catalog);
  assert.equal(picked.authorFamily, 'anthropic');
  assert.notEqual(picked.reviewerFamily, 'anthropic');
  assert.equal(picked.reviewerModelId, 'gpt6_1_sol');

  // Успешный REQUEST_CHANGES (JSON)
  let calls = 0;
  const resChanges = await runCrossModelReview({
    authorModelId: 'claude55sonnet',
    catalog,
    diff: '--- a/x.js\n+++ b/x.js\n+eval(userInput)',
    verifySummary: 'ok',
    completionSummary: 'done',
    provider: {
      complete: async () => {
        calls += 1;
        return { text: '```json\n{"verdict":"REQUEST_CHANGES","summary":"Unsafe eval","findings":["x.js:1 — remove eval"]}\n```' };
      },
    },
  });
  assert.equal(calls, 1);
  assert.equal(resChanges.status, 'completed');
  assert.equal(resChanges.approved, false);
  assert.deepEqual(resChanges.findings, ['x.js:1 — remove eval']);

  // Отмена до старта: 0 вызовов провайдера!
  const acBefore = new AbortController();
  acBefore.abort();
  let callsOnAborted = 0;
  const resAborted = await runCrossModelReview({
    authorModelId: 'claude55sonnet',
    catalog,
    diff: '',
    verifySummary: '',
    completionSummary: '',
    signal: acBefore.signal,
    provider: {
      complete: async () => {
        callsOnAborted += 1;
        return { text: 'VERDICT: APPROVE' };
      },
    },
  });
  assert.equal(callsOnAborted, 0, 'при отменённом сигнале не должно быть скрытых платных вызовов');
  assert.equal(resAborted.status, 'cancelled');
  assert.equal(resAborted.approved, false);

  // Сбой провайдера: явный статус failed, не маскируется под approved
  const resFailed = await runCrossModelReview({
    authorModelId: 'gpt6_2_sol',
    catalog,
    diff: 'diff',
    verifySummary: 'ok',
    completionSummary: 'done',
    provider: {
      complete: async () => {
        throw new Error('429 rate limited');
      },
    },
  });
  assert.equal(resFailed.status, 'failed');
  assert.equal(resFailed.approved, false);
  assert.match(resFailed.summary, /429/);
});
