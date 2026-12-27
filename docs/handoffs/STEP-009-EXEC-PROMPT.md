# Исполнительный промпт: STEP-009 — UI чата, файлов и diff

Выполни **STEP-009 — UI чата, файлов и diff** для проекта PerKilo. Общайся и пиши документы на русском.

## Контекст и текущее состояние
- Исходный репозиторий (только для чтения): `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`).
- **STEP-001..STEP-008 пройдены**:
  - Контракты IPC/worker, `ApprovalRegistry`, `ProtocolSessionTracker` и `redactSecrets` реализованы в `@perkilo/protocol` (`app/packages/protocol/`).
  - Desktop-каркас и `WorkerManager` реализованы в `app/apps/desktop/`.
  - Модуль политик (`@perkilo/policy`) и файловый broker (`@perkilo/host-files`) реализованы в STEP-005 (`app/docs/reports/STEP-005.md`).
  - Автономное хранилище (`@perkilo/storage`) и адаптер Keychain (`@perkilo/secrets`) реализованы в STEP-006 (`app/docs/reports/STEP-006.md`).
  - Адаптер процессов (`@perkilo/host-processes`) и bash-политика реализованы в STEP-007 (`app/docs/reports/STEP-007.md`).
  - Интегрированное агентное ядро (`@perkilo/agent`: `AgentSessionRuntime`, `AgentProtocolAdapter`, `BrokerAgentHost`, `TaskCoordinator`, `mapProviderError`) реализовано и протестировано в STEP-008 (`app/docs/reports/STEP-008.md`).

## Что прочитать перед началом
1. `research/perkilo-2026-12-22/AGENT-PLAN.md` (раздел «STEP-009 — UI чата, файлов и diff»).
2. `app/docs/security/THREAT-MODEL.md` и `app/docs/security/PERMISSION-MATRIX.md`.
3. `app/docs/reports/STEP-008.md` (включая Event Trace Fixtures).
4. `app/apps/desktop/src/main/`, `app/apps/desktop/src/preload/`, `app/apps/desktop/src/renderer/`.

## Что нужно сделать (артефакты STEP-009)
1. **Desktop UI и безопасный транспорт (`app/apps/desktop/src/renderer/`, `preload/`, `main/`)**:
   - Сверить полный реестр UI-сообщений и обработчиков исходного webview (`webview-ui/agent/main.ts` в исходном репозитории) с матрицей полномочий; ни одно исходное UI-сообщение не должно быть потеряно (каждое реализовано либо связано с открытым обязательным заданием/владельцем).
   - Подключить именованные `preload` API (без `nodeIntegration` и без произвольного IPC) к `WorkerManager` / `AgentProtocolAdapter`: чат, потоковый вывод (`stream.event`), `Stop` (`run.cancel`), выбор проекта (`switchProject`), панели истории (`SessionJournal`) и настроек (`SettingsStore`).
   - Реализовать `diff preview`, карточки `approval.request` / `approval.response` (с отображением точного пути, команды, `cwd` и действующей политики/режима) и отображение ошибок/retry без автоматического повторения команд.
   - Обеспечить безопасный рендер Markdown (HTML из модели не исполняется, ссылки открываются только по `https:`/`http:`, секреты недоступны в renderer).
2. **Тесты UI, accessibility и документация (`app/tests/ui/`, `app/docs/reports/STEP-009.md`)**:
   - Подключить скрипты `test:ui` (и при необходимости `test:e2e`) в `app/package.json`.
   - Протестировать: клавиатурную навигацию, long stream, code blocks, malicious Markdown (XSS/`javascript:` URI), stale approvals после смены проекта, отказ/отмену.
   - Зафиксировать реестр UI-сообщений с владельцами, checklist доступности, screenshot/DOM fixtures и перечень ещё не подключённых обязательных панелей с блокирующим статусом.

## Ограничения
- Не изменяй файлы в `research/perkilo-2026-12-22/repos/`.
- Не включай `nodeIntegration`, `contextIsolation: false` или произвольный IPC.
- Не ломай существующие `test:protocol`, `test:desktop`, `test:files`, `test:storage`, `test:processes`, `test:agent`.

## Завершение и передача на STEP-010
1. Добейся 100% прохождения `npm run test:ui`, `npm run lint`, `npm run typecheck` и всех предыдущих `test:*` скриптов.
2. Запиши отчёт в `app/docs/reports/STEP-009.md`.
3. Подготовь исполнительный промпт для **STEP-010** в `app/docs/handoffs/STEP-010-EXEC-PROMPT.md`.
