# STEP-009 — UI чата, файлов и diff

- **Дата:** 2026-12-24
- **Статус:** PASS (базовый desktop UI, безопасный транспорт, тесты UI и доступности; полное подключение функциональных подсистем STEP-014..STEP-028 выполняется в STEP-029)
- **Платформа и runtime:** macOS (`darwin`), Node.js `v24.19.0`, npm `12.2.0`

## 1. Выполненные артефакты

1. **Безопасный транспорт и управление состоянием (`app/apps/desktop/src/main/`, `preload/`, `worker/`):**
   - `constants.mjs` — добавлены именованные IPC-каналы `perkilo:approval-respond`, `perkilo:switch-project`, `perkilo:list-sessions`, `perkilo:load-session`, `perkilo:clear-history`, `perkilo:get-settings`, `perkilo:update-settings`.
   - `worker-manager.mjs` — добавлена валидация и одноразовая маршрутизация `approval.request` / `approval.response` с проверкой `approvalId`, `sessionId`, `canonicalProjectRoot`, `operation`, `argsHash` и `expiresAt`; реализован `switchProject(nextProjectRoot)` с канонизацией `realpathSync`, перезапуском worker и принудительной инвалидацией `pendingApprovals` (`approvals-invalidated`).
   - `ipc-bridge.mjs` — подключены `SettingsStore` и `SessionJournal` (`@perkilo/storage`) в `main` (секреты скрабятся и не сохраняются/не передаются в renderer); добавлены обработчики истории, настроек, смены проекта (включая `dialog.showOpenDialog`), подтверждений и строгой проверки `openExternal` (`https:`/`http:`).
   - `preload.cjs` — экспортированы исключительно именованные API в `window.perkilo` (`getState`, `startRun`, `cancelRun`, `respondApproval`, `switchProject`, `listSessions`, `loadSession`, `clearHistory`, `getSettings`, `updateSettings`, `restartWorker`, `openExternal`, `onEvent`) без `nodeIntegration` и без произвольного `ipcRenderer.send/invoke`.
   - `worker/worker.mjs` — добавлена обработка `approval.response` и детерминированный триггер `__TEST_APPROVAL__` для проверки diff/approval цикла.

2. **Desktop UI (`app/apps/desktop/src/renderer/`):**
   - `markdown.js` — безопасный DOM-рендерер Markdown (`createElement` + `textContent` без `innerHTML`): сырой HTML из модели не исполняется, ссылки открываются только по `https:`/`http:`, схемы `javascript:`, `data:`, `file:`, `vbscript:` блокируются; блоки кода снабжены кнопкой «Копировать».
   - `diff-view.js` — парсер и безопасный DOM-рендерер unified diff (`renderDiffPreview`).
   - `state-store.js` — чистый state-менеджер UI: монотонный `seq` для `stream.event`, сброс stale approvals при смене проекта/сессии или сбое worker, ручной retry без автоповтора команд, очистка полей секретов (`sanitizeForUi`).
   - `index.html`, `styles.css`, `renderer.js` — интерфейс чата, карточек `approval.request` (с точным `targetPath`, `command`, `cwd`, действующей политикой `mode`/`permissionMode`/`fullAuto` и предупреждением об отсутствии OS sandbox для shell), выбора проекта, вкладок «История сессий» и «Настройки и политика».

3. **Тесты UI и доступности (`app/tests/ui/`):**
   - `ui-security-and-state.test.mjs` — XSS/HTML injection и `javascript:`/`data:`/`file:` URI, diff preview, `long stream` (1200 чанков), stale approvals при `switchProject` и `crash`, ручной retry, инварианты доступности/клавиатуры/CSP.
   - `ipc-ui-transport.test.mjs` — сквозной IPC-транспорт с `WorkerManager`, `worker.mjs`, `SettingsStore`, `SessionJournal`, отказом/принятием approval, сменой проекта и фильтрацией `openExternal`.
   - В `app/package.json` подключён скрипт `test:ui`, расширены `lint` и `app/tsconfig.json`.

---

## 2. Полный реестр UI-сообщений и обработчиков (`webview-ui/agent/main.ts` -> PerKilo)

Все сообщения исходного webview учтены; ни одно сообщение не удалено молча.

### 2.1. Входящие сообщения (Host/Main -> Renderer)

