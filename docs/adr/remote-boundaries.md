# ADR: Границы удалённого выполнения и модель доверия (`@perkilo/remote`)

- **Статус:** Принято (`STEP-025`, Волна 4, закрывает `P-017`)
- **Дата:** 2026-12-27
- **Контекст:** Перенос и усиление подсистемы remote core (`src/core/remoteCore.ts`, `pcode serve`) из `PerplexiCode-Kilo` в автономный пакет `@perkilo/remote` для PerKilo Desktop без зависимости от `vscode.*`.

## 1. Карта размещения (Deployment & Data-Flow Map)

| Компонент / Данные | Местоположение | Примечание по безопасности |
|---|---|---|
| Perplexity credentials, cookies, CSRF | **Строго локально** (клиент / ОС Keychain через `@perkilo/secrets`) | Никогда не покидают клиентскую машину; блокируются на проводе `assertNoSessionSecretsOnWire` |
| Подписочная сессия и `CompletionProvider` | **Строго локально** (клиент) | Удалённый узел обратным RPC `llm/complete` запрашивает генерацию у клиента |
| Bearer-токен удалённого узла | **Локально** в `@perkilo/secrets` (`KeychainSecretStore` / `SessionLease`) + заголовок `Authorization` / `auth` при подключении | Fail-closed без plaintext fallback; не хранится в JSON-настройках и не логируется |
| Approvals (подтверждения опасных действий) | **Локально** в `@perkilo/protocol` (`ApprovalRegistry`) | Привязаны к `(nodeId, connectionId, endpoint, canonicalProjectRoot, sessionId, operation, argsHash)` |
| Инструменты workspace (`readFile`, `writeFile`, `deleteFile`, `runCommand`, `lsp/query`) | **Удалённый узел** (`RemoteCoreServer`) | Строго в пределах удалённого `cwd` с проверкой `resolveWorkspacePath` / `resolveRealPathSafe` |
| Передаваемые по сети данные | `prompts`, несекретные поля `CompletionResult`, код/пути, команды, `LspQueryRequest`, события/сообщения | Все исходящие и входящие фреймы проверяются на отсутствие секретов |

## 2. Допустимые адреса и защита транспорта

1. **Разрешённые схемы:**
   - Unix domain socket: `unix:///abs/path/to/serve.sock` или абсолютный путь `/abs/path/to/serve.sock` (права файла сокета `0600`, директория `0700`).
   - Шифрованный WebSocket: `wss://<host>:<port>` с обязательной проверкой TLS-сертификата (`rejectUnauthorized: true`).
   - Локальный WebSocket: `ws://127.0.0.1:<port>`, `ws://localhost:<port>`, `ws://[::1]:<port>` — plain `ws://` разрешён **исключительно** для loopback-адресов.
2. **Запрещённые адреса (`ERR_REMOTE_INVALID_ENDPOINT`):**
   - Plain `ws://` на любой не-loopback адрес (защита Bearer-токена от перехвата в открытом виде).
   - Любые другие схемы (`http://`, `https://`, `file://`, `ftp://`, пустые значения, управляющие символы).
3. Ослабление проверки TLS или отключение проверки идентичности узла ради совместимости **запрещено**.

## 3. Идентификация узла, доверие и совместимость версий

1. **Идентичность узла (`nodeId`):** сервер при рукопожатии возвращает `nodeId`, `protocolVersion`, `serverVersion`, `cwd`, `pid`, `capabilities`.
2. **Доверие и pinning:** клиент проверяет `nodeId` против списка доверенных узлов (`trustedNodeIds`) или явного обработчика доверия (`onUntrustedNode`). Если для endpoint закреплён другой `nodeId`, подключение отклоняется (`ERR_REMOTE_NODE_IDENTITY_MISMATCH`). Недоверенный узел отклоняется (`ERR_REMOTE_UNTRUSTED_NODE`).
3. **Совместимость версий:** поддерживаются только явно перечисленные версии протокола (`SUPPORTED_REMOTE_PROTOCOL_VERSIONS = ['1.0']`). Несовместимая версия немедленно отклоняется (`ERR_REMOTE_INCOMPATIBLE_VERSION`).
4. **Запрет эскалации полномочий из проекта:** удалённый узел не получает `autoApprove` или дополнительных прав из содержимого удалённого проекта.

## 4. Отмена, таймауты, потеря связи и запрет скрытого replay

1. **Неизвестный исход (`unknown`):** если связь потеряна *после* отправки удалённой операции (или истёк таймаут, либо `cancel` не получил подтверждения от сервера до разрыва), операция переводится в явное состояние `unknown` с сохранением идентификатора и типа операции.
2. **Потеря связи не доказывает отмену:** неподтверждённый `cancel` фиксируется как `cancelled_unconfirmed` / `unknown`, а не как успешная отмена.
3. **Запрет автоматического replay:** при `reconnect` ни одна операция в состоянии `unknown` не повторяется автоматически. Поздние и дублированные ответы игнорируются без повторного срабатывания обработчиков.
4. **Инвалидация approvals:** смена узла, смена проекта, `disconnect`, `reconnect` (новый `connectionId`) или закрытие приложения немедленно инвалидируют все ожидающие approvals.

## Последствия
- `P-017` закрывается на уровне `@perkilo/remote` поверх `@perkilo/secrets`, `@perkilo/protocol`, `@perkilo/policy`, `@perkilo/agent` и `@perkilo/host-processes`.
- UI-слой (`STEP-029`) получает явные состояния подключения, список операций с неизвестным исходом (`getUnknownOperations()`), и безопасные DTO без секретов.
