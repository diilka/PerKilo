# Исполнительный промпт: Волна 1 (STEP-014 → STEP-026 → STEP-015)

Общайся и пиши документы на русском.

## Задача (Волна 1 по AGENT-PLAN.md v2.2)
Выполнить **Волну 1** разработки самостоятельного macOS-приложения **PerKilo** по принципу **Reuse-First** и с полным соблюдением утверждённой дизайн-системы **Obsidian & Opal Liquid Glass**:
1. **STEP-014 — Аккаунты и жизненный цикл подписочных сессий** (`P-001`–`P-003`, `P-020.1`).
2. **STEP-026 — Каталог моделей, обновление и bundled fallback** (`P-018.1`, `P-004.1`).
3. **STEP-015 — Модели, параметры запросов и multi-model routing** (`P-004.1`–`P-005.3`), включая живой стеклянный поповер выбора модели/режима/routing под центральным чипом верхней капсулы **Tahoe Status Island** и модальный стеклянный Sheet управления аккаунтами.
4. По завершении — подготовить handoff-промпт для **Волны 2** (`app/docs/handoffs/STEP-016-EXEC-PROMPT.md`).

## На чём мы остановились (текущее состояние)
- Исходный репозиторий (**строго read-only, не изменять**): `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (версия `4.5.2`, SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`).
- Актуальный мастер-план: `research/perkilo-2026-12-22/AGENT-PLAN.md` (**версия `2.2`**).
- Утверждённая дизайн-система: `app/docs/design/DESIGN-SYSTEM.md` (**Obsidian & Opal Liquid Glass** — 3 слоя материалов Apple Liquid Glass, 3 парящие капсулы: верхний Tahoe Status Island, левый сквиркл Floating Icon Rail, нижний скульптурный Composer с опаловой кнопкой `Submit →`, матовые карточки кода с номерами строк и DOM-подсветкой синтаксиса). Уже воплощена в `app/apps/desktop/src/renderer/`.
- Пройдены этапы базового контура и **Волны 0**:
  - **STEP-001, STEP-003..STEP-009:** `@perkilo/protocol` v1.0, Electron desktop shell + `WorkerManager`, `@perkilo/policy`, `@perkilo/host-files`, `@perkilo/storage` (`SettingsStore`, `AccountMetaStore`, `SessionJournal`), `@perkilo/secrets` (`KeychainSecretStore`, `SessionLease`), `@perkilo/host-processes`, `@perkilo/agent` и Desktop UI.
  - **STEP-002:** локальный контрактный spike `PASS` (`30/30`), реальный подписочный live-gate остаётся открытым (`not checked` / `BLOCKED` до согласованной live-проверки с владельцем — не подменять mock-тестами!).
  - **STEP-010 (Проход A):** создан постоянный регрессионный adversarial-щит `app/tests/acceptance/` (`npm run test:acceptance`), устранены дефекты `SEC-010-01..03`, записаны `app/docs/security/audit.md` и `app/docs/reports/STEP-010.md`.
  - **STEP-013:** зафиксирован 100% двусторонний baseline в `app/docs/parity/source-inventory.md`, `app/docs/parity/vscode-api-map.md`, `app/docs/parity/scenarios.md` (`app/docs/reports/STEP-013.md`), защищённый автовалидатором `parity-registry-consistency.test.mjs`.

## Текущий статус проверок в `app/` (`63/63` зелёные)
- `npm run lint` и `npm run typecheck` (`0 errors`)
- `npm run test:acceptance` (`7/7`)
- `npm run test:protocol` (`8/8`)
- `npm run test:files` (`8/8`)
- `npm run test:storage` (`12/12`)
- `npm run test:processes` (`5/5`)
- `npm run test:agent` (`7/7`)
- `npm run test:ui` (`8/8`)
- `npm run test:desktop` (`8/8`, включая Electron smoke)

