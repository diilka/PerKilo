# Исчерпывающий реестр исходных деклараций (`source-inventory.md`)

- **Дата фиксации baseline:** 2026-12-24 (`STEP-013`)
- **Исходный репозиторий (read-only):** `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo`
- **Версия / SHA:** `4.5.2` / `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`
- **Связанные документы:** [scenarios.md](scenarios.md), [vscode-api-map.md](vscode-api-map.md), [AGENT-PLAN.md](../../../../research/perkilo-2026-12-22/AGENT-PLAN.md)

---

## 1. Команды расширения (`package.json` `contributes.commands` — 38 из 38)

| # | Command ID | Источник обработки | Классификация | Сценарии | Владелец `STEP` | Desktop-эквивалент в PerKilo |
|---|---|---|---|---|---|---|
| 1 | `perplexicodeKilo.newTask` | `src/extension.ts`, `controller.ts` | Adapt | `P-006.1` | `STEP-009` / `STEP-023` | Новый запуск / очистка задачи в Composer & `Cmd+N` |
| 2 | `perplexicodeKilo.history` | `extension.ts`, `controller.ts` | Adapt | `P-013.1` | `STEP-009` / `STEP-020` | Раздел «История сессий» на левой капсуле Rail |
| 3 | `perplexicodeKilo.settings` | `extension.ts`, `controller.ts` | Adapt | `P-007.1` | `STEP-009` / `STEP-029` | Раздел «Настройки и политика» (`⚙`) на левой капсуле Rail |
| 4 | `perplexicodeKilo.configureModelRouting` | `extension.ts`, `modelRouting.ts` | Reuse + UI | `P-005.1` | `STEP-015` + `STEP-029` | Поповер маршрутизации моделей в верхней статус-капсуле / `Cmd+K` |
| 5 | `perplexicodeKilo.library` | `extension.ts`, `library.ts` | Reuse + UI | `P-014.1` | `STEP-021` + `STEP-029` | Стеклянный Sheet «Agents, Skills & Presets» (`✨` / `Cmd+K`) |
| 6 | `perplexicodeKilo.toggleFullAuto` | `controller.ts:1812` | Adapt | `P-007.3` | `STEP-009` (готово) | Переключатель `Full Auto` в плашке параметров Composer |
| 7 | `perplexicodeKilo.installSkillFromSource` | `controller.ts:1640`, `skillSources.ts` | Reuse + Broker | `P-014.2` | `STEP-021` | Установка skill через staging и валидацию источника |
| 8 | `perplexicodeKilo.runPreset` | `controller.ts:1656`, `library.ts` | Reuse + UI | `P-014.3` | `STEP-021` | Быстрый запуск task preset из Composer / `Cmd+K` |
| 9 | `perplexicodeKilo.openInTab` | `extension.ts`, `controller.ts:2065` | Replace | `P-011.1` | `STEP-016` / `STEP-029` | Самостоятельное окно PerKilo + правый Split Editor Stage (`</>`) |
| 10 | `perplexicodeKilo.openChat` | `extension.ts` | Replace | `P-006.1` | `STEP-009` (готово) | Основная сцена чата на левой капсуле Rail |
| 11 | `perplexicodeKilo.addAccount` | `loginProvider.ts`, `accountManager.ts` | Adapt | `P-001.1`, `P-002.1` | `STEP-014` | Поток добавления аккаунта Perplexity + `KeychainSecretStore` |
| 12 | `perplexicodeKilo.manageAccounts` | `accountManager.ts`, `controller.ts:1831` | Reuse + UI | `P-003.1` | `STEP-014` + `STEP-029` | Стеклянный Sheet управления аккаунтами, квотами и сессиями |
| 13 | `perplexicodeKilo.selectModel` | `controller.ts:1688`, `modelCatalog.ts` | Reuse + UI | `P-004.1` | `STEP-015` + `STEP-029` | Центральный пилл выбора модели в верхней статус-капсуле |
| 14 | `perplexicodeKilo.selectComputeMode` | `controller.ts:1702` | Reuse + UI | `P-004.2` | `STEP-015` + `STEP-029` | Выбор Compute Mode (`Search` / `Computer` / `Research` / `Labs`) |
| 15 | `perplexicodeKilo.mcp.reconnect` | `controller.ts:1741`, `mcp.ts` | Reuse + Broker | `P-015.1` | `STEP-022` | Переподключение MCP-серверов через `ProcessBroker` |
| 16 | `perplexicodeKilo.mcp.login` | `controller.ts:1745`, `mcpOAuth.ts` | Reuse + Keychain | `P-015.2` | `STEP-022` | OAuth-вход MCP с сохранением токенов в macOS Keychain |
| 17 | `perplexicodeKilo.mcp.logout` | `controller.ts:1750`, `mcpOAuth.ts` | Reuse + Keychain | `P-015.2` | `STEP-022` | OAuth-выход MCP с удалением секрета из Keychain |
| 18 | `perplexicodeKilo.cycleMode` | `modes.ts`, `controller.ts` | Reuse + UI | `P-006.1` | `STEP-009` / `STEP-023` | Циклическое переключение 6 режимов (`code`..`review`) |
| 19 | `perplexicodeKilo.setRotationStrategy` | `rotationEngine.ts`, `accountManager.ts` | Reuse + UI | `P-003.2` | `STEP-014` | Выбор стратегии ротации аккаунтов |
| 20 | `perplexicodeKilo.refreshModels` | `remoteCatalogUpdater.ts`, `accountManager.ts` | Reuse + Broker | `P-004.1`, `P-018.1` | `STEP-026` + `STEP-014` | Обновление доступности моделей и квот аккаунтов |
| 21 | `perplexicodeKilo.explainCode` | `extension.ts` | Adapt | `P-011.2` | `STEP-017` | Действие редактора «Объяснить выделенный код» |
| 22 | `perplexicodeKilo.fixCode` | `extension.ts` | Adapt | `P-011.2` | `STEP-017` | Действие редактора «Исправить выделенный код / диагностику» |
| 23 | `perplexicodeKilo.improveCode` | `extension.ts` | Adapt | `P-011.2` | `STEP-017` | Действие редактора «Улучшить выделенный код» |
| 24 | `perplexicodeKilo.addToContext` | `extension.ts`, `controller.ts` | Adapt | `P-010.1`, `P-011.2` | `STEP-017` / `STEP-019` | Отправка файла/выделения в контекст Composer (`addToInput`) |
| 25 | `perplexicodeKilo.askAboutSelection` | `extension.ts` | Adapt | `P-011.2` | `STEP-017` | Добавление активного выделения из CodeMirror 6 в чат |
| 26 | `perplexicodeKilo.askAboutFile` | `extension.ts` | Adapt | `P-011.2` | `STEP-017` | Запрос объяснения активного открытого документа |
| 27 | `perplexicodeKilo.addTerminalOutput` | `extension.ts` | Adapt | `P-009.3`, `P-010.1` | `STEP-017` / `STEP-019` | Передача выделенного вывода из Terminal Drawer в чат |
| 28 | `perplexicodeKilo.generateCommitMessage` | `extension.ts` | Adapt | `P-011.4` | `STEP-017` | Генерация сообщения коммита по `git diff --cached` (без авто-commit/push) |
| 29 | `perplexicodeKilo.importLegacyAccounts` | `src/migration/legacyImport.ts` | Adapt | `P-020.1` | `STEP-014` | Явный контролируемый импорт legacy-аккаунтов по выбору пользователя |
| 30 | `perplexicodeKilo.shareAccountsWithCli` | `accountManager.ts:112`, `extension.ts` | Adapt | `P-020.2` | `STEP-028` | Явный контролируемый обмен с CLI `pcode` без авто-чтения профилей |
| 31 | `perplexicodeKilo.compactTask` | `src/core/compaction.ts` | Reuse | `P-010.3` | `STEP-019` | Принудительная компактизация контекста активной задачи |
| 32 | `perplexicodeKilo.setPermissionMode` | `permissions.ts`, `controller.ts` | Reuse + UI | `P-007.1` | `STEP-009` (готово) | Выбор `default` / `acceptEdits` / `plan` / `bypassPermissions` |
| 33 | `perplexicodeKilo.copyDiagnostics` | `src/core/diagnostics.ts`, `controller.ts:2081` | Reuse | `P-013.3` | `STEP-020` | Экспорт минимизированного диагностического бандла без секретов/кода |
| 34 | `perplexicodeKilo.inspectContext` | `contextInspector.ts`, `controller.ts:1911` | Reuse + UI | `P-010.2` | `STEP-019` + `STEP-029` | Поповер инспектора контекста из токен-метра верхней капсулы |
| 35 | `perplexicodeKilo.quickEditSelection` | `src/agent/inlineQuickEdit.ts` | Reuse + Editor | `P-011.3` | `STEP-017` | Потоковый Inline Quick Edit (`Cmd+I`) в CodeMirror 6 с diff preview |
| 36 | `perplexicodeKilo.remote.connect` | `src/core/remoteCore.ts` | Reuse + Broker | `P-017.1` | `STEP-025` | Подключение к `pcode serve` при локальности Perplexity-сессии |
| 37 | `perplexicodeKilo.remote.disconnect` | `src/core/remoteCore.ts` | Reuse + Broker | `P-017.1` | `STEP-025` | Штатное отключение от удалённого core с инвалидацией approvals |
| 38 | `perplexicodeKilo.models.updateCatalog` | `src/api/remoteCatalogUpdater.ts` | Reuse + Broker | `P-018.1` | `STEP-026` | Ручное обновление каталога моделей с проверкой SHA-256 и fallback |

