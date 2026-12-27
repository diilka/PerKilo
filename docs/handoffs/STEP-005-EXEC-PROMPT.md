Выполни **STEP-005 — Пакет `@perkilo/core` + Безопасный Host (Файлы, Политики и Процессы)** для проекта PerKilo по утверждённому плану **v3 — Standalone Workbench**. Общайся и пиши документы на русском.

## Контекст и текущее состояние
- Исходный репозиторий (строго только для чтения): `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`).
- **Действующий план проекта:** `app/docs/PLAN-V3-WORKBENCH.md` (12 этапов, архитектура Standalone Workbench уровня Claude Code / Antigravity с переиспользованием VS Code-независимого ядра расширения и 100% сохранением возможностей `P-001`–`P-021`).
- **STEP-001..STEP-004 пройдены (`PASS`)**:
  - `STEP-001`: доказана работа `CoreSession` вне VS Code + найден и проверен патч поздних callbacks после отмены (`app/spikes/core-portability/`).
  - `STEP-002`: подтверждён live-цикл подписочного доступа Perplexity и Keychain.
  - `STEP-003`: зафиксированы `ADR-0001`, `ADR-0002`, `THREAT-MODEL`, `PERMISSION-MATRIX` и пакет `@perkilo/protocol` (`version: "1.0"`).
  - `STEP-004`: настроен корневой workspace `app/package.json` (`electron@34.5.8`, `eslint`, `typescript`) и реализован защищённый Electron desktop-каркас + `WorkerManager` на `utilityProcess.fork` (`app/apps/desktop/`).

## Что обязательно прочитать перед началом
1. `app/docs/PLAN-V3-WORKBENCH.md` (разделы 1–3, особенно `STEP-005` и инварианты безопасности).
2. `app/docs/adr/0001-process-model-and-runtime.md`, `app/docs/security/THREAT-MODEL.md`, `app/docs/security/PERMISSION-MATRIX.md`.
3. `app/docs/provenance.md`, `app/docs/reports/STEP-001.md` и `app/docs/reports/STEP-004.md`.
4. `app/packages/protocol/src/index.mjs` и `app/packages/protocol/src/tracker.mjs` (`ApprovalRegistry`, `computeArgsHash`, `redactSecrets`).
5. Исходные модули в `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/`:
   - `src/core/permissions.ts` (`evaluatePermission`, защита секретов, `protected-config:`),
   - `src/core/gate.ts` (`CoreGate`),
   - `src/core/nodeHost.ts` (`NodeAgentHost`),
   - `src/agent/tools.ts`, `src/agent/diffEngine.ts`, `src/agent/shellParser.ts`, `src/agent/task.ts` (`fullAutoRefuses` и запись/выполнение команд).

## Что нужно сделать (артефакты STEP-005)

### 1. Пакет ядра `@perkilo/core` (`app/packages/core/`) и карта происхождения
- Перенести VS Code-независимые модули из `PerplexiCode-Kilo` (`src/core/*`, `src/api/*`, `src/agent/*` — исключая файлы с runtime-зависимостью от `vscode`, такие как `extension.ts`, `controller.ts`, `vscodeHost.ts`, `coreBridge.ts`, `settingsStore.ts`, `loginProvider.ts`, `statusBar.ts`, `legacyImport.ts`) в workspace-пакет `app/packages/core/`.
- Включить проверенный в `STEP-001` фикс защиты от поздних callbacks после `abort()` в `task.ts`.
- Сохранить текст лицензии MIT, авторские права и обновить `app/docs/provenance.md` (пути, SHA, список локальных адаптаций).
- Настроить сборку/экспорт `@perkilo/core` (например, через `esbuild` или `tsc` внутри workspace `app/`) так, чтобы пакет собирался и проходил `typecheck` **без** external/stub `vscode`.

### 2. Безопасный файловый broker и контракт документов (`app/packages/host/`)
- Создать пакет `@perkilo/host` (`app/packages/host/`), использующий **оригинальные** `evaluatePermission` и `CoreGate` из `@perkilo/core` (не переписывать логику разрешений с нуля, чтобы сохранить точное соответствие раздельным состояниям `mode`, `permissionMode`, legacy `autoApprove` и `Full Auto`).
- Реализовать `FilePolicyBroker` и файловый контур `DesktopAgentHost`:
  - Поддержка `canonicalProjectRoot` и явно разрешённых `additionalDirectories`: не подменять исходную политику универсальным запретом внешних путей — разрешённые политикой внешние цели должны работать, а неразрешённые/запрещённые отклоняться без записи.
  - Защита от symlink escape и TOCTOU: канонизация через `realpath` (для новых файлов — `realpath` ближайшего существующего родительского каталога + проверка компонентов пути), фиксация версии/SHA-256 файла при расчёте diff preview и обязательная повторная проверка `realpath` + версии непосредственно перед записью (`ERR_STALE_DIFF` / повторный запрос при расхождении).
  - Атомарная запись (`temp file + rename` с сохранением прав файла), лимиты на максимальный размер чтения/поиска и защита от повреждения бинарных файлов.
  - Привязка ручных approvals к `ApprovalRegistry` (`sessionId`, `canonicalProjectRoot`, `operation`, `argsHash`, одноразовость) и инвалидация всех ожидающих операций при смене проекта (`switchProject`).
  - Контракт `DocumentBufferProvider` (единый интерфейс чтения/применения правок к открытым в памяти документам с версией и `dirty`-флагом, к которому в `STEP-008` подключится редактор CodeMirror 6).

