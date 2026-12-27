# STEP-008 — Продуктовая интеграция агентного ядра

- **Дата:** 2026-12-24
- **Статус:** PASS (локальный и интеграционный контур с детерминированным mock provider; live-сценарий — `not checked`, см. раздел 4)
- **Платформа и runtime:** macOS (`darwin`), Node.js `v24.19.0`, npm `12.2.0`

## 1. Выполненные артефакты

1. **Пакет агентного ядра (`app/packages/agent/`, `@perkilo/agent`):**
   - `src/contracts.mjs` — типизированные точки подключения и нормализаторы `HookAdapter`, `McpAdapter`, `WorktreeAdapter`, `CompletionProvider` (`normalizeHookAdapter`, `normalizeMcpAdapter`, `normalizeWorktreeAdapter`).
   - `src/provider-errors.mjs` — `mapProviderError` и `safeLogLine` с `redactSecrets`, `containsSecretLeak` и `createSafeErrorPayload` (`@perkilo/protocol`), гарантирующие отсутствие токенов, cookies и ключей в логах, журнале и UI.
   - `src/task-coordinator.mjs` — `TaskCoordinator` и `runWithConcurrencyLimit` / `normalizeMaxParallelTasks`: явные идентификаторы `rootTaskId` / `parentTaskId` / `taskId`, владельцы ресурсов (`ownerId`, `resourceScope`, `worktreeName`), иерархическая область отмены (отмена root отменяет всех потомков) и ограничение числа одновременно активных задач по исходной семантике (`1..16`, по умолчанию `3`).
   - `src/agent-host.mjs` — `BrokerAgentHost`: явная реализация `AgentHost` для `CoreSession`, маршрутизирующая `readFile`, `writeFile` и `deleteFile` через `FileBroker` (`@perkilo/host-files`), а `runCommand` — через `ProcessBroker` (`@perkilo/host-processes`) под единой политикой `@perkilo/policy`.
   - `src/session-runtime.mjs` — `AgentSessionRuntime`:
     - Жизненный цикл сессии и `CoreSession` (`app/spikes/core-portability/dist/core.cjs`).
     - Единый `ApprovalRegistry` для файловых и командных операций, а также не-брокерных `ask` (`request_limit`, `followup`), с мгновенным отказом при `api_failed` / `api_req_failed` без бесконечного retry.
     - Интеграция `SessionJournal` (`@perkilo/storage`) и `KeychainSecretStore` / `SessionLease` (`@perkilo/secrets`) с обнулением буфера секрета после завершения запроса.
     - `recoverInterrupted()` на базе `restoreInterruptedSession` без автоматического replay команд и записей с неподтверждённым результатом (`autoReplayed: false`, `status: 'outcome not confirmed'`).
     - `switchProject()` с отменой активных задач/процессов и инвалидацией всех pending approvals и previews.
     - Точки `runHook()` (с `applyCoreGateHook` для `PreToolUse`) и `invokeMcpTool()` (под `evaluateBrokerPolicy`).
   - `src/protocol-adapter.mjs` — `AgentProtocolAdapter` для маршрутизации `handshake.init`/`handshake.ack`, `run.start`, монотонных `stream.event` (`seq`), `approval.request`/`approval.response`, идемпотентного `run.cancel`, `run.terminal` и `worker.shutdown` через `@perkilo/protocol` (`ProtocolSessionTracker`, `validateEnvelope`).
   - `src/index.mjs` — единая точка входа пакета.

2. **Конфигурация и интеграционные тесты (`app/tests/integration/agent/`):**
   - В `app/package.json` добавлен скрипт `test:agent` и расширен `lint`; в `app/tsconfig.json` включены `packages/agent/src/**/*.mjs` и `tests/integration/agent/**/*.mjs`.
   - `app/tests/integration/agent/agent-runtime.test.mjs` — 7 интеграционных сценариев:
     1. Полный цикл `chat -> read -> diff -> approval -> write -> command` через `AgentProtocolAdapter`, `KeychainSecretStore` (`SessionLease` с проверкой обнуления `Buffer`), `SessionJournal` и проверкой монотонного `seq` и отсутствия утечки канареечного токена.
     2. Отказ в approval (`decision: 'no'`) для `write_to_file` и `execute_command` — отсутствие изменений на диске и запуска команды, возврат `ERR_PERMISSION_DENIED`.
     3. Идемпотентный `cancelRun` во время активной команды (`sleep 30`) и подавление поздних `stream.event` после отмены.
     4. Сбой провайдера с токенами в сообщении и заблокированный Keychain (`ERR_KEYCHAIN_LOCKED`) — безопасный mapping ошибок без утечек.
     5. Восстановление после сбоя (`recoverInterrupted`) — `command_start` без `command_end` помечается как `outcome not confirmed`, `autoReplayed: false`, провайдер не вызывается.
     6. Смена проекта (`switchProject`) — инвалидация pending approvals и previews.
     7. `TaskCoordinator` (лимиты `1..16`, default `3`, сохранение порядка и иерархическая отмена), `PreToolUse` hook с `applyCoreGateHook` и политика MCP в режиме `plan`.

