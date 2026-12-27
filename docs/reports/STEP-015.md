# Отчёт STEP-015 — Модели, параметры запросов и multi-model routing

- **Дата:** 2026-12-24
- **Статус:** Завершено (`test:routing` 4/4 `PASS`, `test:ui` 9/9 `PASS`).
- **Покрытые сценарии:** `P-004.1` (локально `PASS`), `P-004.2` (`PASS`), `P-005.1` (`PASS`), `P-005.2` (`PASS`), `P-005.3` (`PASS`).

## Реализовано
- `@perkilo/models-selection` (`app/packages/models/selection/`):
  - Выбор модели (`setSelectedModel`) без молчаливой подмены неизвестных моделей.
  - Независимые параметры: `thinking`, трёхсостоянийный `webSearch` (`true` / `false` / `null` — `null` не сводится к `false`), 9 режимов `COMPUTE_MODES` (`search`, `computer`, `light`, `standard`, `high`, `ultra`, `research`, `agentic_research`, `labs`) и `resolveComputeRoute`.
- `@perkilo/models-routing` (`app/packages/models/routing/`):
  - Ролевая маршрутизация по 9 ролям (`architect`, `code`, `debug`, `review`, `ask`, `orchestrator`, `subtask`, `quickEdit`, `compact`), 3 пресета (`balanced`, `flagship`, `speed`), наследование и `resetModelRoutingRoles` без скрытого выключения `enabled`.
  - `evaluateFallbackPolicy`: поддержка `stopOnFallback`, запрет replay после side effects и прозрачная трассировка `requestedModelId` vs `effectiveModelId`.
  - `cross-review.mjs`: выбор ревьювера из другого семейства (`inferModelFamily`, `selectCrossReviewModel`), разбор JSON/`VERDICT:` ответов и строгая обработка `AbortSignal` / сбоев без скрытых платных вызовов.
- UI интеграция: стеклянный поповер `#model-popover` под центральным чипом **Tahoe Status Island**, проверенный визуально через `capturePage()` в Electron.
