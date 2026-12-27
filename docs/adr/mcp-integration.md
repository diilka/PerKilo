# ADR: Интеграция Model Context Protocol (`@perkilo/mcp`)

- **Статус:** Принято (STEP-022, Волна 4)
- **Дата:** 2026-12-27
- **Контекст:** Перенос и защищённая адаптация MCP (`P-015`) из `PerplexiCode-Kilo` в автономный Electron desktop-пакет `@perkilo/mcp` без зависимости от `vscode.*`.

## Решения

1. **Единый пакет `@perkilo/mcp` поверх существующих брокеров:**
   - Секретные `env`/`headers` и токены OAuth хранятся исключительно в `@perkilo/secrets` (`KeychainSecretStore` / `SessionLease`, fail-closed, **без plaintext fallback**).
   - `stdio`-процессы запускаются в отдельной группе процессов (`detached: true` на POSIX) и завершаются через `killProcessGroup` из `@perkilo/host-processes` при `disconnect`, `switchProject`, `removeServer` и `dispose()`. MCP-процесс явно не объявляется OS-песочницей.
   - Защищённые операции (`use_mcp_tool`, `access_mcp_resource`, `list_mcp_resources`) проверяются через `evaluateBrokerPolicy` (`@perkilo/policy`) и подключаются к `AgentSessionRuntime` через `McpRegistry.createMcpAdapter()` (`McpAdapter`).

2. **Поддерживаемые транспорты и границы протокола:**
   - `stdio`: JSON-RPC 2.0 по `stdin`/`stdout` (newline-delimited JSON и `Content-Length` фреймы).
   - `http` (`streamable-http`): HTTP POST JSON-RPC 2.0 с `Mcp-Session-Id` и поддержкой ответов `application/json` и `text/event-stream`.
   - `sse`: Legacy GET SSE (`event: endpoint` с проверкой same-origin) + POST на полученный endpoint и приём ответов по SSE (`event: message`).
   - Введены жёсткие лимиты размера сообщений/ответов (`DEFAULT_MAX_MCP_MESSAGE_BYTES = 4 MiB`), валидация `jsonrpc: "2.0"`, поддержка `AbortSignal` и таймаутов без скрытого replay при `reconnect`.

3. **WorkspaceTrust, безопасные DTO и изоляция OAuth:**
   - `stdio`-серверы из `project`/`local` слоёв не запускаются при `trustProject === false` (статус `untrusted`); отзыв доверия (`setTrustProject(false)`) немедленно закрывает активные `project`/`local` `stdio`-соединения.
   - `toSafeServerConfigDto` и `McpRegistry.getSafeStates()` передают только имена ключей (`envKeys`, `headerKeys`), никогда не раскрывая разрешённые значения `env`/`headers` и токены; все ошибки санитизируются через `redactSecrets`.
   - OAuth 2.0 Authorization Code + PKCE (`S256`) с RFC 9728 / RFC 8414 discovery и loopback `127.0.0.1` callback изолирует токены по `(serverName, normalizedServerUrl)` — `logoutMcpOAuth` не затрагивает другие серверы/аккаунты.

## Последствия
- `P-015` закрыт на уровне backend/runtime API; подключение UI-панели MCP в renderer выполняется в `STEP-029` с использованием `getSafeStates()`, `installMcpCatalogEntry()`, `performMcpOAuthLogin()` и `logoutMcpOAuth()`.
