# Отчёт по STEP-025: Remote core и границы удалённого выполнения

- **STEP-ID:** `STEP-025` (закрывает `P-017`)
- **Агент:** Antigravity (Волна 4)
- **Дата:** 2026-12-27
- **Исходный репозиторий (read-only):** `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, `git status --porcelain` — пусто)

## 1. Прочитанные документы и версии контрактов
- `research/perkilo-2026-12-22/AGENT-PLAN.md` (версия 2.2, раздел `STEP-025` и шаблон отчёта)
- `app/packages/secrets/src/keychain-store.mjs` (`KeychainSecretStore`), `app/packages/secrets/src/session-lease.mjs` (`SessionLease`)
- `app/packages/protocol/src/tracker.mjs` (`ApprovalRegistry`), `app/packages/protocol/src/schemas.mjs` (`computeArgsHash`), `app/packages/protocol/src/redact.mjs` (`containsSecretLeak`, `redactSecrets`)
- `app/packages/policy/src/evaluator.mjs`, `app/packages/policy/src/rules.mjs` (`resolveWorkspacePath`, `resolveRealPathSafe`)
- `app/packages/host/processes/src/shell-runner.mjs` (`killProcessGroup`)
- `app/packages/agent/src/contracts.mjs`, `app/packages/agent/src/agent-host.mjs`
- `app/docs/provenance.md`

## 2. Цель и подтверждённое исходное состояние
Цель: закрыть `P-017` — настройка подключения, `connect`/`disconnect`, выполнение поддерживаемых операций, отмена и потеря связи с сохранением строгой локальности Perplexity-сессии.

Аудит исходника (`package.json:262–271, 939–943`, `README.md:52`, `src/agent/controller.ts:225–285`, `src/cli/index.ts`, `src/core/remoteCore.ts`, `test/release-4.0.test.ts`) подтвердил:
- Исходный `remoteCore.ts` реализует двунаправленный JSON-RPC 2.0 поверх Unix domain socket (`0600`) и RFC 6455 WebSocket с constant-time проверкой Bearer-токена (`verifyBearerTokenConstantTime`), фильтром `assertNoSessionSecretsOnWire` и reverse-proxy `llm/complete` на локальный клиент.
- При этом в исходнике отсутствовали: проверка совместимости версии протокола, запрет не-loopback `ws://`, проверка идентичности/доверия узла (`nodeId` / pinning), привязка approvals к `(nodeId, connectionId, endpoint, project, operation, argsHash)`, явное отслеживание неизвестного исхода (`unknown`) при потере связи/таймауте/неподтверждённом `cancel` и защита от поздних/дублированных ответов; а также `session/run` в `remoteCore.ts` включал `autoApproveWrite: true, autoApproveExecute: true` по умолчанию.

## 3. Выполненные действия: перенос, адаптация, замена, новые компоненты
- **ADR и карта размещения (`app/docs/adr/remote-boundaries.md`):**
  - Зафиксированы границы размещения: Perplexity credentials, cookies, CSRF и `CompletionProvider` остаются строго на локальном клиенте; Bearer-токен хранится в `@perkilo/secrets`; approvals привязаны к узлу/соединению/проекту/операции в `@perkilo/protocol`; инструменты workspace исполняются на удалённом узле.
- **Валидация, кодек и RPC-канал (`errors.mjs`, `validation.mjs`, `ws-codec.mjs`, `rpc-peer.mjs`):**
  - Перенесены и усилены `assertNoSessionSecretsOnWire` (+ `containsSecretLeak`), `verifyBearerTokenConstantTime`, `encodeWsFrame`, `WsStreamAdapter` (лимит `8 MiB`), `BidirectionalRpcPeer` (таймауты, дедупликация поздних и дублированных ответов).
  - Добавлены `validateRemoteEndpoint` (разрешены `unix://`, `wss://` с `rejectUnauthorized: true`, и `ws://` только для loopback `127.0.0.1`/`localhost`/`::1`; запрещён не-loopback `ws://`) и `isProtocolVersionCompatible`.
- **Учётные данные и approvals (`credentials.mjs`, `approvals.mjs`):**
  - `RemoteCredentialsStore` поверх `KeychainSecretStore` / `SessionLease` (fail-closed, без plaintext fallback).
  - `RemoteApprovalManager` поверх `ApprovalRegistry` и `computeArgsHash` с привязкой к `(nodeId, connectionId, endpoint, canonicalProjectRoot, sessionId, operation, argsHash)` и инвалидацией при смене узла, проекта, `disconnect`/`reconnect` или закрытии.
