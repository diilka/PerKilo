# Независимый аудит безопасности и надёжности PerKilo (`audit.md`)

- **Дата:** 2026-12-24
- **Фаза аудита:** `STEP-010 (Проход A — Baseline Security Harness для контура STEP-001..STEP-009)`
- **Статус релиза:** **RELEASE BLOCKED** до завершения функциональных волн `STEP-013`–`STEP-029`, согласованного live-gate `STEP-002`/`STEP-014` и финального `STEP-010 (Проход B)`.
- **Исходный репозиторий (read-only):** `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo` — SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee` (`git status --porcelain` — пусто).
- **Среда проверки:** macOS (`darwin` arm64), Node.js `v24.19.0`, npm `12.2.0`, Electron `34.x`.

---

## 1. Выявленные и устранённые дефекты безопасности (Проход A)

В ходе независимого статического аудита и запуска adversarial-тестов `app/tests/acceptance/baseline-security-acceptance.test.mjs` были обнаружены и **исправлены** три реальных дефекта:

| ID | Приоритет | Компонент | Суть дефекта | Исправление и регрессионный тест | Статус |
|---|---|---|---|---|---|
| **SEC-010-01** | **High** | `@perkilo/protocol` (`src/redact.mjs`) | В регулярном выражении для API-ключей (`pplx-*`, `sk-*`, `ghp_*`, `xox*`) использовалась захватывающая группа `(pplx-...)`, которую `redactSecrets` ошибочно трактовал как безопасный префикс (`${prefix}[REDACTED]`), оставляя сам токен открытым в строковых логах и при сериализации. Кроме того, жадный паттерн HTTP-заголовков некорректно матчил JSON-ключи `"cookie":"[REDACTED]"`. | Группа ключей переведена в non-capturing `(?:...)`; `redactSecrets` сохраняет `args[1]` как префикс **только** при наличии второй группы `args[2]`; уточнены границы заголовков и `containsSecretLeak`. Проверено canary-тестом `[ADV-06]` и `test:protocol`. | **FIXED & VERIFIED** |
| **SEC-010-02** | **Medium** | `@perkilo/policy` (`rules.mjs`, `evaluator.mjs`) + `@perkilo/host-processes` (`process-broker.mjs`) | `ProcessBroker.evaluateCommandPolicy` передавал `resolvedCwd` вместо `this.canonicalProjectRoot` как корень workspace, а `resolveTarget`/`enforceWorktreeToolCall` безусловно помечали `bash` как `insideWorkspace: true`. Это позволяло `execute_command` с внешним `cwd` (вне проекта или вне `worktreeRoot`) обходить проверку границы workspace при `autoApprove.execute`, `permissions.allow` и `worktreeIsolation`. | `resolveTarget` и `enforceWorktreeToolCall` теперь канонически проверяют `params.cwd`; выход `cwd` за пределы проекта требует ручного `ask` (и отклоняется в `Full Auto`), а выход за `worktreeRoot` отклоняется `worktree.isolation`. Проверено тестом `[ADV-03]`. | **FIXED & VERIFIED** |
| **SEC-010-03** | **Low** | `@perkilo/host-files` (`file-broker.mjs`) + `desktop/main` (`ipc-bridge.mjs`) | Неоднозначное булево выражение `!auth.decision.target.insideWorkspace === false` в фильтрации симлинков `listFiles`; обработчик `CLEAR_HISTORY` в `ipc-bridge.mjs` удалял файлы напрямую вместо вызова `SessionJournal.clearAllHistory({ confirmed })`. | Условие в `listFiles` очищено до явной проверки разрешённых корней; `CLEAR_HISTORY` делегирован `SessionJournal.clearAllHistory` с проверкой `confirmed`. Проверено в `[ADV-01]` и `test:files`. | **FIXED & VERIFIED** |

**Открытые Critical / High дефекты безопасности в реализованном контуре `STEP-001..STEP-009`:** **0**.

---

## 2. Проверка границ доверия (`THREAT-MODEL.md` TB-1..TB-5)

| Граница / Инвариант | Доказательство (код и тесты) | Результат |
|---|---|---|
| **TB-1 (`Renderer` ↔ `Main`):** `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, строгий CSP без `unsafe-inline`/`unsafe-eval`, запрет `innerHTML` и произвольной навигации | `apps/desktop/src/main/window-policy.mjs`, `preload/preload.cjs`, `renderer/*.js`; `tests/desktop/desktop-security-and-lifecycle.test.mjs`, `tests/ui/ui-security-and-state.test.mjs`, `[ADV-05]` | **PASS** |
| **TB-2 (`Main` ↔ `Worker`):** runtime-валидация `@perkilo/protocol` v1.0, защита от prototype pollution, `MAX_ENVELOPE_BYTES = 1 MiB`, монотонный `seq`, ровно один `run.terminal` | `packages/protocol/src/schemas.mjs`, `tracker.mjs`; `packages/protocol/test/protocol.test.mjs`, `[ADV-01]` | **PASS** |
| **TB-3 (`Main` ↔ `Keychain` / Диск):** секреты только в macOS Keychain без plaintext fallback, обнуление буфера в `SessionLease`, запрет секретов в `SettingsStore` и скраббинг `SessionJournal` | `packages/secrets/src/keychain-store.mjs`, `session-lease.mjs`, `packages/storage/src/settings-store.mjs`; `tests/storage/*.test.mjs`, `[ADV-06]` | **PASS** |
| **TB-4 (`Host` ↔ `Workspace & Shell`):** защита от TOCTOU / symlink swap между preview и записью, контроль `expectedHash`/stale diff, защита `.env` и `protected-config:`, одноразовые approvals с `argsHash` и TTL, очистка групп процессов `-pgid` | `packages/host/files/src/file-broker.mjs`, `packages/host/processes/src/process-broker.mjs`; `tests/security/files/*.test.mjs`, `tests/processes/*.test.mjs`, `[ADV-02]`, `[ADV-03]`, `[ADV-04]` | **PASS** |
| **TB-5 (Недоверенный контент репозитория):** файлы репозитория (`AGENTS.md`, `.perplexicode/settings.json`) не выдают полномочий и не включают `Full Auto`; `PreToolUse` hook не превращает обязательный `ask` (`protected-config:`, `shell.unparseable`) в `allow` | `packages/policy/src/evaluator.mjs` (`applyCoreGateHook`); `[ADV-05]` | **PASS** |

