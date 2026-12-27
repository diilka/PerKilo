# Исполнительный промпт: Волна 2 (STEP-016 → STEP-017 → STEP-018)

Общайся и пиши документы на русском.

## Задача (Волна 2 по AGENT-PLAN.md v2.2)
Выполнить **Волну 2** разработки самостоятельного macOS-приложения **PerKilo** по принципу **Reuse-First** и с полным соблюдением утверждённой дизайн-системы **Obsidian & Opal Liquid Glass**:
1. **STEP-016 — Модель документов и встроенный редактор** (`P-011.1`, `P-008.3`): `DocumentService` + правый Split Stage (`</>`) на **CodeMirror 6** (без `unsafe-eval` и без inline `style="..."`!).
2. **STEP-017 — Редакторские команды, вставка кода и Quick Edit** (`P-011.2`, `P-011.3`, `P-011.4`, `P-009.3`): команды выделения (`explainCode`, `fixCode`, `improveCode`, `askAboutSelection`, `askAboutFile`, `addToContext`), `insertCode` с `replaceExistingFunctionOnInsert`, потоковый Inline Quick Edit (`Cmd+I`) с diff-превью и отменой, генерация commit message без авто-commit/push, и видимый запуск предложенной команды (`runCompletionCommand`) в нижнем Terminal Drawer.
3. **STEP-018 — LSP и диагностика документов/workspace** (`P-012.1`, `P-012.2`): языковой сервис (`definition`, `references`, `hover`, `diagnosticsPreview`), post-write диагностика при записи файлов агентом, нижний Problems/Terminal Drawer.
4. По завершении — обновить статусы сценариев в `app/docs/parity/scenarios.md`, записать атрибуцию в `app/docs/provenance.md`, отчёты `STEP-016.md`–`STEP-018.md` и подготовить handoff-промпт для **Волны 3** (`app/docs/handoffs/STEP-019-EXEC-PROMPT.md`).

## На чём мы остановились (текущее состояние)
- Исходный репозиторий (**строго read-only, не изменять**): `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (версия `4.5.2`, SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`).
- Актуальный мастер-план: `research/perkilo-2026-12-22/AGENT-PLAN.md` (**версия `2.2`**).
- Дизайн-система: `app/docs/design/DESIGN-SYSTEM.md` (**Obsidian & Opal Liquid Glass**).
- Пройдены **Волна 0** (`STEP-001`..`STEP-013`) и **Волна 1** (`STEP-014`, `STEP-026`, `STEP-015`):
  - `@perkilo/accounts` (`AccountManager`, `RotationEngine`, `LoginCoordinator`, `legacyImport`) + `isolated-login.mjs` (in-memory partition Electron) + прозрачное чанкование длинных секретов в `MacOsSecurityBackend` (`@perkilo/secrets`).
  - Реальная тестовая подписочная сессия Perplexity уже захвачена через изолированное окно и сохранена в macOS Keychain (`ai.perkilo.desktop.accounts` → `account:82174c5f1486`, а также резервная копия в `ai.perkilo.desktop.test-backup` → `test-perplexity-session`). Не выводить секреты в логи/файлы/renderer!
  - `@perkilo/models-catalog` (offline bundled fallback `2026-11-27`, SHA-256 verification, `availability.mjs`), `@perkilo/models-selection` (3-state `webSearch`, 9 `COMPUTE_MODES`), `@perkilo/models-routing` (9 ролей, пресеты, `stopOnFallback`, `crossModelReview`).
  - Интегрированы поповер моделей/routing под центральным чипом **Tahoe Status Island** и модальный стеклянный Sheet аккаунтов.
  - Подписочный live-gate `STEP-002` (реальный запрос к API Perplexity) остаётся `not checked` (не подменять mock-тестами).

## Текущий статус проверок в `app/` (`92/92` зелёные)
- `npm run lint` и `npm run typecheck` (`0 errors`)
- `npm run test:acceptance` (`7/7`), `test:protocol` (`8/8`), `test:files` (`8/8`), `test:storage` (`12/12`), `test:processes` (`5/5`), `test:agent` (`7/7`), `test:accounts` (`14/14`), `test:model-catalog` (`10/10`), `test:routing` (`4/4`), `test:ui` (`9/9`), `test:desktop` (`8/8`)

## Что обязательно прочитать перед началом работы
1. `research/perkilo-2026-12-22/AGENT-PLAN.md` (разделы `STEP-016`, `STEP-017`, `STEP-018` и дизайн-системы).
2. `app/docs/design/DESIGN-SYSTEM.md`, `app/docs/security/THREAT-MODEL.md`, `app/docs/security/PERMISSION-MATRIX.md`.
3. `app/docs/parity/scenarios.md` (`P-008.3`, `P-009.3`, `P-011.1`–`P-012.2`).
4. Исходники (read-only) для адаптации:
   - `src/agent/inlineQuickEdit.ts`, `src/core/lsp.ts`, `src/agent/controller.ts:1872-1891,2047-2074`, `src/agent/task.ts:2280-2321`.
   - В PerKilo: `app/packages/host/files/src/document-model.mjs`, `app/packages/host/files/src/file-broker.mjs`, `app/packages/host/processes/src/process-broker.mjs`.

## Жёсткие ограничения и инварианты
- Не изменять файлы в `research/perkilo-2026-12-22/repos/`.
- Не ослаблять защиту renderer: `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, строгий CSP (`script-src 'self'`, `style-src 'self'`, без `unsafe-eval` и inline `style="..."`), запрет `innerHTML`/`outerHTML`/`insertAdjacentHTML`, только именованный `window.perkilo`.
- При проверке нового UI снять реальный скриншот Electron через `capturePage()` и проверить визуально.
- Все новые (`test:documents`, `test:editor-actions`, `test:language-services`) и все существующие `92` тестов + `lint` + `typecheck` должны быть на 100% зелёными.
