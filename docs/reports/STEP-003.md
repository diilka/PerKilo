# STEP-003 — Контракты и модель угроз

- **Дата:** 2026-12-24
- **Статус:** PASS
- **Версия протокола:** `1.0` (`@perkilo/protocol`)

## 1. Выполненные артефакты

1. **ADR (`app/docs/adr/`):**
   - `app/docs/adr/0001-process-model-and-runtime.md` — трёхзвенная модель процессов Electron (`renderer` с `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, CSP; `preload` с именованным `contextBridge`; `main` как единственный Policy & Capability Broker; `agent worker` через Electron `utilityProcess.fork`), handshake (`HANDSHAKE_TIMEOUT_MS = 5000`), отмена (`CANCEL_TIMEOUT_MS = 5000`), штатное и принудительное завершение (`SHUTDOWN_GRACE_MS = 3000`, `FORCE_KILL_GRACE_MS = 2000`, очистка групп дочерних процессов `pgid`).
   - `app/docs/adr/0002-secrets-and-keychain.md` — хранение секретов исключительно в macOS Keychain (`KeychainSecretStore`) без plaintext fallback, `SessionLease` с обнулением памяти и `redactSecrets` на ошибках и логах.
2. **Пакет протокола (`app/packages/protocol/`):**
   - `package.json`, `tsconfig.json`, `src/constants.mjs`, `src/redact.mjs`, `src/schemas.mjs`, `src/tracker.mjs`, `src/index.mjs`, `src/index.d.ts`, `examples/messages.json`.
   - Envelope `{ version, requestId, sessionId, type, payload }`, лимит размера (`MAX_ENVELOPE_BYTES = 1 MiB`, `MAX_PAYLOAD_BYTES = 960 KiB`), защита от prototype pollution.
   - Схемы и runtime-валидация для `handshake.init`, `handshake.ack`, `worker.shutdown`, `run.start` (раздельные `mode`, `permissionMode`, `autoApprove`, `fullAuto`), `run.cancel` (идемпотентный), `run.terminal` (ровно один из `completed` / `cancelled` / `failed`), `stream.event` (строго монотонный `seq`), `approval.request` / `approval.response` (одноразовый `approvalId`, привязка к `sessionId`, `canonicalProjectRoot`, `operation` и SHA-256 `argsHash`, TTL и инвалидация при смене проекта), `auth.login.start`, `auth.login.status` (запрет секретов), `auth.logout`, `error` (`code`, безопасное сообщение без секретов, `retriable`, `requestId`).
3. **Модель угроз и матрица полномочий (`app/docs/security/`):**
   - `app/docs/security/THREAT-MODEL.md` — границы доверия TB-1..TB-5, явная модель для shell-команд (без ложных обещаний OS sandbox), каталог угроз T-01..T-07.
   - `app/docs/security/PERMISSION-MATRIX.md` — раздельные состояния `mode`, `permissionMode`, legacy `autoApprove` и `Full Auto`, порядок оценки `evaluatePermission` + `CoreGate` + `fullAutoRefuses`, таблица полномочий по компонентам.
4. **Тесты протокола (`app/packages/protocol/test/protocol.test.mjs`):**
   - Позитивные тесты (все примеры `examples/messages.json`, полный цикл `handshake -> run -> stream -> approval -> cancel/terminal`, `auth.*`, `worker.shutdown`).
   - Негативные тесты: `malformed` (невалидный JSON, `__proto__`, относительный путь, секретные поля и утечка токена в `error`), `oversized`, `stale-version`, `duplicate` (повторный `run.start`, второй `run.terminal`, повторный `approvalId`), `reordered` (нарушенный/дублированный `seq`, stream после terminal), некорректный `approval` (смена аргументов/`argsHash`, смена проекта, истечение TTL), `redactSecrets` / `createSafeErrorPayload`.

## 2. Результаты проверок

| Проверка | Команда (cwd: `app/packages/protocol`) | Exit code | Результат |
|---|---|---|---|
| Тесты протокола | `npm run test:protocol` | 0 | 8/8 pass, 0 fail |
| Проверка типов | `npm run typecheck` | 0 | pass (`tsc -p tsconfig.json --noEmit`) |
| Чистота исходного репо | `git -C ../../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто (не изменялся) |

## 3. Зафиксированная версия контракта и consumers

- **Версия протокола:** `1.0` (`@perkilo/protocol`)
- **Consumers (STEP-004+):**
  - `app/apps/desktop/main` (Policy Broker, lifecycle worker, Keychain adapter)
  - `app/apps/desktop/preload` (именованный `contextBridge` API)
  - `app/apps/desktop/renderer` (UI-клиент)
  - `app/packages/agent` / `worker` (обёртка вокруг `CoreSession`)
  - `app/packages/host/files`, `app/packages/host/processes`, `app/packages/storage`, `app/packages/secrets`
