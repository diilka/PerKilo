# Handoff-промпт для Волны 3 (STEP-019, STEP-020, STEP-023, STEP-024)

## Задача (Волна 3 по AGENT-PLAN.md v2.2)
Выполнить **Волну 3** разработки самостоятельного macOS-приложения **PerKilo** по принципу **Reuse-First** и с полным соблюдением дизайн-системы **Obsidian & Opal Liquid Glass**:
1. **STEP-019 — Контекст, repo map, инструкции и compaction** (`P-010.1`–`P-010.4`): `@perkilo/context` (`@mentions`, вложения, активный документ/выделение из `DocumentService`, `repoMap`, инструкции без выдачи полномочий, `ContextInspector` + живой токен-метр в верхней капсуле **Tahoe Status Island**, `compaction` на границах tool-call/tool-result, `enhancePrompt` на кнопке `✨`).
2. **STEP-020 — История, Checkpoints и Rewind** (`P-013.2`, `P-013.3`, `P-008.3`): `@perkilo/history` и `@perkilo/recovery` — поиск по истории, удаление задачи, `rewind` разговора и файлов с синхронизацией `DocumentService`, раздельный `exportTask` и минимизированный `copyDiagnostics` без секретов/кода/вывода терминала.
3. **STEP-023 — Режимы, оркестрация подзадач и Todo** (`P-006.1`, `P-006.2`): `@perkilo/orchestration` поверх `TaskCoordinator` (6 режимов с серверными ограничениями инструментов, `new_task` 1..16, каскадная отмена, `update_todo_list` + сворачиваемая стеклянная карточка прогресса над Composer).
4. **STEP-024 — Hooks и Git Worktrees (`Apply` / `Discard`)** (`P-016.1`, `P-016.2`): `@perkilo/hooks` (интеграция с `CoreGate` без обхода обязательных `ask`), `@perkilo/worktrees` (изолированные worktrees, проверка dirty-буферов `DocumentService`, карточки `Apply`/`Discard` без auto-commit/push).

## Текущий статус (после Волны 2)
- Пройдены **Волна 0** (`STEP-001`..`STEP-013`), **Волна 1** (`STEP-014`, `STEP-026`, `STEP-015`) и **Волна 2** (`STEP-016`, `STEP-017`, `STEP-018`).
- В `app/` зелёные **103/103** тестов (`acceptance` 7, `protocol` 8, `files` 8, `storage` 12, `processes` 5, `agent` 7, `accounts` 14, `model-catalog` 10, `routing` 4, `ui` 9, `desktop` 8, `documents` 5, `editor-actions` 4, `language-services` 2), `lint` и `typecheck` — `0 errors`.
- Подключены пакеты `@perkilo/documents` (`DocumentService`), `@perkilo/editor-actions` (`insertCodeIntoDocument`, `QuickEditCoordinator`, `generateCommitMessage`, команды выделения), `@perkilo/language-services` (`LspManager`, `WorkspaceTrust`, post-write `BrokerAgentHost.getDiagnostics`), правый Split Stage на **CodeMirror 6** в `ShadowRoot` (`style-src 'self'`), и нижний **Problems/Terminal Drawer** (`>_` / `Cmd+J`).

## Жёсткие ограничения и инварианты
- Исходный репозиторий `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` строго **read-only**.
- Не ослаблять CSP (`script-src 'self'`, `style-src 'self'`, без `unsafe-eval`, без inline `style="..."`, без `innerHTML`).
- Подписочный live-gate `STEP-002` остаётся `not checked` до явного прогона с реальным API Perplexity.
- При добавлении UI-элементов обязательно снимать скриншот Electron через `capturePage()` и проверять визуально.
