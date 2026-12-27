# Матрица полномочий и модель разрешений (Permission Matrix)

- **Статус:** Зафиксировано (STEP-003)
- **Дата:** 2026-12-24
- **Источники в исходном репозитории:** `repos/PerplexiCode-Kilo/src/core/permissions.ts:15-35, 635-763`, `src/core/gate.ts:78-125`, `src/agent/task.ts:205-206, 486-525`

## 1. Раздельные состояния политик (не сводить к одному флагу)

В протоколе (`run.start`) и в `main` (Policy Broker) строго разделяются четыре независимых измерения:

1. **Режим агента (`mode`):** `code` | `architect` | `ask` | `debug` | `orchestrator` | `review`.
   - Определяет ролевой промпт и набор инструментов агента. Не выдаёт файловых или shell-привилегий сам по себе.
2. **Режим разрешений (`permissionMode`):** `default` | `acceptEdits` | `plan` | `bypassPermissions`.
   - `plan` запрещает `edit`, `bash` и неразрешённые `use_mcp_tool`.
   - `acceptEdits` автоматически разрешает `edit` только внутри `canonicalProjectRoot` (но **не** `protected-config:` и **не** `secrets:`).
   - `bypassPermissions` разрешает операции после прохождения `deny`, `secrets`, `protected-config:` и `shell.unparseable`.
3. **Legacy `autoApprove` (`AutoApproveSettings`):** `{ enabled, read, readOutsideWorkspace, write, execute, modeSwitch, subtasks, todo, retry, mcp, web }`.
   - Срабатывает **только** когда `evaluatePermission` вернул `no opinion` (`decision === undefined`). Не может обойти `deny`, `plan`, `ask`, `secrets` или `protected-config:`.
4. **`Full Auto` (`fullAuto: boolean`):**
   - Означает «задача никогда не ждёт подтверждения человека».
   - **Не эквивалентен `bypassPermissions`:** если решение политики имеет источник `protected-config:`, `permissions.ask:`, `secrets:` или `hook:` (а также `shell.unparseable` с `humanRule`), `Full Auto` **отказывает** (`fullAutoRefuses`), а не выполняет действие и не ждёт человека.
   - Инструкции внутри workspace не могут включать `fullAuto`.

## 2. Порядок оценки разрешений (Parity с `evaluatePermission` + `CoreGate`)

1. `worktreeIsolation` (если активен изоляционный worktree — отказ при выходе за границы).
2. `toolAllowList` (ограничение инструментов подзадачи/режима).
3. `permissions.deny` (включая рекурсивный разбор сегментов shell-команд; побеждает любые другие правила, выполняется до `PreToolUse` hook).
4. `protectSecrets` (`.env`, `*.pem`, `*.key`, `.ssh/**`, `.aws/credentials` и др., кроме шаблонов `.env.example`/`.sample`/`.template`/`.dist` и явного `allow` с конкретным путём).
5. `permissionMode === 'plan'` (запрет `edit`, `bash`, неразрешённых MCP tools).
6. `protected-config:` (редактирование или shell-доступ к конфигам агента/MCP/hooks -> **обязательный `ask`**, в `Full Auto` -> **отказ**).
7. `shell.unparseable` (нераспознанный/динамический синтаксис shell -> **обязательный `ask`**, в `Full Auto` при наличии `humanRule` -> **отказ**).
8. `permissions.ask` и `secrets: command` -> **`ask`** (в `Full Auto` -> **отказ**).
9. `permissions.allow` (для `bash` — каждый сегмент должен быть разрешён, перенаправление вывода `> file` требует wildcard `Bash` или `bypassPermissions`).
10. `permissionMode` (`bypassPermissions` / `acceptEdits` внутри workspace).
11. Выход за пределы `canonicalProjectRoot` (и `additionalDirectories`, включая symlink escape через `realpath`) -> **`ask`**.
12. `no opinion` -> решение по `legacy autoApprove` (или `ask`, если не включено).
13. `PreToolUse` hook (`CoreGate`) — может перевести решение в `deny`/`ask`/`allow`, но **не может** превратить обязательный `ask` (`protected-config:` или `shell.unparseable`) в `allow`.

## 3. Матрица полномочий по компонентам

| Возможность / Ресурс | Renderer | Preload | Main (Broker) | Agent Worker (`CoreSession`) | OS Shell (дочерний процесс) |
|---|---|---|---|---|---|
| DOM / UI / отображение Markdown (без `<script>`) | Да | Нет | Нет | Нет | Нет |
| Прямой доступ к Node.js / `fs` / `child_process` | **Запрещено** | **Запрещено** | Да | Ограничено `AgentHost` + Broker | Пользовательские права macOS |
| Произвольный IPC (`ipcRenderer.send/invoke`) | **Запрещено** | **Запрещено** | Да (маршрутизация) | Нет (только валидируемый протокол) | Нет |
| macOS Keychain (чтение/запись секретов) | **Запрещено** | **Запрещено** | **Да (`KeychainSecretStore`)** | Нет (только `SessionLease` на запрос) | **Запрещено** |
| Выбор канонического корня проекта и `additionalDirectories` | Только запрос через UI | Именованный вызов | **Да (владелец)** | Только чтение из `handshake.init` | Нет |
| Хранилище сессий / настроек (`Application Support/PerKilo/`) | Только запрос на чтение/список | Именованный вызов | **Да** | Журнал без секретов (через адаптер) | Нет |
| Оценка политик и утверждение `approval` | Отображение запроса / отправка ответа | Именованный вызов | **Да (проверка `argsHash` и одноразовости)** | Запрос `onAsk` -> ждёт вердикта | Нет |
| Выполнение shell-команд (`execute_command`) | **Запрещено** | **Запрещено** | Контроль политики и очистка `pgid` | Вызов через проверенный `AgentHost` | **Да (без OS sandbox, не ограничен `cwd`)** |
| Внешняя сеть (Perplexity / MCP / `web_fetch`) | Только `https:` ссылки через `main` | Запрещено | Управление провайдером и доверием MCP | Провайдер и `web_fetch` с SSRF-проверкой | Зависит от команды пользователя |