---

## 3. Трассировка матрицы требований `P-001..P-021` (честный статус на Проходе A)

> Mock-тесты не засчитываются за live-проверки. Неподключённые функциональные ветви (`STEP-014..STEP-029`) явно помечены `not checked (BLOCKED)` и блокируют публичный релиз до `STEP-010 (Проход B)`.

| P-ID | Требование | Статус Прохода A | Доказательство / Причина блокировки |
|---|---|---|---|
| **P-001** | Подписочный доступ Perplexity, пользовательский вход | **not checked (BLOCKED)** | Локальный контрактный harness `STEP-002` пройден (`30/30`), но live-вход и продуктовый UI ждут согласованного live-gate и `STEP-014`. |
| **P-002** | Варианты входа (браузер / ручной / импорт в допустимых границах) | **not checked (BLOCKED)** | Карта входов составлена в `STEP-002.md`; продуктовая реализация — `STEP-014`. |
| **P-003** | Несколько аккаунтов, квоты, ротация, Keychain-хранение | **partial / BLOCKED** | `KeychainSecretStore`, `SessionLease` и `AccountMetaStore` (`STEP-006`, `[ADV-06]`) — `PASS`; интеграция `AccountManager` и `RotationEngine` — `STEP-014`. |
| **P-004** | Модели, compute modes, подписочный план | **not checked (BLOCKED)** | Требует `STEP-015` и `STEP-026` + live-проверку доступности. |
| **P-005** | Multi-model routing и cross-model review | **not checked (BLOCKED)** | Требует `STEP-015` + UI в `STEP-029`. |
| **P-006** | Шесть режимов, подзадачи и `todo` | **partial / BLOCKED** | Протокол 6 режимов и `TaskCoordinator` (`1..16`, каскадная отмена) в `STEP-008` — `PASS`; полная продуктовая оркестрация и UI дерева задач — `STEP-023` + `STEP-029`. |
| **P-007** | Разрешения, `autoApprove` и `Full Auto` | **PASS (базовый контур)** | `@perkilo/policy` (`evaluatePermission`, `CoreGate`, `fullAutoRefuses`), раздельные флаги в протоколе и UI; проверено в `test:files`, `test:processes`, `[ADV-02]`, `[ADV-03]`, `[ADV-05]`. |
| **P-008** | Файловые инструменты, diff и checkpoints | **partial / BLOCKED** | `FileBroker`, preview/apply diff, TOCTOU/stale guards и базовый `DocumentStore` (`STEP-005`, `STEP-009`, `[ADV-02]`) — `PASS`; полноценный редактор и UI rewind — `STEP-016`, `STEP-020`. |
| **P-009** | Команды, потоковый вывод и отмена | **PASS (агентный tool)** / `runCompletionCommand` **BLOCKED** | `ProcessBroker`, лимиты буфера, `-pgid` cleanup, `outcome not confirmed` (`STEP-007`, `[ADV-03]`) — `PASS`; видимый пользовательский запуск `runCompletionCommand` — `STEP-017`/`024`. |
| **P-010** | Контекст, repo map, правила, инспектор и compaction | **not checked (BLOCKED)** | Требует `STEP-019` + подключение поповера инспектора в `STEP-029`. |
| **P-011** | Редакторские действия и Quick Edit | **not checked (BLOCKED)** | Требует `STEP-016` (CodeMirror 6 Stage) и `STEP-017` (`insertCode`, `Cmd+I` Quick Edit, SCM). |
| **P-012** | LSP и проблемы workspace (включая post-write diagnostics) | **not checked (BLOCKED)** | Требует `STEP-018` (`LspManager` + Problems drawer). |
| **P-013** | История, экспорт, восстановление и rewind | **partial / BLOCKED** | `SessionJournal`, карантин повреждений, `exportSession` без секретов, `restoreInterruptedSession` без replay (`STEP-006`, `STEP-009`, `[ADV-06]`) — `PASS`; поиск, диагностический бандл и UI rewind — `STEP-020`. |
| **P-014** | Agents, skills, presets и безопасная установка | **not checked (BLOCKED)** | Требует `STEP-021` + UI в `STEP-029`. |
| **P-015** | MCP: серверы, каталог, OAuth, tools, resources, prompts | **partial / BLOCKED** | Политика `use_mcp_tool` в `@perkilo/policy` и контракт в `@perkilo/agent` — `PASS`; менеджер серверов, каталог и OAuth — `STEP-022`. |
| **P-016** | Hooks, journal и worktree orchestration | **partial / BLOCKED** | Защита `CoreGate` от обхода mandatory `ask` и `enforceWorktreeToolCall` (`[ADV-03]`, `[ADV-05]`) — `PASS`; `HookEngine`, жизненный цикл Git worktrees и карточки `Apply`/`Discard` — `STEP-024`. |
| **P-017** | Remote core с локальностью Perplexity-сессии | **not checked (BLOCKED)** | Требует `STEP-025`. |
| **P-018** | Каталог моделей и bundled fallback | **not checked (BLOCKED)** | Требует `STEP-026`. |
| **P-019** | Экспериментальный Project/Space mode и загрузка файлов | **not checked (BLOCKED)** | Требует `STEP-027`. |
| **P-020** | Миграция аккаунтов и совместимость CLI | **not checked (BLOCKED)** | Требует `STEP-014` и `STEP-028`. |
| **P-021** | Самостоятельная установка macOS (`.app` / `.dmg`, подпись, чистая ОС) | **partial / BLOCKED** | Electron runtime запускается автономно (`test:desktop` smoke `PASS`), но сборка `.dmg` arm64/x64, подпись/notarization и тест чистой macOS — `STEP-011`/`012`. |