| Исходное сообщение (`main.ts`) | Статус в STEP-009 | Механизм / Владелец интеграции |
|---|---|---|
| `state` | **Реализовано** | `window.perkilo.getState()` + `onEvent({ kind: 'state' })` (`renderer.js`) |
| `messageUpdated` | **Реализовано** | `onEvent({ kind: 'protocol', envelope })` (`stream.event`, `approval.request`, `run.terminal`) |
| `messageRemoved` | **Реализовано (эквивалент)** | Инвалидация/сброс карточек в `state-store.js` (`approvals-invalidated`) |
| `view` | **Реализовано** | Переключение вкладок `chat` / `history` / `settings` (`switchTab`) |
| `focusInput` | **Реализовано** | Фокус на `#prompt-input` и клавиатурная навигация |
| `toast` | **Реализовано** | `showToast()` в `renderer.js` |
| `addToInput` | **Связано с владельцем** | **STEP-017** (Редакторские команды, вставка кода и Quick Edit) |
| `enhancedPrompt` | **Связано с владельцем** | **STEP-015** (Модели, параметры запросов и multi-model routing) |
| `mentionResults` | **Связано с владельцем** | **STEP-019** (Контекст, repo map, инструкции и compaction) |
| `skillSearchResults` | **Связано с владельцем** | **STEP-021** (Библиотека agents, skills, bundles и presets) |
| `libraryCreated` | **Связано с владельцем** | **STEP-021** (Библиотека agents, skills, bundles и presets) |
| `diagnosticsPreview` | **Связано с владельцем** | **STEP-018** (LSP и диагностика документов/workspace) |
| `contextInspection` | **Связано с владельцем** | **STEP-019** (Контекст, repo map, инструкции и compaction) |

### 2.2. Исходящие сообщения (Renderer -> Host/Main)

| Исходное сообщение (`post({ type })`) | Статус в STEP-009 | Механизм / Владелец интеграции |
|---|---|---|
| `ready` | **Реализовано** | `init()` -> `window.perkilo.getState()` + `getSettings()` |
| `sendMessage` | **Реализовано** | `window.perkilo.startRun({ prompt, mode, permissionMode, fullAuto, autoApprove })` |
| `abort` | **Реализовано** | `window.perkilo.cancelRun(requestId, reason)` (кнопка Stop и `Escape`) |
| `askResponse` | **Реализовано** | `window.perkilo.respondApproval({ approvalId, operation, argsHash, decision })` |
| `openUrl` | **Реализовано** | `window.perkilo.openExternal(url)` (только `https:` / `http:`) |
| `copy` | **Реализовано** | `copyCodeSafe()` в `renderer.js` |
| `clearHistory` | **Реализовано** | `window.perkilo.clearHistory()` |
| `openTask` | **Реализовано (чтение)** | `window.perkilo.loadSession(sessionId)` (`SessionJournal`) |
| `updateSetting` | **Реализовано** | `window.perkilo.updateSettings(patch)` (`SettingsStore`) |
| `setMode`, `toggleFullAuto` | **Реализовано** | Параметры в composer и `SettingsStore` |
| `clearTask`, `deleteTask`, `exportTask`, `restoreCheckpoint` | **Связано с владельцем** | **STEP-020** (История задач, checkpoints, rewind и восстановление) |
| `openFile`, `insertCode`, `runCompletionCommand` | **Связано с владельцем** | **STEP-016 / STEP-017** (Модель документов, встроенный редактор, Quick Edit) |
| `openSettingsJson` | **Связано с владельцем** | **STEP-016 / STEP-029** (Безопасный просмотр/редактирование настроек без секретов) |
| `setModel`, `setThinking`, `setWebSearch`, `setComputeMode`, `setModelRouteRole`, `applyModelRoutingPreset`, `resetModelRouting`, `enhancePrompt` | **Связано с владельцем** | **STEP-015** (Модели, параметры запросов и multi-model routing) |
| `addAccount`, `removeAccount`, `toggleAccount`, `refreshAccounts`, `manageAccounts`, `setRotation` | **Связано с владельцем** | **STEP-014** (Аккаунты и жизненный цикл подписочных сессий) |
| `searchMentions`, `setContextItemExcluded`, `requestContextInspection` | **Связано с владельцем** | **STEP-019** (Контекст, repo map, инструкции и compaction) |
| `requestDiagnosticsPreview` | **Связано с владельцем** | **STEP-018** (LSP и диагностика документов/workspace) |
| `createLibraryItem`, `removeLibraryItem`, `refreshLibrary`, `openLibraryFile`, `skillSearch`, `skillInstall`, `runPreset`, `savePreset`, `deletePreset`, `installPreset`, `installPresetBundle` | **Связано с владельцем** | **STEP-021** (Библиотека agents, skills, bundles и presets) |
| `mcpAdd`, `mcpRemove`, `mcpConnect`, `mcpCatalogInstall`, `mcpOAuthLogin`, `mcpOAuthLogout`, `mcpParrotGuide`, `openMcpFile`, `runMcpPrompt` | **Связано с владельцем** | **STEP-022** (MCP: серверы, каталог, OAuth, tools, resources и prompts) |
| `toggleWorktree`, `applyWorktree`, `discardWorktree` | **Связано с владельцем** | **STEP-024** (Hooks, journal и worktree orchestration) |
| `syncProjectNow`, `resetProject` | **Связано с владельцем** | **STEP-027** (Экспериментальный Project/Space mode и загрузка файлов) |