## 2. Event Trace Fixtures (для интеграции UI в STEP-009)

### 2.1. Успешный цикл `chat -> read -> diff -> approval -> write -> command`

```json
[
  { "type": "handshake.init", "requestId": "req-hs-1", "sessionId": "sess-step008-full", "payload": { "protocolVersion": "1.0", "canonicalProjectRoot": "<workspace>" } },
  { "type": "handshake.ack", "requestId": "req-hs-1", "sessionId": "sess-step008-full", "payload": { "protocolVersion": "1.0", "workerPid": 12345, "capabilities": ["core.run", "core.cancel", "core.approval"] } },
  { "type": "run.start", "requestId": "req-run-1", "sessionId": "sess-step008-full", "payload": { "mode": "code", "permissionMode": "default", "fullAuto": false } },
  { "type": "stream.event", "requestId": "req-run-1", "payload": { "seq": 1, "kind": "ui" } },
  { "type": "stream.event", "requestId": "req-run-1", "payload": { "seq": 2, "kind": "text", "partial": true } },
  { "type": "approval.request", "requestId": "req-run-1", "payload": { "approvalId": "apr-...", "operation": "write_to_file", "targetPath": "<workspace>/hello.txt", "argsHash": "<sha256>", "diff": "..." } },
  { "type": "approval.response", "requestId": "req-run-1", "payload": { "approvalId": "apr-...", "operation": "write_to_file", "argsHash": "<sha256>", "decision": "yes" } },
  { "type": "approval.request", "requestId": "req-run-1", "payload": { "approvalId": "apr-...", "operation": "execute_command", "command": "echo AGENT_CMD_OK", "cwd": "<workspace>", "argsHash": "<sha256>" } },
  { "type": "approval.response", "requestId": "req-run-1", "payload": { "approvalId": "apr-...", "operation": "execute_command", "argsHash": "<sha256>", "decision": "yes" } },
  { "type": "run.terminal", "requestId": "req-run-1", "sessionId": "sess-step008-full", "payload": { "outcome": "completed", "summary": "All steps completed safely." } }
]
```

### 2.2. Идемпотентная отмена (`run.cancel`)

```json
[
  { "type": "run.start", "requestId": "req-cancel-1" },
  { "type": "run.cancel", "requestId": "req-cancel-1", "payload": { "reason": "User pressed Stop" } },
  { "type": "run.cancel", "requestId": "req-cancel-1", "payload": { "reason": "Duplicate cancel" } },
  { "type": "run.terminal", "requestId": "req-cancel-1", "payload": { "outcome": "cancelled" } }
]
```

### 2.3. Сбой Keychain / провайдера (`run.terminal` с `failed`)

```json
{
  "type": "run.terminal",
  "requestId": "req-locked-1",
  "payload": {
    "outcome": "failed",
    "error": {
      "code": "ERR_KEYCHAIN_LOCKED",
      "message": "macOS Keychain is locked.",
      "retriable": true,
      "requestId": "req-locked-1"
    }
  }
}
```

## 3. Фактические результаты проверок

| Проверка | Команда (cwd: `app/`) | Exit code | Результат |
|---|---|---|---|
| Интеграционные тесты ядра | `npm run test:agent` | 0 | 7/7 pass, 0 fail |
| Линтер | `npm run lint` | 0 | 0 errors, 0 warnings |
| Проверка типов | `npm run typecheck` | 0 | pass (`tsc -p tsconfig.json --noEmit` + `@perkilo/protocol`) |
| Тесты протокола | `npm run test:protocol` | 0 | 8/8 pass, 0 fail |
| Тесты desktop | `npm run test:desktop` | 0 | 8/8 pass, 0 fail |
| Тесты файлового брокера | `npm run test:files` | 0 | 8/8 pass, 0 fail |
| Тесты storage и secrets | `npm run test:storage` | 0 | 12/12 pass, 0 fail |
| Тесты процессов | `npm run test:processes` | 0 | 5/5 pass, 0 fail |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто (не изменялся) |

## 4. Статус live-сценария и передача на STEP-009

- **Live-сценарий (Perplexity / реальный аккаунт):** `not checked` — в текущей среде отсутствуют сетевое согласование live-gate (см. `app/docs/reports/STEP-002.md` и `app/docs/subscription-live-gate.md`) и тестовые учётные данные аккаунта. Подтверждена только детерминированная интеграция с mock provider и `InMemoryKeychainBackend`.
- **API для STEP-009:** `AgentSessionRuntime`, `AgentProtocolAdapter`, `BrokerAgentHost`, `TaskCoordinator`, `mapProviderError`, `safeLogLine`, `createDefaultAutoApprove` (`@perkilo/agent`).
- **Ограничения:** реальные внешние реализации `HookAdapter`, `McpAdapter`, `WorktreeAdapter` и живого провайдера подключаются на своих этапах (STEP-013..STEP-023) через зафиксированные контракты `contracts.mjs`.
