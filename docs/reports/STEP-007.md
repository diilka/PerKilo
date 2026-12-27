# STEP-007 — Команды, потоковый вывод и отмена

- **Дата:** 2026-12-24
- **Статус:** PASS
- **Платформа и runtime:** macOS (`darwin`), Node.js `v24.19.0`, npm `12.2.0`

## 1. Сверка исходной реализации и решение по PTY

Проведена сверка с исходным репозиторием `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`):
- `spawnShellCommand` (`src/agent/tools.ts:1120–1255`), `NodeAgentHost.runCommand` (`src/core/nodeHost.ts:52–54`), `runCommandTool` (`src/agent/task.ts:2332–2440`), `killProcessTree` (`src/agent/winShell.ts:392–420`), `analyzeShellCommand` (`src/agent/shellParser.ts`) и `test/release-4.5-shell.test.ts`.
- **Вывод по PTY:** в исходной реализации `execute_command` / `spawnShellCommand` на macOS использует `child_process.spawn($SHELL || '/bin/zsh', ['-c', command], { detached: true })` с потоковыми pipe `stdout`/`stderr` и **не использует PTY** или интерактивный `stdin` в процессе выполнения команды. Обязательный PTY-сценарий для `runCommandTool` не обнаружен; отдельное задание на PTY не требуется.
- **Граница безопасности:** shell-команды запускаются с правами текущего пользователя macOS, не имеют OS sandbox и не ограничиваются `cwd` на уровне ОС. Вывод процесса не трактуется как IPC.

## 2. Выполненные артефакты

1. **Расширение `@perkilo/policy` (`app/packages/policy/src/`):**
   - `shell-parser.mjs` — перенесены и адаптированы под macOS/POSIX `analyzeShellCommand`, `inspectHeredocs`, `splitTopLevelShellChain`, `commandTouchesProtectedConfig`, `hasFileOutputRedirection`, `commandTouchesSecret`, `stripLeadingCommandWrappers`, `commandMatches`, `matchesCommandPrefix`, `isCommandAutoApproved`, `shellCommandPositions`, `fullAutoCommandBlock` (с исправлением разбора одинарных кавычек внутри двойных кавычек в `scanSubstitutions`).
   - `evaluator.mjs` — `evaluatePermission` и `evaluateBrokerPolicy` дополнены полноценной поддержкой `target.category === 'bash'` (`permissions.deny`, `mode: plan`, `protected-config:`, `shell.unparseable`, `permissions.ask`, `secrets: command`, `permissions.allow`, wildcard `Bash` для перенаправления `> file`, legacy `autoApprove.execute` + `allowedCommands`/`deniedCommands` и `Full Auto` с отказом для защищённых правил).

2. **Адаптер процессов (`app/packages/host/processes/`, `@perkilo/host-processes`):**
   - `src/constants.mjs` — лимиты (`DEFAULT_COMMAND_TIMEOUT_MS = 120_000`, `DEFAULT_CANCEL_GRACE_MS = 1_500`, `DEFAULT_MAX_OUTPUT_BYTES = 2 MiB`, `DEFAULT_RETAINED_TAIL_BYTES = 1 MiB`, `DEFAULT_STREAM_CHUNK_BYTES = 64 KiB`) и коды ошибок `PROCESS_ERROR_CODES`.
   - `src/errors.mjs` — `ProcessBrokerError` с автоматическим `redactSecrets` и совместимостью с `createSafeErrorPayload`.
   - `src/shell-runner.mjs` — `spawnShellProcess`, `killProcessGroup`, `isProcessGroupAlive`, `activeMacShell`, `stripAnsi`:
     - Изоляция каждого запуска в собственной группе процессов (`detached: true`, `pgid === pid`) с закрытым `stdin` (`stdio: ['ignore', 'pipe', 'pipe']`).
     - Ограниченный кольцевой буфер `BoundedOutputBuffer` (жёсткий предел памяти `maxOutputBytes` с сохранением хвоста `retainedTailBytes`, флагом `truncated` и счётчиком `droppedBytes`).
     - Потоковая доставка `stdout`/`stderr` с backpressure (`pause()`/`resume()` при возврате Promise из `onOutput`) и нарезкой чанков по `maxStreamChunkBytes`.
     - Гарантия ровно одного `terminalOutcome` (`'completed' | 'cancelled' | 'failed'`) и идемпотентный `cancel()`.
   - `src/process-broker.mjs` — `ProcessBroker`:
     - Проверка `evaluateBrokerPolicy` для точных `command`, `cwd` и контекста сессии: `deny` и отказ в `Full Auto` не создают процесс вообще; `ask` регистрирует одноразовый запрос в `ApprovalRegistry` (`operation: 'execute_command'`, `argsHash`) и не создаёт процесс до подтверждения; `allow` запускает сразу.
     - Интеграция с `SessionJournal` (`@perkilo/storage`): запись `command_start` и `command_end`, а при потере worker / закрытии окна (`handleInterruption` / `dispose`) — принудительная очистка всех `pgid` и фиксация незавершённых команд как `command_unconfirmed` (`status: 'outcome not confirmed'`) без автоматического replay.
     - Инвалидация pending approvals и отмена активных команд при `switchProject`.