---

## 3. Неподключённые обязательные панели (блокирующий статус до STEP-029)

Следующие обязательные панели исходного UI ещё не подключены к реальным подсистемам и **блокируют финальную приёмку** до их интеграции в своих этапах и сборки в **STEP-029**:

| Панель / Сценарий | Блокирующий статус | Владелец подсистемы |
|---|---|---|
| Панель аккаунтов, квот и подписочного логина | **BLOCKED** | STEP-014 + STEP-029 |
| Панель выбора моделей, thinking/webSearch и multi-model routing | **BLOCKED** | STEP-015 + STEP-029 |
| Встроенный редактор документов, Quick Edit и `insertCode` | **BLOCKED** | STEP-016, STEP-017 + STEP-029 |
| Панель LSP-диагностики (`diagnosticsPreview`) | **BLOCKED** | STEP-018 + STEP-029 |
| Инспектор контекста и `@`-упоминания (`contextInspection`, `mentionResults`) | **BLOCKED** | STEP-019 + STEP-029 |
| Checkpoints, rewind и экспорт задач | **BLOCKED** | STEP-020 + STEP-029 |
| Библиотека agents, skills, presets и bundles | **BLOCKED** | STEP-021 + STEP-029 |
| Панель MCP-серверов, каталога и OAuth | **BLOCKED** | STEP-022 + STEP-029 |
| Дерево подзадач и параллельных workers (`TaskCoordinator` UI) | **BLOCKED** | STEP-023 + STEP-029 |
| Карточки hooks и worktree diff/apply/discard | **BLOCKED** | STEP-024 + STEP-029 |
| Project/Space mode (`syncProjectNow`, `resetProject`) | **BLOCKED** | STEP-027 + STEP-029 |

---

## 4. Checklist доступности (Accessibility) и DOM Fixtures

### 4.1. Accessibility Checklist
- [x] Семантические ориентиры: `<header>`, `<nav role="tablist">`, `<section role="tabpanel">`, `<section role="alert">` для сбоев, `<article role="alertdialog">` для карточек подтверждения.
- [x] Клавиатурная навигация по вкладкам: `ArrowLeft`, `ArrowRight`, `Home`, `End`, `Enter`/`Space` с корректным `tabindex` (`0` / `-1`) и `aria-selected`.
- [x] Клавиатурное управление в composer: `Enter` — отправка, `Shift+Enter` — перенос строки, `Escape` — отмена активного запуска (`run.cancel`).
- [x] Видимый фокус-индикатор `:focus-visible` (`2px solid var(--focus)`).
- [x] Живые области: `aria-live="polite"` для ленты чата и статуса, `aria-live="assertive"` для области запросов подтверждения.

### 4.2. DOM / Protocol Fixtures (проверены в `app/tests/ui/`)
- **Malicious Markdown Fixture:** `<script>`, `<img onerror=...>`, `<svg onload=...>`, `javascript:alert(1)`, `data:text/html,...` -> 0 тегов `<script>`/`<img>`/`<svg>`/`<iframe>`, 0 кликабельных опасных ссылок, разрешённые `https:` ссылки вызывают `openExternal`.
- **Diff Approval Fixture:** `write_to_file` с unified diff (`---`/`+++`/`@@`/`-`/`+`) -> карточка отображает `targetPath`, `cwd`, действующую политику и построчный diff.
- **Stale Approval Fixture:** при `switchProject(projB)` после `approval.request` на `projA` отправляется `approvals-invalidated`, а повторная попытка отправить старый `approval.response` отклоняется (`ERR_APPROVAL_ALREADY_USED`).

---

## 5. Фактические результаты проверок

| Проверка | Команда (cwd: `app/`) | Exit code | Результат |
|---|---|---|---|
| Тесты UI и безопасности renderer | `npm run test:ui` | 0 | 8/8 pass, 0 fail |
| Линтер | `npm run lint` | 0 | 0 errors, 0 warnings |
| Проверка типов | `npm run typecheck` | 0 | pass |
| Тесты протокола | `npm run test:protocol` | 0 | 8/8 pass, 0 fail |
| Тесты desktop | `npm run test:desktop` | 0 | 8/8 pass, 0 fail |
| Тесты файлового брокера | `npm run test:files` | 0 | 8/8 pass, 0 fail |
| Тесты storage и secrets | `npm run test:storage` | 0 | 12/12 pass, 0 fail |
| Тесты процессов | `npm run test:processes` | 0 | 5/5 pass, 0 fail |
| Тесты агентного ядра | `npm run test:agent` | 0 | 7/7 pass, 0 fail |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто (не изменялся) |