- **Сервер и клиент (`server.mjs`, `client.mjs`):**
  - `startRemoteCoreServer`: Unix socket (`0600`) и/или `ws`/`wss`, `resolveWorkspacePath`/`resolveRealPathSafe` (`@perkilo/policy`), `killProcessGroup` (`@perkilo/host-processes`), `nodeId`/`protocolVersion`/`capabilities`, запрет эскалации прав из проекта, аудит трафика (`getWireAuditFrames`).
  - `RemoteCoreClient`, `RemoteAgentHost`, `RemoteConnectionManager`: проверка `nodeId`/доверия (`trustedNodeIds`, `pinnedNodeId`, `onUntrustedNode`), явный трекинг `unknownOperations` при потере связи после отправки, таймауте или неподтверждённом `cancel`, сохранение `unknownOperations` при `reconnect` без автоматического replay side effects, `switchProject`, `dispose()`.

## 4. Изменённые файлы и происхождение кода
- Новый пакет: `app/packages/remote/` (`package.json`, `src/{index,errors,validation,ws-codec,rpc-peer,credentials,approvals,server,client}.mjs`).
- Новые тесты: `app/tests/remote/{validation-credentials-approvals,two-node-lifecycle}.test.mjs`.
- Документация и конфиги: `app/docs/adr/remote-boundaries.md`, `app/docs/reports/STEP-025.md`, `app/docs/provenance.md`, `app/package.json` (`test:remote`, `lint`), `app/tsconfig.json`, symlink `app/node_modules/@perkilo/remote`.
- Происхождение и MIT-атрибуция зафиксированы в `app/docs/provenance.md`.

## 5. Команды и результаты проверок (cwd: `app/`)
| Проверка | Команда | Exit code | Результат |
|---|---|---|---|
| Тесты Remote | `npm run test:remote` | 0 | **9/9 PASS** (0 fail, 0 skip) |
| Линтер | `npm run lint` | 0 | **0 errors** |
| Проверка типов | `npm run typecheck` | 0 | **0 errors** |
| Полный регрессионный набор (все 22 `test:*` скрипта) | `for s in test:protocol ... test:remote; do npm run "$s"; done` | 0 | **100% PASS** (все 22 набора зелёные) |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто |

Что не запускалось: подключение к внешнему физическому удалённому хосту по `wss://` — вместо этого на локальном стенде двух узлов проверены Unix socket (`0600`) и WebSocket с полным циклом RPC, обратным прокси `llm/complete` и инъекцией сетевых сбоев; правила валидации `wss://` и запрет не-loopback `ws://` проверены unit-тестами.

## 6. Тестовые fixtures и артефакты
- Контролируемый стенд двух узлов (`startRemoteCoreServer` в изолированном temp workspace + `RemoteCoreClient` / `RemoteConnectionManager` + `InMemoryKeychainBackend`): `app/tests/remote/two-node-lifecycle.test.mjs`.
- Тесты валидации адресов, фильтра секретов, Keychain-токенов и привязки approvals: `app/tests/remote/validation-credentials-approvals.test.mjs`.

## 7. Критерии приёмки
- `connect` / `disconnect` (Unix socket `0600`, WebSocket), `capabilities`: **PASS**
- Отказ аутентификации, недоверенный узел, подмена `nodeId`, несовместимая версия, недопустимый адрес: **PASS**
- Выполнение обязательных операций (`readFile`, `writeFile`, `deleteFile`, `runCommand`, `lspQuery`, `session/run` + `llm/complete` + `session/ask`): **PASS**
- `timeout`, разрыв до/после запуска операции, поздний/дублированный ответ, `cancel` без подтверждения: **PASS**
- `reconnect` без автоматического replay side effects, явное сохранение `unknown` исходов: **PASS**
- Привязка approvals к `(nodeId, connectionId, endpoint, project, operation, argsHash)` и инвалидация при смене проекта/узла/закрытии: **PASS**
- Строгая локальность Perplexity-сессии (отсутствие credentials в удалённом workspace, на проводе и в логах): **PASS**
- UI-индикация `remote` / `unknown` в `apps/desktop/src/renderer/`: **not checked** (передано в `STEP-029` согласно `AGENT-PLAN.md`).

## 8. Остаточные риски, блокеры, решение
- **Риски:** удалённый узел сам по себе не является OS-песочницей; в реальной сети `wss://` требует валидного TLS-сертификата (проверка `rejectUnauthorized: true` включена и не отключается).
- **Блокеры:** отсутствуют.
- **Решение:** **continue** (передача в `STEP-029` для UI-интеграции и `STEP-010 Проход B` для финального аудита).

## 9. Передача следующему агенту (`STEP-029`)
- **`@perkilo/remote`**: `RemoteConnectionManager`, `RemoteCoreClient`, `RemoteAgentHost`, `RemoteCredentialsStore`, `RemoteApprovalManager`, `startRemoteCoreServer`, `validateRemoteEndpoint`, `REMOTE_ERROR_CODES`.
- **Для UI (`STEP-029`):** использовать `client.getState()` (`executionMode: 'remote'`, `status`, `nodeId`, `unknownOperations`, `pendingApprovals`) для раздельного отображения локального/удалённого выполнения и операций с неизвестным исходом (`acknowledgeUnknownOperation(operationId)` после проверки пользователем); не передавать Bearer-токен в renderer (работать через `RemoteCredentialsStore` в main/worker).
