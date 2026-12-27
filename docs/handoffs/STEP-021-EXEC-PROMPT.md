# Handoff-промпт для Волны 4 (STEP-021, STEP-022, STEP-025, STEP-027, STEP-028, STEP-029)

## Задача (Волна 4 по AGENT-PLAN.md v2.2)
Выполнить **Волну 4** разработки самостоятельного macOS-приложения **PerKilo** по принципу **Reuse-First** и с полным соблюдением дизайн-системы **Obsidian & Opal Liquid Glass**:
1. **STEP-021 — Библиотека agents, skills, bundles и presets** (`P-014`): `@perkilo/library` и `@perkilo/skill-installation` — просмотр/обновление библиотеки, поиск и безопасная установка через staging (без авто-запуска скриптов, без включения `fullAuto`, с защитой от path traversal/symlink/архивных атак), создание/удаление элементов и task presets.
2. **STEP-022 — MCP: серверы, каталог, OAuth, tools, resources и prompts** (`P-015`): `@perkilo/mcp` — транспорты, доверие workspace, credentials в Keychain без утечки в renderer/экспорт, OAuth/logout, каталог и вызов tools/resources/prompts через `@perkilo/policy`.
3. **STEP-025 / STEP-027 / STEP-028** — Project mode, CLI/Headless и Remote Core / Updates (в соответствии с `AGENT-PLAN.md` v2.2).
4. **STEP-029** — Финальная сквозная UI-интеграция в 3-капсульный Liquid Glass Workbench и финальный аудит (`STEP-010`).

## Текущий статус (после Волны 3)
- Пройдены **Волна 0** (`STEP-001`..`STEP-013`), **Волна 1** (`STEP-014`, `STEP-026`, `STEP-015`), **Волна 2** (`STEP-016`, `STEP-017`, `STEP-018`) и **Волна 3** (`STEP-019`, `STEP-020`, `STEP-023`, `STEP-024`).
- В `app/` зелёные **121/121** тестов (`acceptance` 7, `protocol` 8, `files` 8, `storage` 12, `processes` 5, `agent` 7, `accounts` 14, `model-catalog` 10, `routing` 4, `ui` 9, `desktop` 8, `documents` 5, `editor-actions` 4, `language-services` 2, `context` 7, `recovery` 3, `orchestration` 3, `hooks` 3, `worktrees` 2), `lint` и `typecheck` — `0 errors`.
- Подключены пакеты `@perkilo/context`, `@perkilo/history`, `@perkilo/recovery`, `@perkilo/orchestration`, `@perkilo/hooks`, `@perkilo/worktrees`, IPC-мост `wave3-bridge.mjs` и UI-модуль `wave3-ui.js`.

## Жёсткие ограничения и инварианты
- Исходный репозиторий `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` строго **read-only**.
- Не ослаблять CSP (`script-src 'self'`, `style-src 'self'`, без `unsafe-eval`, без inline `style="..."`, без `innerHTML`).
- Подписочный live-gate `STEP-002` остаётся `not checked` до явного прогона с реальным API Perplexity.
- При добавлении UI-элементов обязательно снимать скриншот Electron через `capturePage()` и проверять визуально.