---

## 2. Настройки конфигурации (`package.json` `contributes.configuration` — 64 из 64)

| # | Ключ настройки | Классификация | Сценарий | Владелец `STEP` | Примечание / Хранение в PerKilo |
|---|---|---|---|---|---|
| 1 | `perplexicodeKilo.defaultModel` | Reuse | `P-004.1` | `STEP-015` | `SettingsStore` (`Application Support/PerKilo`) |
| 2 | `perplexicodeKilo.computeMode` | Reuse | `P-004.2` | `STEP-015` | `SettingsStore` |
| 3 | `perplexicodeKilo.subscriptionPlan` | Reuse | `P-004.1` | `STEP-014` / `STEP-015` | Безопасные метаданные плана без токенов |
| 4 | `perplexicodeKilo.agent.autoApprove.enabled` | Reuse | `P-007.2` | `STEP-005`/`006`/`009` | Реализовано (`SettingsStore` + `@perkilo/policy`) |
| 5 | `perplexicodeKilo.agent.autoApprove.read` | Reuse | `P-007.2` | `STEP-005`/`006`/`009` | Реализовано |
| 6 | `perplexicodeKilo.agent.autoApprove.readOutsideWorkspace` | Reuse | `P-007.2` | `STEP-005`/`006`/`029` | Реализовано в `@perkilo/policy` |
| 7 | `perplexicodeKilo.agent.autoApprove.write` | Reuse | `P-007.2` | `STEP-005`/`006`/`009` | Реализовано |
| 8 | `perplexicodeKilo.agent.autoApprove.execute` | Reuse | `P-007.2` | `STEP-005`/`007`/`009` | Реализовано (требует `allowedCommands` и `insideWorkspace`) |
| 9 | `perplexicodeKilo.agent.autoApprove.modeSwitch` | Reuse | `P-006.1`, `P-007.2` | `STEP-005`/`023` | В схеме `AutoApproveSettings` |
| 10 | `perplexicodeKilo.agent.autoApprove.subtasks` | Reuse | `P-006.2`, `P-007.2` | `STEP-005`/`023` | В схеме `AutoApproveSettings` |
| 11 | `perplexicodeKilo.agent.autoApprove.todo` | Reuse | `P-006.2`, `P-007.2` | `STEP-005`/`023` | В схеме `AutoApproveSettings` |
| 12 | `perplexicodeKilo.agent.autoApprove.retry` | Reuse | `P-007.2` | `STEP-005`/`008` | Без автоповтора неподтверждённых side effects |
| 13 | `perplexicodeKilo.agent.autoApprove.mcp` | Reuse | `P-007.2`, `P-015.3` | `STEP-005`/`022` | Реализовано в `@perkilo/policy` |
| 14 | `perplexicodeKilo.agent.autoApprove.web` | Reuse | `P-007.2` | `STEP-005`/`019` | В схеме `AutoApproveSettings` |
| 15 | `perplexicodeKilo.agent.allowedCommands` | Reuse | `P-007.2`, `P-009.1` | `STEP-005`/`007` | Реализовано в `@perkilo/policy` (`shell-parser.mjs`) |
| 16 | `perplexicodeKilo.agent.deniedCommands` | Reuse | `P-007.2`, `P-009.1` | `STEP-005`/`007` | Реализовано в `@perkilo/policy` |
| 17 | `perplexicodeKilo.agent.maxRequestsPerTask` | Reuse | `P-006.1` | `STEP-008`/`023` | Контроль лимита шагов `CoreSession` |
| 18 | `perplexicodeKilo.agent.maxReadFileLines` | Reuse | `P-008.1` | `STEP-005`/`009` | Реализовано (`maxReadLines` в UI и `FileBroker`) |
| 19 | `perplexicodeKilo.agent.commandTimeoutSeconds` | Reuse | `P-009.1` | `STEP-007`/`009` | Реализовано (`commandTimeoutSec` в UI и `ProcessBroker`) |
| 20 | `perplexicodeKilo.agent.terminalOutputLineLimit` | Reuse | `P-009.2` | `STEP-007`/`019` | Лимит строк вывода команды в контекст |
| 21 | `perplexicodeKilo.agent.webSearch` | Reuse | `P-004.2` | `STEP-015` | Трёхсостоянийный `boolean | null` (`null` != `false`) |
| 22 | `perplexicodeKilo.agent.contextStrategy` | Reuse | `P-010.1` | `STEP-019` | Стратегия отбора контекста |
| 23 | `perplexicodeKilo.agent.maxPromptChars` | Reuse | `P-010.3` | `STEP-003`/`019` | Лимит промпта (`MAX_PROMPT_CHARS` в протоколе + контекст) |
| 24 | `perplexicodeKilo.agent.messageCharLimit` | Reuse | `P-010.3` | `STEP-019` | Лимит одного сообщения |
| 25 | `perplexicodeKilo.agent.toolResultMaxChars` | Reuse | `P-010.3` | `STEP-019` | Лимит результата tool-call |
| 26 | `perplexicodeKilo.agent.threadContextChars` | Reuse | `P-010.3` | `STEP-019` | Бюджет истории треда |
| 27 | `perplexicodeKilo.agent.threadMaxMessages` | Reuse | `P-010.3` | `STEP-019` | Максимум сообщений треда |
| 28 | `perplexicodeKilo.agent.rulesInlineMaxChars` | Reuse | `P-010.1` | `STEP-019` | Лимит инлайновых инструкций (`AGENTS.md` и др.) |
| 29 | `perplexicodeKilo.agent.language` | Reuse | `P-006.1` | `STEP-006`/`009` | Язык ответов и UI (`SettingsStore`) |
| 30 | `perplexicodeKilo.agent.customInstructions` | Reuse | `P-010.1` | `STEP-019` | Пользовательские инструкции (не выдают полномочий) |
| 31 | `perplexicodeKilo.agent.modeInstructions` | Reuse | `P-006.1`, `P-010.1` | `STEP-019`/`023` | Персональные инструкции по режимам |
| 32 | `perplexicodeKilo.agent.diffEnabled` | Reuse | `P-008.2` | `STEP-005`/`016` | Режим показа и применения diff |
| 33 | `perplexicodeKilo.agent.includeFileListOnStart` | Reuse | `P-010.1` | `STEP-019` | Включение дерева файлов при старте задачи |
| 34 | `perplexicodeKilo.agent.revealEditedFiles` | Adapt | `P-011.1` | `STEP-016` | Автооткрытие изменённого файла в правом Split Editor Stage |
| 35 | `perplexicodeKilo.excludePatterns` | Reuse | `P-008.1`, `P-010.1` | `STEP-005`/`019` | Паттерны исключения файлов при поиске и сборке контекста |
| 36 | `perplexicodeKilo.agent.permissionMode` | Reuse | `P-007.1` | `STEP-005`/`009` | Реализовано (`default`/`acceptEdits`/`plan`/`bypassPermissions`) |
| 37 | `perplexicodeKilo.agent.hooks.enabled` | Reuse | `P-016.1` | `STEP-024` | Включение `HookEngine` (требует доверия проекта) |
| 38 | `perplexicodeKilo.agent.journal.enabled` | Reuse | `P-013.1`, `P-016.1` | `STEP-006`/`024` | Включение записи JSONL-журнала сессии |
| 39 | `perplexicodeKilo.agent.readBatchSize` | Reuse | `P-008.1` | `STEP-008`/`019` | Размер пакета параллельного чтения файлов |
| 40 | `perplexicodeKilo.agent.stopOnFallback` | Reuse | `P-005.2` | `STEP-015` | Запрет молчаливого fallback модели при недоступности |
| 41 | `perplexicodeKilo.agent.repoMapEnabled` | Reuse | `P-010.1` | `STEP-019` | Генерация карты символов репозитория (`repoMap.ts`) |
| 42 | `perplexicodeKilo.agent.repoMapMaxChars` | Reuse | `P-010.1` | `STEP-019` | Лимит символов `repoMap` |
| 43 | `perplexicodeKilo.agent.autoCompactThreshold` | Reuse | `P-010.3` | `STEP-019` | Порог автоматической компактизации |
| 44 | `perplexicodeKilo.agent.autoCompactKeepSteps` | Reuse | `P-010.3` | `STEP-019` | Число сохраняемых последних шагов при compaction |
| 45 | `perplexicodeKilo.agent.worktreeEnabled` | Reuse | `P-016.2` | `STEP-024` | Изоляция задач в Git worktree |
| 46 | `perplexicodeKilo.agent.maxParallelSubtasks` | Reuse | `P-006.2` | `STEP-008`/`023` | Реализовано в `TaskCoordinator` (`1..16`, default `3`) |
| 47 | `perplexicodeKilo.agent.crossModelReview` | Reuse | `P-005.3` | `STEP-015` | Независимое cross-model ревью |
| 48 | `perplexicodeKilo.agent.crossModelReviewModel` | Reuse | `P-005.3` | `STEP-015` | Модель для cross-model ревью |
| 49 | `perplexicodeKilo.agent.autoSkills` | Reuse | `P-014.1` | `STEP-021` | Автоподбор релевантных skills без повышения привилегий |
| 50 | `perplexicodeKilo.agent.projectMode` | Reuse | `P-019.1` | `STEP-027` | Экспериментальный Project/Space mode (только с явным согласием) |
| 51 | `perplexicodeKilo.agent.projectAutoUpload` | Reuse | `P-019.1` | `STEP-027` | Управление автозагрузкой после явного согласия и фильтра секретов |
| 52 | `perplexicodeKilo.agent.projectMaxFiles` | Reuse | `P-019.1` | `STEP-027` | Лимит загружаемых файлов в Project/Space |
| 53 | `perplexicodeKilo.agent.windowsCompat` | **N/A (macOS)** | `N/A-WIN-01` | — | **Доказанная неприменимость:** `package.json:804-808` прямо указывает *"Has no effect on macOS and Linux"* (выбор между `cmd.exe`, PowerShell и Git Bash на Windows). |
| 54 | `perplexicodeKilo.agent.modelRouting.enabled` | Reuse | `P-005.1` | `STEP-015` | Включение ролевой маршрутизации моделей |
| 55 | `perplexicodeKilo.agent.modelRouting.roles` | Reuse | `P-005.1` | `STEP-015` | Карта ролей маршрутизации |
| 56 | `perplexicodeKilo.agent.fullAuto` | Reuse | `P-007.3` | `STEP-005`/`009` | Реализовано (никогда не включается из файлов workspace) |
| 57 | `perplexicodeKilo.agent.skillRegistries` | Reuse | `P-014.2` | `STEP-021` | Доверенные реестры поиска/установки skills |
| 58 | `perplexicodeKilo.rotation.maxRequestsPerMinute` | Reuse | `P-003.2` | `STEP-014` | Порог RPM для `RotationEngine` |
| 59 | `perplexicodeKilo.taskPresets` | Reuse | `P-014.3` | `STEP-021` | Пользовательские пресеты задач (без секретов) |
| 60 | `perplexicodeKilo.mcp.enabled` | Reuse | `P-015.1` | `STEP-022` | Глобальное включение подсистемы MCP |
| 61 | `perplexicodeKilo.mcp.extraConfigs` | Reuse | `P-015.1` | `STEP-022` | Дополнительные пути конфигов MCP (секреты — только в Keychain) |
| 62 | `perplexicodeKilo.remote.url` | Reuse | `P-017.1` | `STEP-025` | Адрес удалённого узла `pcode serve` (не загружается авто из репо) |
| 63 | `perplexicodeKilo.models.remoteCatalogUrl` | Reuse | `P-018.1` | `STEP-026` | URL обновления каталога моделей |
| 64 | `perplexicodeKilo.models.remoteCatalogSha256Url` | Reuse | `P-018.1` | `STEP-026` | URL контрольной суммы SHA-256 каталога моделей |