## Что обязательно прочитать перед началом работы
1. `research/perkilo-2026-12-22/AGENT-PLAN.md` (разделы дизайн-системы, Reuse-First, `STEP-014`, `STEP-026`, `STEP-015`).
2. `app/docs/design/DESIGN-SYSTEM.md`, `app/docs/security/THREAT-MODEL.md`, `app/docs/security/PERMISSION-MATRIX.md`, `app/docs/security/audit.md`.
3. `app/docs/parity/scenarios.md` (`P-001.1`–`P-005.3`, `P-018.1`, `P-020.1`) и `app/docs/reports/STEP-002.md`.
4. Исходники (read-only) для адаптации по принципу **Reuse-First** (с записью происхождения в `app/docs/provenance.md`):
   - `src/storage/accountManager.ts`, `src/api/rotationEngine.ts`, `src/providers/loginProvider.ts`, `src/migration/legacyImport.ts`
   - `src/api/modelCatalog.ts`, `src/api/remoteCatalogUpdater.ts`
   - `src/core/modelRouting.ts`, `src/core/crossReview.ts`, `src/agent/controller.ts:1688-1740,1827-1854`

## Детали реализации Волны 1
1. **STEP-014 (`app/packages/accounts/`, `app/tests/accounts/`, `app/docs/reports/STEP-014.md`):**
   - Адаптировать `AccountManager` и `RotationEngine` поверх `AccountMetaStore` (`@perkilo/storage`) и `KeychainSecretStore` / `SessionLease` (`@perkilo/secrets`).
   - Поддержать добавление, выбор, toggle, подтверждённое удаление, квоты/RPM, ротацию, безопасную обработку активного запроса при удалении/отключении аккаунта (без авто-replay), разрешённые способы входа (изолированная Electron session / ручной ввод без авто-чтения чужих браузерных профилей) и контролируемую миграцию `P-020.1` на синтетическом профиле.
   - Подключить `npm run test:accounts`.
2. **STEP-026 (`app/packages/models/catalog/`, `app/tests/models/catalog/`, `app/docs/reports/STEP-026.md`):**
   - Адаптировать `modelCatalog` и `remoteCatalogUpdater`: bundled fallback (работает offline), обновление с проверкой SHA-256 и лимитов размера, сохранение последнего валидного кэша при повреждённом ответе, разделение «наличия в каталоге» и «доступности аккаунту», отсутствие молчаливой подмены модели.
   - Подключить `npm run test:model-catalog`.
3. **STEP-015 (`app/packages/models/routing/`, `app/packages/models/selection/`, `app/tests/models/routing/`, `app/docs/reports/STEP-015.md`):**
   - Адаптировать выбор модели, `thinking`, трёхсостоянийный `webSearch` (`true` / `false` / `null` — не сводить `null` к `false`!), `computeMode`, ролевые правила `modelRouting` (presets, роли, наследование, `resetModelRouting` без скрытого выключения routing, `stopOnFallback`) и `crossModelReview`.
   - Подключить `npm run test:routing`.
4. **Интеграция в UI по `DESIGN-SYSTEM.md`:**
   - Пробросить безопасные именованные методы в `ipc-bridge.mjs` / `preload.cjs` (ни одного секрета/cookie в renderer!).
   - Подключить стеклянный поповер выбора модели, `thinking`/`webSearch`/`computeMode` и routing под центральным чипом верхней капсулы **Tahoe Status Island**, а также стеклянный Sheet управления аккаунтами — сохранив визуальное качество референса (при проверке UI снимай реальный скриншот Electron и проверяй визуально).

## Жёсткие ограничения и инварианты
- Не изменять ни одного файла в `research/perkilo-2026-12-22/repos/`.
- Не ослаблять защиту renderer: `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, строгий CSP (никаких inline `style="..."` и `unsafe-eval`), запрет `innerHTML`/`outerHTML`/`insertAdjacentHTML`, только именованный `window.perkilo`.
- Секреты хранятся исключительно в macOS Keychain (`KeychainSecretStore`), недоступность Keychain не приводит к plaintext fallback.
- Не заменять обязательные live-проверки подписки Perplexity mock-тестами (честно отмечать live-часть как `not checked` до отдельного согласования live-прогона с владельцем).
- Все новые и все существующие тесты (`test:acceptance`, `test:protocol`, `test:files`, `test:storage`, `test:processes`, `test:agent`, `test:ui`, `test:desktop`, `lint`, `typecheck`) должны оставаться на 100% зелёными.
