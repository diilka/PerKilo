# Отчёт по STEP-023: Режимы, оркестрация подзадач и Todo

- **Статус:** PASS
- **Пакет:** `app/packages/orchestration/` (`@perkilo/orchestration`)
- **Сценарии baseline:** `P-006.1`, `P-006.2`

## Реализовано
- `MODES`: 6 режимов (`code`, `architect`, `ask`, `debug`, `orchestrator`, `review`) с серверной проверкой инструментов (`isToolAllowedInMode`), включая ограничение `architect` только на Markdown-файлы (`\\.mdx?$`) и read-only режимы `ask`, `review`, `orchestrator`.
- `TaskOrchestrator` поверх `TaskCoordinator` (`@perkilo/agent`): последовательные и параллельные подзадачи (`new_task` с `runWithConcurrencyLimit` `1..16`), `clampChildPolicy` (запрет расширения полномочий дочерней задачей), изолированная адресация событий по `taskId`/`parentTaskId`/`rootTaskId`, каскадная отмена дерева (`cancelTaskTree`) и `updateTodoList`.
- UI: переключение 6 режимов и сворачиваемая стеклянная карточка прогресса **Todo & Subtasks** над Composer (`#todo-progress-card`).

## Проверки
- `npm run test:orchestration` (`app/tests/orchestration/orchestration.test.mjs`): **3/3 PASS**.
- `npm run lint` и `npm run typecheck`: **0 errors**.