---

## 3. Полный реестр UI-сообщений (`webview-ui/agent/main.ts` ↔ `src/agent/controller.ts`)

### 3.1. Исходящие сообщения UI → Host (`64` типа в `controller.ts:1618–2079`)

| Категория | Типы сообщений (`type`) | Кол-во | Сценарии | Владелец `STEP` | Статус на 24.12.2026 |
|---|---|---|---|---|---|
| Жизненный цикл чата и задач | `ready`, `newTask`, `sendMessage`, `askResponse`, `abort`, `clearTask`, `setMode`, `toggleFullAuto` | 8 | `P-006.1`, `P-007.3`, `P-008.2`, `P-009.1` | `STEP-009` (+ `clearTask` reset в `STEP-020`) | Базовые 7 реализованы в `STEP-009`; `clearTask`/`newTask` с очисткой стека — `STEP-020`/`023` |
| Настройки, ссылки и буфер | `updateSetting`, `openUrl`, `copy`, `openSettingsJson` | 4 | `P-007.1` | `STEP-009` (`openSettingsJson` → `STEP-016`/`029`) | 3 реализованы в `STEP-009`; `openSettingsJson` — `STEP-016`/`029` |
| История, экспорт и Checkpoints | `openTask`, `deleteTask`, `clearHistory`, `exportTask`, `restoreCheckpoint` | 5 | `P-008.3`, `P-013.1`–`P-013.3` | `STEP-009` / `STEP-020` | `openTask` (чтение) и `clearHistory` в `STEP-009`; `deleteTask`, `exportTask`, `restoreCheckpoint` — `STEP-020` |
| Аккаунты и ротация | `addAccount`, `manageAccounts`, `removeAccount`, `toggleAccount`, `refreshAccounts`, `setRotation` | 6 | `P-001.1`–`P-003.2` | `STEP-014` + `STEP-029` | Назначены `STEP-014` |
| Модели и Multi-Model Routing | `setModel`, `setThinking`, `setWebSearch`, `setComputeMode`, `applyModelRoutingPreset`, `setModelRouteRole`, `resetModelRouting`, `enhancePrompt` | 8 | `P-004.1`–`P-005.2`, `P-010.4` | `STEP-015` / `STEP-019` (`enhancePrompt`) | Назначены `STEP-015` / `STEP-019` |
| Редактор, файлы и команды из UI | `openFile`, `insertCode`, `openInTab`, `runCompletionCommand` | 4 | `P-009.3`, `P-011.1`–`P-011.3` | `STEP-016` / `STEP-017` | Назначены `STEP-016` / `STEP-017` |
| Диагностика LSP и Контекст | `requestDiagnosticsPreview`, `searchMentions`, `requestContextInspection`, `setContextItemExcluded` | 4 | `P-010.1`, `P-010.2`, `P-012.1` | `STEP-018` / `STEP-019` | Назначены `STEP-018` / `STEP-019` |
| Библиотека Agents / Skills / Presets | `refreshLibrary`, `skillSearch`, `skillInstall`, `installPreset`, `installPresetBundle`, `removeLibraryItem`, `openLibraryFile`, `createLibraryItem`, `runPreset`, `savePreset`, `deletePreset` | 11 | `P-014.1`–`P-014.3` | `STEP-021` + `STEP-029` | Назначены `STEP-021` |
| MCP-серверы, каталог и OAuth | `mcpConnect`, `mcpOAuthLogin`, `mcpOAuthLogout`, `runMcpPrompt`, `mcpAdd`, `mcpCatalogInstall`, `mcpParrotGuide`, `mcpRemove`, `openMcpFile` | 9 | `P-015.1`–`P-015.3` | `STEP-022` + `STEP-029` | Назначены `STEP-022` |
| Git Worktrees | `toggleWorktree`, `applyWorktree`, `discardWorktree` | 3 | `P-016.2` | `STEP-024` + `STEP-029` | Назначены `STEP-024` |
| Project / Space Sync | `syncProjectNow`, `resetProject` | 2 | `P-019.1` | `STEP-027` + `STEP-029` | Назначены `STEP-027` |
| **Итого исходящих типов** | **Все ветви `switch (msg.type)` в `controller.ts`** | **64** | **100% покрыто** | — | **0 бесхозных сообщений** |