### 3. Безопасный процессный broker (`ProcessBroker`)
- Реализовать процессный контур `DesktopAgentHost` для выполнения shell-команд:
  - Обязательная проверка точной команды и канонического `cwd` через политику (`evaluatePermission` + `CoreGate` + правила `Full Auto`): при `deny` или отказе `Full Auto` (`protected-config:`, `shell.unparseable`, `permissions.ask:`, `secrets:`) процесс **не создаётся**; при `ask` — ожидание одноразового approval; при `allow` — запуск без лишнего запроса.
  - Честная модель безопасности: shell работает с правами пользователя macOS (не объявляется OS sandbox), очищается окружение от внутренних секретов приложения.
  - Запуск команды в отдельной группе процессов (`detached: true` на macOS, `pgid = child.pid`), потоковый `stdout`/`stderr` с жёстким лимитом буфера памяти (защита от flood output), поддержка `timeoutMs` и идемпотентной отмены (`AbortSignal`).
  - Надёжное уничтожение всего дерева процессов (`process.kill(-pgid, 'SIGTERM')` → короткий grace → `process.kill(-pgid, 'SIGKILL')`) при отмене, тайм-ауте, смене проекта, `dispose()` или закрытии приложения.

### 4. Тесты и интеграция в workspace (`app/tests/host/`, `app/package.json`)
- Добавить скрипт `"test:host": "node --test tests/host/*.test.mjs"` (и при необходимости `"build:core"`) в `app/package.json`, подключить новые файлы к `lint` и `typecheck`.
- Покрыть тестами в `app/tests/host/` (используя **только** временные каталоги `fs.mkdtemp` в `os.tmpdir()`, не затрагивая реальные пользовательские конфиги и секреты):
  1. **Файлы и политика:** `../` traversal, абсолютные пути и symlinks в двух классах (запрещённая цель и явно разрешённая цель / `additionalDirectories`), подмена цели symlink между preview и записью (TOCTOU), внешнее изменение файла после preview (`stale diff`), согласованность с dirty-буфером `DocumentBufferProvider`, ошибка прав ОС (`EACCES`), лимиты больших/бинарных файлов, инвалидация при `switchProject`, защита `.env` / секретов и `protected-config:` в режимах `manual ask`, `autoApprove` и `Full Auto`.
  2. **Команды и процессы:** `allow` / `ask` / `deny`, отказ `Full Auto` на `protected-config:` и `shell.unparseable` без запуска процесса, flood вывода (ограничение буфера), дерево процессов `parent -> child -> grandchild` (`sh -c "sleep 300 & sleep 300"`), отмена (`AbortSignal`), таймаут и `dispose()` — с проверкой `process.kill(pid, 0)`, что ни одного сиротского процесса не осталось.

## Ограничения
- **Не изменяй** файлы в `research/perkilo-2026-12-22/repos/`.
- Не ломай и не удаляй существующие `app/spikes/`, `app/packages/protocol/` и `app/apps/desktop/`.
- Не реализуй в этом шаге macOS Keychain / `AccountManager` (это `STEP-006`) и UI редактора (это `STEP-008`).
- При установке любых npm-пакетов используй локальный кэш `app/.npm-cache` (желательно обходиться уже установленными зависимостями `app/` и `esbuild`/`sql.js` из локального кэша).

## Завершение и передача на STEP-006
1. Добейся 100% прохождения `npm run lint`, `npm run typecheck`, `npm run test:protocol`, `npm run test:desktop` и `npm run test:host`.
2. Запиши подробный отчёт с результатами всех проверок в `app/docs/reports/STEP-005.md`.
3. Подготовь исполнительный промпт для **STEP-006 — Хранилище, macOS Keychain и Провайдерский контур Perplexity** (согласно `app/docs/PLAN-V3-WORKBENCH.md`) в `app/docs/handoffs/STEP-006-EXEC-PROMPT.md` и выведи его в финальном ответе.
