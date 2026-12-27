# Отчёт по STEP-022: MCP — серверы, каталог, OAuth, tools, resources и prompts

- **STEP-ID:** `STEP-022` (закрывает `P-015`)
- **Агент:** Antigravity (Волна 4)
- **Дата:** 2026-12-27
- **Исходный репозиторий (read-only):** `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, `git status --porcelain` — пусто)

## 1. Прочитанные документы и версии контрактов
- `research/perkilo-2026-12-22/AGENT-PLAN.md` (версия 2.2, раздел `STEP-022` и шаблон отчёта)
- `app/packages/agent/src/contracts.mjs` (`McpAdapter`), `app/packages/agent/src/session-runtime.mjs` (`invokeMcpTool`)
- `app/packages/secrets/src/keychain-store.mjs` (`KeychainSecretStore`, `SessionLease`)
- `app/packages/host/processes/src/shell-runner.mjs` (`killProcessGroup`)
- `app/packages/policy/src/evaluator.mjs` (`evaluateBrokerPolicy`)
- `app/docs/provenance.md`

## 2. Цель и подтверждённое исходное состояние
Цель: закрыть `P-015` без исключения MCP из конечного продукта: конфигурация и подключение серверов, транспорты (`stdio`, `http`, `sse`), каталог, OAuth/logout, `tools`, `resources`, `prompts` и обработка отказов.

Аудит исходника (`package.json:149–165, 926–938`, `src/agent/task.ts:87–110`, `src/agent/controller.ts:478–765, 1741–1769`, `src/core/mcp.ts`, `src/core/mcpCredentials.ts`, `src/core/mcpOAuth.ts`, `src/core/mcpCatalog.ts`) подтвердил:
- Поддерживаются слои конфигурации `~/.claude.json`, `~/.claude/.mcp.json`, `~/.perplexicode/mcp.json`, `.mcp.json`, `.mcp.local.json`, `settings*.json` и `--mcp-config` (`strict`).
- В `src/core/mcpOAuth.ts` использовался fallback в plaintext-файл `~/.perplexicode/mcp-oauth.json` — при переносе в PerKilo заменён на fail-closed `KeychainSecretStore` без plaintext fallback.
- В `src/core/mcp.ts` `HttpMcpConnection` реализовывал только POST, хотя декларировал legacy GET SSE handshake — при переносе реализованы оба режима (`http` Streamable HTTP и `sse` GET handshake + POST).

## 3. Выполненные действия: перенос, адаптация, замена, новые компоненты
- **Конфигурация и безопасные DTO (`app/packages/mcp/src/config.mjs`):**
  - Загрузка всех 5 слоёв конфигурации, версионирование (`MCP_CONFIG_VERSION = 1`), атомарная запись (`atomicWriteFileSync`), `toSafeServerConfigDto` без раскрытия `env`/`headers`/секретов.
- **Секреты и OAuth (`credentials.mjs`, `oauth.mjs`):**
  - `McpCredentialStore` и `KeychainMcpOAuthStore` поверх `@perkilo/secrets` (`KeychainSecretStore` / `SessionLease`), привязка к `(file, name, specHash)`, изоляция `logoutMcpOAuth` по `(serverName, serverUrl)`.
  - PKCE (`S256`), RFC 9728 / RFC 8414 discovery, loopback `127.0.0.1` callback с проверкой `state`, `refreshMcpOAuthToken`, `createMcpOAuthRuntimeProvider`.
- **Транспорты и жизненный цикл (`transports.mjs`, `registry.mjs`):**
  - `StdioMcpConnection` (`detached` + `killProcessGroup` из `@perkilo/host-processes`, newline JSON и `Content-Length`), `HttpMcpConnection` (`http` и legacy `sse`), лимиты размера (`4 MiB`), валидация JSON-RPC, `AbortSignal` и таймауты.
  - `McpRegistry`: `WorkspaceTrust` (`untrusted` для `project`/`local` `stdio` при `trustProject: false`), проверка `evaluateBrokerPolicy`, пагинация `nextCursor`, `connect`/`disconnect`/`reconnect` (без replay side effects), `switchProject`, `removeServer`, `closeAll`, `createMcpAdapter()`.
- **Каталог (`catalog.mjs`):**
  - `MCP_CATALOG`, `buildMcpCatalogConfig` (запрет сырых секретов, только `${KEY}`), `installMcpCatalogEntry` без запуска сервера и без выдачи разрешений.

## 4. Изменённые файлы и происхождение кода
- Новый пакет: `app/packages/mcp/` (`package.json`, `src/{index,errors,config,credentials,oauth,transports,catalog,registry}.mjs`).
- Новые тесты: `app/tests/mcp/{config-credentials-catalog,transports-lifecycle,oauth}.test.mjs`.
- Документация и конфиги: `app/docs/adr/mcp-integration.md`, `app/docs/reports/STEP-022.md`, `app/docs/provenance.md`, `app/package.json` (`test:mcp`, `lint`), `app/tsconfig.json`.
- Происхождение и MIT-атрибуция зафиксированы в `app/docs/provenance.md`.

## 5. Команды и результаты проверок (cwd: `app/`)
| Проверка | Команда | Exit code | Результат |
|---|---|---|---|
| Тесты MCP | `npm run test:mcp` | 0 | **10/10 PASS** (0 fail, 0 skip) |
| Линтер | `npm run lint` | 0 | **0 errors** |
| Проверка типов | `npm run typecheck` | 0 | **0 errors** |
| Полный регрессионный набор (все 21 `test:*` скриптов) | `for s in test:protocol ... test:mcp; do npm run "$s"; done` | 0 | **100% PASS** (все 21 наборов зелёные) |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто |

Что не запускалось: live-подключения к внешним SaaS MCP-серверам (`mcp.context7.com`, `api.githubcopilot.com` и т.д.) — в тестах использованы локальные контролируемые `stdio`, `http`, `sse` и OAuth2 PKCE стенды.

## 6. Тестовые fixtures и артефакты
- Локальный mock `stdio` MCP-сервер (newline JSON + `Content-Length`, пагинация, `slow`, `oversize`, `malformed`, `crash`, счётчик side effects) в `app/tests/mcp/transports-lifecycle.test.mjs`.
- Локальный Streamable HTTP и Legacy SSE сервер в `app/tests/mcp/transports-lifecycle.test.mjs`.
- Локальный OAuth2 + PKCE Authorization Server и защищённый MCP HTTP-сервер в `app/tests/mcp/oauth.test.mjs`.

## 7. Критерии приёмки
- Поддерживаемые транспорты (`stdio`, `http`, `sse`): **PASS**
- `connect` / `disconnect` / `reconnect` без скрытого replay side effects: **PASS**
- Отказ `WorkspaceTrust` и `policy` (`evaluateBrokerPolicy`): **PASS**
- Ошибки запуска/сети, `timeout`, `cancel` (`AbortSignal`), `crash`: **PASS**
- OAuth (`success`, `denial`, `invalid callback`, `401 refresh`, изолированный `logout`): **PASS**
- Отсутствие утечки `env`/`headers`/токенов в DTO, логах и ошибках: **PASS**
- `tools`, `resources`, `prompts` (включая пагинацию, некорректные сообщения и чрезмерный ответ): **PASS**
- Смена проекта (`switchProject`), удаление активного сервера (`removeServer`), завершение без сиротских процессов: **PASS**
- UI-панель MCP в `apps/desktop/src/renderer/`: **not checked** (отнесено к `STEP-029` согласно `AGENT-PLAN.md`).

## 8. Остаточные риски, блокеры, решение
- **Риски:** ответы, описания `tools`/`resources`/`prompts` внешних серверов остаются недоверенными (`untrusted: true`); `stdio`-процесс не является OS-песочницей; совместимость с конкретными внешними SaaS-серверами не проверялась в live-сети.
- **Блокеры:** отсутствуют.
- **Решение:** **continue** (передача в `STEP-029` для UI-интеграции и `STEP-010 Проход B` для финального аудита).

## 9. Передача следующему агенту (`STEP-029`, `@perkilo/agent`)
- **`@perkilo/mcp`**: `McpRegistry` (`connectAll`, `connectServer`, `disconnectServer`, `reconnectServer`, `switchProject`, `removeServer`, `getSafeStates`, `createMcpAdapter`), `McpCredentialStore`, `KeychainMcpOAuthStore`, `performMcpOAuthLogin`, `logoutMcpOAuth`, `installMcpCatalogEntry`, `MCP_CATALOG`.
- **Ограничения для UI:** использовать только `getSafeStates()` / `toSafeServerConfigDto()` (без передачи секретных `env`/`headers`/токенов в renderer); для `stdio`-серверов в недоверенном workspace требовать явное подтверждение `WorkspaceTrust`.