### 3.2. Входящие сообщения Host → UI (`13` типов в `webview-ui/agent/main.ts`)

| # | Тип сообщения (`type`) | Сценарий | Владелец `STEP` | Статус / Механизм в PerKilo |
|---|---|---|---|---|
| 1 | `state` | `P-006.1`, `P-007.1` | `STEP-009` | **Реализовано:** `window.perkilo.getState()` + `onEvent({ kind: 'state' })` |
| 2 | `messageUpdated` | `P-006.1`, `P-008.2` | `STEP-009` | **Реализовано:** `onEvent({ kind: 'protocol', envelope })` (`stream.event`, `approval.request`, `run.terminal`) |
| 3 | `messageRemoved` | `P-007.1`, `P-013.1` | `STEP-009` / `STEP-020` | **Реализовано (базово):** `approvals-invalidated` + rewind сообщений в `STEP-020` |
| 4 | `view` | `P-006.1` | `STEP-009` | **Реализовано:** переключение разделов на левой капсуле Rail (`switchTab`) |
| 5 | `focusInput` | `P-006.1` | `STEP-009` | **Реализовано:** фокус на `#prompt-input` в нижней капсуле Composer |
| 6 | `toast` | `P-006.1` | `STEP-009` | **Реализовано:** `showToast()` в `renderer.js` |
| 7 | `addToInput` | `P-011.2` | `STEP-017` | Вставка выделенного фрагмента кода/терминала в Composer |
| 8 | `enhancedPrompt` | `P-010.4` | `STEP-019` (`STEP-015` routing) | Возврат улучшенного промпта (или исходного текста + ошибка при сбое) |
| 9 | `mentionResults` | `P-010.1` | `STEP-019` | Результаты автодополнения `@`-упоминаний файлов/папок/символов |
| 10 | `skillSearchResults` | `P-014.2` | `STEP-021` | Результаты поиска внешних skills по реестрам |
| 11 | `libraryCreated` | `P-014.1` | `STEP-021` | Уведомление о создании нового agent/skill/preset элемента |
| 12 | `diagnosticsPreview` | `P-012.1` | `STEP-018` | Сводка диагностик LSP для активного файла/workspace |
| 13 | `contextInspection` | `P-010.2` | `STEP-019` | Детальный отчёт о составе отправляемого контекста и исключениях |
