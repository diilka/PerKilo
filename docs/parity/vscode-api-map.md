# Карта замены VS Code API и классификация модулей (`vscode-api-map.md`)

- **Дата фиксации:** 2026-12-24 (`STEP-013`)
- **База анализа:** `75` исходных файлов в `repos/PerplexiCode-Kilo/src/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`).

---

## 1. Сводка модульной независимости

- **Чистые модули без импорта `vscode`: `65` из `75` файлов (`86.7%`)** — расположены в `src/core/*`, `src/api/*`, `src/cli/*` и чистом подмножестве `src/agent/*` (`task.ts`, `tools.ts`, `modes.ts`, `prompts.ts`, `diffEngine.ts`, `inlineQuickEdit.ts`, `repoMap.ts`, `shellParser.ts` и др.). Переносятся по принципу **Reuse-First** с сохранением MIT-атрибуции в `app/docs/provenance.md`.
- **Модули с прямым импортом `vscode`: ровно `10` файлов (`13.3%`)** — перечислены ниже с полной картой адаптации/замены каждого используемого API.

---

## 2. Пофайловая карта 10 `vscode`-зависимых модулей

| # | Исходный файл | Строк | Используемые `vscode.*` API | Стратегия | Desktop-замена в PerKilo | Владелец `STEP` |
|---|---|---|---|---|---|---|
| 1 | `src/storage/accountManager.ts` | 313 | `vscode.Memento`, `vscode.SecretStorage` (только DI-интерфейсы) | **Adapt (DI)** | `AccountMetaStore` / `SettingsStore` (`@perkilo/storage`) + `KeychainSecretStore` (`@perkilo/secrets`) | `STEP-006` (готово) + `STEP-014` |
| 2 | `src/config/settingsStore.ts` | 129 | `workspace.getConfiguration`, `ConfigurationTarget.Global`, `Memento`, `EventEmitter` | **Replace** | Версионированный атомарный `SettingsStore` в `~/Library/Application Support/PerKilo/settings.json` | `STEP-006` (готово) |
| 3 | `src/agent/taskStore.ts` | 111 | Типы `ExtensionContext` / `globalStorageUri` | **Replace** | `SessionJournal` (`@perkilo/storage`) с карантином повреждённых записей и редактированием секретов | `STEP-006` (готово) + `STEP-020` |
| 4 | `src/agent/coreBridge.ts` | 215 | `vscode.workspace.isTrusted` | **Adapt** | Явное состояние доверия проекта (`WorkspaceTrust` в `Main` Policy Broker) | `STEP-008` / `STEP-022` / `STEP-024` |
| 5 | `src/agent/vscodeHost.ts` | 268 | `workspace.fs`, `textDocuments`, `applyEdit`, `openTextDocument`, `showTextDocument`, `tabGroups`, `languages.getDiagnostics`, `executeDefinitionProvider`, `executeReferenceProvider`, `executeHoverProvider` | **Replace** | `BrokerAgentHost` (`@perkilo/agent`) + `FileBroker` (`@perkilo/host-files`) + `ProcessBroker` (`@perkilo/host-processes`) + `DocumentService` (`STEP-016`) + `LspManager` (`src/core/lsp.ts` в `STEP-018`) | `STEP-005`, `STEP-007`, `STEP-008` (готово) + `STEP-016`, `STEP-018` |
| 6 | `src/providers/loginProvider.ts` | 439 | `window.showQuickPick`, `showInputBox`, `showWarningMessage`, `withProgress`, `env.openExternal`, `CancellationToken` | **Adapt** | Изолированный поток входа Electron + ручной ввод сессии через `Main` -> `KeychainSecretStore` (без чтения чужих браузерных профилей) | `STEP-002` + `STEP-014` |
| 7 | `src/migration/legacyImport.ts` | 249 | `extensions.getExtension`, `ExtensionContext`, `workspace.getConfiguration`, `window.showInformationMessage` | **Adapt** | Синтетически проверенный импортёр с явным выбором файла/папки пользователем (без авто-сканирования диска) | `STEP-014` + `STEP-028` |
| 8 | `src/ui/statusBar.ts` | 54 | `window.createStatusBarItem`, `StatusBarAlignment`, `ThemeColor` | **Replace** | Верхняя парящая капсула **Tahoe Status Island** (`index.html`: проект, пилл модели/политики, индикатор worker и токен-метр) | `STEP-009` (готово) + `STEP-015`/`019` |
| 9 | `src/extension.ts` | 659 | `commands.registerCommand`, `window.registerWebviewViewProvider`, `createWebviewPanel`, `registerCodeActionsProvider`, `activeTextEditor`, `clipboard` | **Replace** | Electron `main/index.mjs` + `ipc-bridge.mjs`, Command Palette `Cmd+K`, контекстные действия CodeMirror 6 (`STEP-017`) | `STEP-004`, `STEP-009` (готово) + `STEP-017`, `STEP-029` |
| 10 | `src/agent/controller.ts` | 2680 | `Webview.postMessage`, `onDidReceiveMessage`, `showQuickPick`/`showInputBox`/`showSaveDialog`, `createFileSystemWatcher`, `createTerminal`, `vscode.diff`, `vscode.git` | **Adapt** | `ipc-bridge.mjs` + `WorkerManager` + `AgentProtocolAdapter` (`@perkilo/protocol` v1.0), стеклянные модалки/поповеры UI, встроенный Diff Viewer (`STEP-016`), Terminal Drawer (`STEP-018`/`024`) и Git/SCM адаптер (`STEP-017`/`024`) | `STEP-008`, `STEP-009` + `STEP-014`–`STEP-029` |

