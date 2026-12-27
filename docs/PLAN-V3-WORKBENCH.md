# PerKilo: Улучшенный план реализации (v3 — Standalone Workbench)

- **Дата:** 2026-12-24
- **Статус:** Утверждено владельцем (2026-12-24) — действующий план реализации начиная с `STEP-005` (эволюция `AGENT-PLAN.md` v2-draft после прохождения `STEP-001`–`STEP-004` и аудита кодовой базы `PerplexiCode-Kilo` SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`)
- **Продуктовая цель:** Полноценное самостоятельное macOS-приложение класса **Claude Code Desktop / Antigravity** на базе всех возможностей расширения `PerplexiCode-Kilo` (`P-001`–`P-021`) и оригинального подписочного доступа Perplexity.

---

## 1. Почему план v2 требовал переработки (доказательства из исходного кода)

План v2 (`29` этапов) составлялся до runtime-проверок и исходил из гипотезы, что каждую подсистему расширения нужно перепроектировать в отдельный новый пакет (`app/packages/policy`, `models/routing`, `models/catalog`, `accounts`, `context`, `hooks`, `worktrees`, `language-services`, `remote` и т.д.), а UI собирать заново в два прохода (`STEP-009` и `STEP-029`).

Прямой аудит импортов `PerplexiCode-Kilo` показал принципиально иную картину:

1. **90% бизнес-логики расширения УЖЕ отвязано от VS Code** (автор расширения сам выделил автономное ядро под свой CLI `src/cli/index.ts`):
   - **Весь `src/core/*` (37 модулей)** и **весь `src/api/*` (12 модулей)** содержат **0 импортов `vscode`**. В них уже готовы и протестированы: `CoreSession`, `evaluatePermission`, `CoreGate`, `NodeAgentHost`, `LspManager` (готовый standalone Node LSP-клиент на 776 строк), `McpRegistry` + `McpCatalog` + `McpOAuth`, `Worktree`, `HookEngine`, `SessionJournal`, `Compaction`, `ContextInspector`, `ModelRouting`, `CrossReview`, `Library` (`skills`/`agents`/`presets`), `RemoteCore`, `Diagnostics`.
   - **`AccountManager` (`src/storage/accountManager.ts`)** использует `vscode` только как тип для двух интерфейсов: `Memento` и `SecretStorage` (`get` / `store` / `delete` / `onDidChange`). Подстановка `FileMemento` и нашего `KeychainSecretStorage` запускает весь мульти-аккаунт и `RotationEngine` без переписывания логики.
   - **`inlineQuickEdit.ts`, `diffEngine.ts`, `repoMap.ts`, `shellParser.ts`, `tools.ts`, `modes.ts`, `prompts.ts`** в `src/agent/` также не зависят от `vscode`.
2. **Весь агентный фронтенд (`webview-ui/agent/main.ts` — 2536 строк + `styles.css` + `icons.ts`) уже готов:**
   - В нём уже реализованы все панели (чат, стриминг, модели, compute modes, routing, аккаунты, MCP, skills/presets, инспектор контекста, checkpoints, карточки worktree, история).
   - Единственная точка привязки к VS Code — вызов `acquireVsCodeApi()` (`postMessage` + `window.addEventListener('message')`). Переписывать эти 2500 строк с нуля в `STEP-009` и затем 20 шагов держать панели отключёнными до `STEP-029` бессмысленно и рискованно.
3. **Чего реально не хватает для уровня Antigravity / Claude Code Desktop:**
   - В VS Code расширение жило в узкой боковой панели, а дерево файлов, вкладки кода, визуальный Diff, выделение кода для `Cmd+I` Quick Edit и терминал предоставлял сам редактор VS Code.
   - Чтобы `PerKilo` ощущался как **самостоятельная AI-среда разработки (Workbench)**, а не «вырванный из IDE сайдбар», вокруг агентного ядра нужно построить удобное рабочее пространство проекта: **Дерево файлов + Редактор/Diff Viewer (CodeMirror 6) + Панель терминала/проблем + Агентная панель**.

---

## 2. Целевая архитектура приложения (PerKilo Workbench)

```mermaid
flowchart LR
    subgraph Renderer["Renderer Process (sandbox: true, CSP, no Node/FS/Secrets)"]
        FT["Workspace Sidebar\n(Проекты, Дерево файлов, Cmd+P)"]
        ED["Editor & Diff Stage\n(CodeMirror 6, Multi-tab, Inline/Split Diff, Cmd+I Quick Edit)"]
        TM["Terminal & Diagnostics Drawer\n(Потоковый вывод команд, PTY, LSP Problems)"]
        AG["Agent UI Panel\n(Адаптированный webview-ui: чат, режимы, MCP, модели, аккаунты)"]
    end

    subgraph Preload["Preload (contextBridge)"]
        PB["window.perkilo\n(Только именованные типизированные методы)"]
    end

    subgraph Main["Main Process (Policy & Capability Broker)"]
        POL["Policy & Path Broker\n(realpath, TOCTOU, single-use approvals)"]
        DOC["Document Service\n(Единый источник буферов и версий файлов)"]
        KEY["KeychainSecretStorage\n(macOS Keychain, SessionLease, Redaction)"]
        PRM["Process & PTY Broker\n(pgid tree cleanup, lifecycle worker)"]
    end

    subgraph Worker["Agent Worker (Electron utilityProcess)"]
        DC["DesktopController\n(Адаптированный диспетчер controller.ts)"]
        CS["CoreSession + @perkilo/core\n(Оригинальные src/core + src/api + src/agent)"]
    end

    Renderer <--> Preload <--> Main <--> Worker
```

### Незыблемые инварианты безопасности (сохраняются на 100%)
1. **Renderer без привилегий:** `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, строгий CSP (без `unsafe-eval`), запрет навигации и `window.open`, только именованный `preload` мост.
2. **Секреты только в macOS Keychain (`ADR-0002`):** никакого plaintext fallback на диск; секреты никогда не попадают в `renderer`, историю, диагностические бандлы и логи (`redactSecrets`).
3. **Раздельные измерения разрешений:** `mode`, `permissionMode`, legacy `autoApprove` и `Full Auto` не смешиваются; одноразовый `approval` привязан к `sessionId`, `canonicalProjectRoot`, операции и `argsHash`; файлы проверяются через `realpath` и версию документа до preview и перед записью (защита от TOCTOU).
4. **Честная модель процессов (`ADR-0001`):** shell и локальные MCP/LSP-серверы работают с правами пользователя (не объявляются OS sandbox), требуют `WorkspaceTrust` / решения политики, а их дочерние деревья процессов гарантированно очищаются по `-pgid`; после crash worker автоматический replay команд запрещён.

---

## 3. Дорожная карта: 12 этапов вместо 29 (4 пройдены, 8 впереди)

### Пройденный фундамент
- **STEP-001 (PASS):** Доказана работа реального `CoreSession` вне VS Code + патч поздних событий после отмены.
- **STEP-002 (PASS):** Подтверждён live-цикл подписочного провайдера Perplexity и браузерного/Keychain контура.
- **STEP-003 (PASS):** Зафиксированы `ADR-0001`, `ADR-0002`, `THREAT-MODEL`, `PERMISSION-MATRIX` и пакет `@perkilo/protocol` v`1.0`.
- **STEP-004 (PASS):** Реализован Electron desktop-каркас (`BrowserWindow` sandbox/CSP, `preload`, `WorkerManager` на `utilityProcess.fork`, тесты lifecycle и crash).

---

### Веха 1 — Автономный защищённый бэкенд (переиспользование ядра без дублирования)

#### STEP-005 — Пакет `@perkilo/core` + Безопасный Host (Файлы, Политики и Процессы)
*Заменяет и объединяет прежние STEP-005 и STEP-007 без переписывания `permissions.ts` с нуля.*
- **Действия:**
  1. Собрать чистые модули `src/core/*`, `src/api/*`, `src/agent/*` (без 9 VS Code-файлов, с патчем отмены из STEP-001 и обновлением `app/docs/provenance.md`) в workspace-пакет `app/packages/core/`.
  2. Реализовать `DesktopAgentHost` и `FilePolicyBroker` поверх оригинальных `evaluatePermission` и `CoreGate`:
     - поддержка `canonicalProjectRoot` и явно разрешённых `additionalDirectories` (без искусственного запрета всех внешних путей, но с обязательной политикой `ask`/`allow`/`deny`/`Full Auto`);
     - канонизация `realpath` (защита от symlink escape), проверка версии/хеша файла между diff preview и записью (защита от stale diff / TOCTOU), атомарная запись, лимиты на размер и бинарные файлы;
     - контракт `DocumentBufferProvider` (чтобы в STEP-008 редактор и файловый брокер читали единое состояние dirty-документов).
  3. Реализовать `ProcessBroker` для `runCommand`:
     - проверка точной команды и `cwd` через политику (`protected-config:`, `shell.unparseable`, `Full Auto` отказы);
     - потоковый `stdout`/`stderr` с лимитом буфера, таймауты, идемпотентная отмена и гарантированное уничтожение дерева дочерних процессов по группе (`-pgid` `SIGTERM` → `SIGKILL`) при cancel/shutdown/crash.
- **Проверки:** `npm run test:host` (symlink/traversal в разрешённых и запрещённых зонах, TOCTOU, stale diff, `protected-config`, `Full Auto`, flood вывода, дочерние/внучатые процессы `sleep`, отсутствие сиротских процессов).

#### STEP-006 — Хранилище, macOS Keychain и Провайдерский контур Perplexity
*Объединяет прежние STEP-006, STEP-014, STEP-015 и STEP-026 в единый контур данных и подписки.*
- **Действия:**
  1. Реализовать хранилище в `~/Library/Application Support/PerKilo/`: версионированный атомарный `FileMemento`, загрузку/сохранение настроек (`settings.ts`), `SessionJournal` (`journal.ts`) с редактированием секретов и безопасным статусом прерванных команд (`outcome not confirmed`).
  2. Реализовать `KeychainSecretStorage` в `main` (по `ADR-0002`: `/usr/bin/security -i` через `stdin` без секретов в `argv`, `SessionLease`, явные ошибки `ERR_KEYCHAIN_LOCKED`/`UNAVAILABLE` без plaintext fallback).
  3. Подключить к ним оригинальные `AccountManager`, `RotationEngine`, `createPerplexityBackend`, окно/поток входа Perplexity (браузерный вход в изолированной Electron session + ручной ввод cookie, без чтения чужих браузерных профилей), `modelCatalog` + `remoteCatalogUpdater` (с bundled fallback и проверкой целостности) и `modelRouting` + `crossReview`.
- **Проверки:** `npm run test:storage-accounts` (обрыв записи, locked Keychain, ротация/квоты аккаунтов, offline fallback и повреждённый каталог моделей, все роли `modelRouting`, отсутствие секретов на диске и в логах).

---

### Веха 2 — Рабочее приложение класса Claude Code / Antigravity

#### STEP-007 — DesktopController и Полная интеграция агентного цикла в Worker
*Объединяет прежние STEP-008, STEP-013 (реестр сообщений), STEP-019 (контекст), STEP-020 (история/checkpoints) и STEP-023 (режимы/подзадачи).*
- **Действия:**
  1. Составить полную карту трассировки всех UI-сообщений и команд из `src/agent/controller.ts` → `app/docs/parity/controller-map.md` (закрывает цель `STEP-013` без лишней бумажной фазы).
  2. Адаптировать диспетчер `controller.ts` в `DesktopController` (связка `Main` ↔ `Worker` через расширенный `@perkilo/protocol`), заменив вызовы `vscode.*` на вызовы брокеров `Main`.
  3. Включить полный цикл `CoreSession`: 6 режимов (`code`, `architect`, `ask`, `debug`, `orchestrator`, `review`), последовательные и параллельные подзадачи, `todo`, раскрытие `@mentions` и изображений, `repoMap`, `ContextInspector` (с исключением элементов), `compaction`, `enhancePrompt`, историю задач, экспорт, `checkpoints` и `rewind` с подтверждением.
- **Проверки:** `npm run test:agent` (сквозные сценарии с детерминированным провайдером: чат → mentions/context → diff → approval/deny → запись → checkpoint/rewind → команда → compaction → подзадачи → crash/recovery без replay).

#### STEP-008 — Desktop Workbench UI: Агентная панель + Файловое дерево + Редактор кода и Diff
*Объединяет прежние STEP-009, STEP-016 и STEP-017. После этого шага приложение полностью готово к ежедневной живой работе.*
- **Действия:**
  1. **Workbench Shell & macOS UX:** трёхпанельный layout с изменяемыми размерами панелей, нативным меню macOS, горячими клавишами (`Cmd+O` открыть проект, `Cmd+P` поиск файла, `Cmd+N` новый чат, `Cmd+I` Quick Edit, `Cmd+J` терминал), переключателем проектов (Recent Workspaces) и диалогом `WorkspaceTrust`.
  2. **Workspace File Explorer & `DocumentService`:** дерево файлов проекта, отслеживание изменений ФС, единый сервис открытых вкладок (`dirty state`, версии, сохранение, конфликт с внешним изменением).
  3. **CodeMirror 6 Editor & Diff Review (строгий CSP без `unsafe-eval`):**
     - просмотр и редактирование файлов, переход к строке, выделение кода, undo/redo;
     - интерактивный Inline / Side-by-Side Diff для правок агента и просмотра checkpoints (`Accept` / `Reject`);
     - редакторские действия `P-011`: отправка выделения в чат, `insertCode` (с поддержкой `replaceExistingFunctionOnInsert`), потоковый `Cmd+I` Inline Quick Edit (`inlineQuickEdit.ts`), генерация commit message по `git diff --cached` (без авто-commit/push).
  4. **Интеграция полного `webview-ui/agent/`:** сборка и подключение оригинального UI агента через безопасный адаптер `window.perkilo` вместо `acquireVsCodeApi()`, экранирование Markdown/HTML, модальные окна для `QuickPick`/`InputBox`.
- **Проверки:** `npm run test:workbench` (открытие проекта, синхронизация dirty-буфера между редактором и агентом, принятие/отклонение diff, `insertCode` и Quick Edit, смена проекта с инвалидацией approvals, защита от XSS в Markdown).

---

### Веха 3 — Продвинутые инструменты, Экосистема и Релиз

#### STEP-009 — Встроенный терминал, LSP-диагностика, Git Worktrees и Hooks
*Объединяет прежние STEP-018, STEP-024 и терминальный сценарий `runCompletionCommand`.*
- **Действия:**
  1. **Нижняя панель Terminal & Problems:** отображение живого вывода команд агента и контролируемый запуск пользовательских команд (`runCompletionCommand`) в `cwd` проекта с явным действием пользователя.
  2. **LSP & Post-write Diagnostics (`P-012`):** подключение готового `LspManager` (`src/core/lsp.ts`) к `DocumentService` и `DesktopAgentHost.getDiagnostics` (definition, references, hover, автоматическая диагностика после записи файла агентом); запуск языковых серверов проекта только при наличии `WorkspaceTrust` и с гарантированной очисткой процессов при смене проекта/выходе.
  3. **Worktrees & Hooks (`P-016`):** подключение готовых `worktree.ts` и `hooks.ts` — изолированные Git worktrees для параллельных задач, UI-карточки `Apply` / `Discard` с проверкой dirty-файлов и конфликтов, `HookEngine` (доверие проекта + защита обязательных `ask` в `CoreGate`).
- **Проверки:** `npm run test:ide-services` (LSP запросы и post-write diagnostics, завершение языковых серверов, параллельные worktrees + Apply/Discard на тестовом git-репозитории, матрица `HookEngine` + `CoreGate`).

#### STEP-010 — MCP (Серверы, Каталог, OAuth), Библиотека Skills/Agents и Внешние режимы
*Объединяет прежние STEP-021, STEP-022, STEP-025, STEP-027 и STEP-028.*
- **Действия:**
  1. **MCP (`P-015`):** подключение `mcp.ts`, `mcpCatalog.ts`, `mcpOAuth.ts` с хранением OAuth-токенов и секретных headers/env в `KeychainSecretStorage` и проверкой `WorkspaceTrust` для проектных серверов.
  2. **Library (`P-014`):** подключение `library.ts` и `skillSources.ts` (агенты, skills, bundles, task presets, проверка безопасности при установке внешних skills).
  3. **Дополнительные сценарии расширения (`P-017`, `P-019`, `P-020`):**
     - `RemoteCore` (`remoteCore.ts`) — подключение к удалённому core при строгой локальности Perplexity-сессии и одноразовых approvals;
     - экспериментальный `Project/Space mode` (`projectSync.ts`) — явное согласие пользователя, предварительный список файлов, фильтрация секретов, честное разделение локального reset и удалённых данных;
     - явный импорт/экспорт состояния с CLI `pcode` (`P-020`) по выбору пользователя без автоматического чтения домашних профилей.
- **Проверки:** `npm run test:ecosystem` (stdio/HTTP MCP, OAuth storage в Keychain, установка/сканирование skills, remote disconnect/cancel, фильтрация секретов в Project sync, импорт синтетического профиля CLI).

#### STEP-011 — Сквозная регрессия соответствия (`P-001`–`P-021`) и Аудит безопасности
*Объединяет прежние STEP-029 и STEP-010.*
- **Действия:**
  - Двусторонняя сверка матрицы `P-001`–`P-021` и `controller-map.md`: у каждой возможности есть работающий UI-путь и автоматический тест.
  - Независимый E2E и security-прогон: XSS/malicious Markdown, попытки обхода `preload`, symlink/TOCTOU, утечки секретов в логах/журналах/диагностическом экспорте (`buildDiagnosticBundle`), отсутствие сиротских процессов после crash и выхода, согласованная live-проверка с подпиской Perplexity.
- **Проверки:** `npm run test:e2e` и `npm run test:security`, итоговая таблица `app/docs/parity/results.md`.

#### STEP-012 — Упаковка macOS (`.app` / `.dmg`), Чистая установка и Финальная документация
*Объединяет прежние STEP-011 и STEP-012.*
- **Действия:**
  - Настройка сборки самостоятельного macOS-приложения (`PerKilo.app` / `.dmg`, arm64/x64) со встроенным Electron runtime (без требования установленного Node.js, VS Code или CLI).
  - Конфигурация подписи / notarization (и безопасный режим ручного обновления подписанным DMG до подключения подписанного канала автообновления).
  - Проверка запуска с нуля в чистом профиле macOS (`Application Support/PerKilo`), финальное руководство пользователя и архитектора.

---

## 4. Сводная таблица соответствия (`P-001`–`P-021` → Этапы v3)

| Требования матрицы | Где закрывается в Плане v3 | Что переиспользуется из исходника | Что добавляется в Desktop |
|---|---|---|---|
| `P-001`–`P-005`, `P-018` (Подписка Perplexity, вход, аккаунты, каталог, routing, review) | **STEP-006** (+ UI в **STEP-008**) | `perplexityClient`, `accountManager`, `rotationEngine`, `modelCatalog`, `remoteCatalogUpdater`, `modelRouting`, `crossReview` | `KeychainSecretStorage`, `SessionLease`, изолированное окно входа Electron |
| `P-007`–`P-009` (Разрешения, Full Auto, файлы, diff, команды, отмена) | **STEP-005** (+ UI в **STEP-008/009**) | `permissions`, `gate`, `tools`, `diffEngine`, `shellParser`, `nodeHost` | `FilePolicyBroker` (`realpath`, TOCTOU, версии буферов), `ProcessBroker` (`-pgid` cleanup) |
| `P-006`, `P-010`, `P-013` (6 режимов, подзадачи, todo, контекст, repoMap, compaction, история, checkpoints) | **STEP-007** (+ UI в **STEP-008**) | `runner` (`CoreSession`), `task`, `modes`, `repoMap`, `contextInspector`, `compaction`, `journal`, `diagnostics` | `DesktopController`, IPC-стриминг `@perkilo/protocol`, UI истории и diff-checkpoints |
| `P-011` (Вкладки, выделение, insertCode, Quick Edit, SCM commit msg) | **STEP-008** | `inlineQuickEdit`, алгоритмы `replaceExistingFunctionOnInsert` и промпты SCM из `controller` | **Workbench UI**: Дерево файлов, `DocumentService`, редактор и Diff на CodeMirror 6 |
| `P-012`, `P-016` (LSP, post-write diagnostics, терминал, hooks, worktrees) | **STEP-009** | `lsp` (`LspManager`), `worktree`, `hooks` | Панель Terminal & Problems, привязка `LspManager` к буферам и `WorkspaceTrust` |
| `P-014`, `P-015`, `P-017`, `P-019`, `P-020` (Skills/presets, MCP+OAuth, Remote core, Project sync, CLI interop) | **STEP-010** | `library`, `skillSources`, `mcp`, `mcpCatalog`, `mcpOAuth`, `remoteCore`, `projectSync` | Keychain-хранилище для MCP OAuth, UI согласия Project sync и явного импорта CLI |
| `P-021` + Сквозная приёмка | **STEP-011**, **STEP-012** | — | E2E/security аудит, упаковка `PerKilo.app` / `.dmg` |