3. **Конфигурация и тесты (`app/tests/processes/`, `app/package.json`, `app/tsconfig.json`):**
   - Подключён скрипт `test:processes` в `app/package.json`, расширены `lint` и `tsconfig.json`.
   - `app/tests/processes/process-broker.test.mjs` — 5 комплексных сценариев (flood output + backpressure, child/grandchild `pgid` cleanup без сиротских процессов, таймаут с эскалацией `SIGTERM` -> `SIGKILL`, потеря worker / закрытие окна с `SessionJournal` `outcome not confirmed`, и матрица политик `manual ask/allow/deny`, `argsHash` tamper, `autoApprove`, `Full Auto`, `protected-config:`, `shell.unparseable`).

## 3. Матрица отмены и завершения процессов

| Сценарий | Триггер | Действие с `pgid` | Запись в `SessionJournal` | `terminalOutcome` | Повторный `cancel` / Replay |
|---|---|---|---|---|---|
| Штатное завершение | `close` с `code === 0` | Группа завершена естественно | `command_start` -> `command_end` | `completed` (ровно 1) | `cancel()` возвращает готовый результат |
| Ошибка команды | `close` с `code !== 0` или `error` | Группа завершена | `command_start` -> `command_end` | `failed` (ровно 1) | `cancel()` возвращает готовый результат |
| Таймаут команды | `timeoutMs` истёк | `SIGTERM` на `-pgid` -> через `cancelGraceMs` эскалация `SIGKILL` | `command_start` -> `command_end` (`timedOut: true`) | `failed` (ровно 1) | `cancel()` идемпотентен |
| Отмена пользователем / `AbortSignal` | `cancelRun` / `abort` | `SIGTERM` на `-pgid` -> через `cancelGraceMs` эскалация `SIGKILL` | `command_start` -> `command_end` (`aborted: true`) | `cancelled` (ровно 1) | Повторный `cancel()` возвращает тот же Promise |
| Потеря worker / закрытие окна | `handleInterruption` / `dispose` | Немедленный `SIGTERM` -> `SIGKILL` для всех активных `pgid`, инвалидация approvals | `command_unconfirmed` (`status: 'outcome not confirmed'`) | `cancelled` (ровно 1) | Автоматический replay запрещён (`autoReplayed: false`) |
| Отказ политики / `Full Auto` refusal / `ask` отклонён | `deny` / `no` / `argsHash` mismatch | Процесс **не создаётся** (`spawn` не вызывается) | Не пишется `command_start` | Ошибка `ProcessBrokerError` | Нет side effects |

## 4. Фактические результаты проверок

| Проверка | Команда (cwd: `app/`) | Exit code | Результат |
|---|---|---|---|
| Тесты процессов | `npm run test:processes` | 0 | 5/5 pass, 0 fail |
| Линтер | `npm run lint` | 0 | 0 errors, 0 warnings |
| Проверка типов | `npm run typecheck` | 0 | pass (`tsc -p tsconfig.json --noEmit` + `@perkilo/protocol`) |
| Тесты протокола | `npm run test:protocol` | 0 | 8/8 pass, 0 fail |
| Тесты desktop | `npm run test:desktop` | 0 | 8/8 pass, 0 fail |
| Тесты файлового брокера | `npm run test:files` | 0 | 8/8 pass, 0 fail |
| Тесты storage и secrets | `npm run test:storage` | 0 | 12/12 pass, 0 fail |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто (не изменялся) |

## 5. Передача на STEP-008

- **API процессов:** `ProcessBroker`, `ProcessBrokerError`, `PROCESS_ERROR_CODES`, `spawnShellProcess`, `killProcessGroup`, `isProcessGroupAlive`, `activeMacShell` (`@perkilo/host-processes`).
- **API shell-политики:** `analyzeShellCommand`, `commandTouchesProtectedConfig`, `commandTouchesSecret`, `hasFileOutputRedirection`, `isCommandAutoApproved`, `fullAutoCommandBlock` (`@perkilo/policy`).
- **Ограничения и дефолты:** `maxOutputBytes = 2 MiB` (хвост `1 MiB`), `maxStreamChunkBytes = 64 KiB`, `defaultTimeoutMs = 120 000 ms`, `cancelGraceMs = 1 500 ms`. Shell выполняется с правами пользователя macOS без OS sandbox.