---

## 3. Функциональное соответствие групп `vscode.*` API

| Группа VS Code API | Назначение в исходнике | Безопасный эквивалент в PerKilo Desktop |
|---|---|---|
| `acquireVsCodeApi()` / `Webview.postMessage` | Двусторонний транспорт UI ↔ Host | Именованный `window.perkilo` (`contextBridge` в `preload.cjs`) + валидируемый `@perkilo/protocol` v1.0 (без произвольного IPC) |
| `vscode.SecretStorage` | Хранение токенов сессий Perplexity и MCP OAuth | `KeychainSecretStore` (`/usr/bin/security -i` через `stdin`) + одноразовый `SessionLease` с обнулением `Buffer`, без plaintext fallback |
| `vscode.Memento` / `workspace.getConfiguration` | Глобальные и проектные настройки, метаданные аккаунтов | `SettingsStore` и `AccountMetaStore` (`@perkilo/storage`) с атомарной записью, миграциями и карантином |
| `vscode.workspace.fs` / `WorkspaceEdit` | Чтение, поиск, запись и diff файлов | `FileBroker` (`@perkilo/host-files`) под `@perkilo/policy`: `realpath` TOCTOU guard, `expectedHash`, защита `.env` и `protected-config:` |
| `vscode.workspace.textDocuments` / `activeTextEditor` | Открытые вкладки, `dirty`-буферы, курсор, выделение, undo/redo | Базовый `DocumentStore` (`STEP-005`) → полный `DocumentService` + правый Split Stage на **CodeMirror 6** без `unsafe-eval` (`STEP-016`) |
| `vscode.diff` | Визуальное сравнение до/после правки и чекпоинтов | Inline unified diff в карточках `approval.request` (`STEP-009`, готово) + Side-by-Side / Inline Diff в CodeMirror 6 (`STEP-016`/`020`) |
| `vscode.languages.*` / `executeDefinitionProvider` | Диагностика ошибок после записи, Go to Definition, References, Hover | Автономный `LspManager` из `src/core/lsp.ts`, подключённый к `DocumentService` и `WorkspaceTrust` (`STEP-018`) |
| `vscode.window.createTerminal` (`sendText`) | Видимый пользовательский запуск `runCompletionCommand` | Контролируемый запуск в нижнем Terminal Drawer через `ProcessBroker` с явным жестом пользователя (`STEP-017`/`018`) |
| `vscode.extensions.getExtension('vscode.git')` | Чтение ветки, `git diff --cached` для commit message, worktrees | Прямые read/worktree вызовы `git` через контролируемый адаптер (`src/core/worktree.ts`, `STEP-017` и `STEP-024`) без авто-commit/push |
| `vscode.workspace.isTrusted` | Защита от автозапуска проектных hooks, MCP и LSP из чужого репо | Явный реестр доверенных канонических корней проектов в `Main` Policy Broker (`STEP-018`/`022`/`024`) |
| `vscode.env.openExternal` | Открытие внешних ссылок в браузере | `window.perkilo.openExternal(url)` → строгий фильтр `https:`/`http:` в `window-policy.mjs` (`STEP-004`/`009`, готово) |
