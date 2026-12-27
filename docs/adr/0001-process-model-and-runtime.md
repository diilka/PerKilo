# ADR-0001: Модель процессов, runtime и жизненный цикл (Process Model & Runtime)

- **Статус:** Принято (STEP-003)
- **Дата:** 2026-12-24
- **Основание:** `research/perkilo-2026-12-22/AGENT-PLAN.md`, отчёт `app/docs/reports/STEP-001.md`, `app/spikes/core-portability/scripts/worker.mjs`

## 1. Контекст

`PerKilo` переносит `CoreSession` и пользовательские сценарии `PerplexiCode-Kilo` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`) в самостоятельное macOS desktop-приложение.
В STEP-001 подтверждено, что `CoreSession` работает вне VS Code extension host в отдельном Node-процессе (`app/spikes/core-portability/dist/core.cjs`), при условии исправления поздних callbacks после отмены (`vendor/src/agent/task.ts`).
В STEP-002 подтверждён живой цикл подписочного провайдера Perplexity (`PerplexityWebClient` + `CoreSession` + macOS Keychain).

Необходимо зафиксировать архитектуру процессов Electron, границы доверия, транспорт между процессами, процедуру handshake и детерминированный жизненный цикл с таймаутами завершения.

## 2. Решение

Принимается **трёхзвенная модель процессов** с центральным брокером политик в `main`:

```text
+-------------------+       contextBridge        +-------------------+       MessagePort / IPC       +--------------------+
|  Renderer (UI)    | <========================> |  Main Process     | <===========================> |  Agent Worker      |
|  sandbox: true    |   named preload API only   |  (Policy Broker,  |   versioned protocol          |  (utilityProcess)  |
|  no Node / no FS  |                            |   Keychain, UI)   |   validated envelope          |  CoreSession       |
+-------------------+                            +-------------------+                               +--------------------+
                                                          |
                                                          v
                                                 macOS Keychain / FS / Child Processes
```

### 2.1. Renderer process (`BrowserWindow`)
- Работает в максимально ограниченной среде:
  - `nodeIntegration: false`
  - `contextIsolation: true`
  - `sandbox: true`
  - `webSecurity: true`
- Строгий `Content-Security-Policy` (запрет `unsafe-eval`, inline-скриптов, произвольных удалённых скриптов и `object-src 'none'`).
- Навигация и открытие окон: перехват `will-navigate` и `setWindowOpenHandler` с запретом произвольной навигации; внешние ссылки открываются только через `main` после проверки схемы (`https:` / `http:`).
- Недоверенный контент (Markdown/код от модели, ответы MCP) рендерится как безопасный DOM без исполнения HTML/JS.
- **Запреты:** нет доступа к Node.js, файловой системе, секретам/токенам, shell и произвольному `ipcRenderer`.

### 2.2. Preload script
- Единственный мост между `renderer` и `main`.
- Использует `contextBridge.exposeInMainWorld('perkilo', ...)` и экспортирует **только именованные операции** (никогда не пробрасывает сырой `ipcRenderer`, `send`, `invoke` с произвольным каналом).
- Проводит базовую проверку формы входящих аргументов и отсекает прототипные/некорректные объекты до передачи в `main`.

### 2.3. Main process (Policy & Capability Broker)
- Единственный владелец:
  - окон приложения и выбора канонического корня проекта (плюс явно разрешённых дополнительных каталогов);
  - политики разрешений (оценка правил, проверка канонических путей, подтверждение ручных approvals);
  - секретов (macOS Keychain, браузерный логин Perplexity, одноразовые `SessionLease` на время запроса);
  - хранилища настроек, истории и журналов (`~/Library/Application Support/PerKilo/`);
  - жизненного цикла `agent worker` и отслеживания групп дочерних процессов shell-команд;
  - обновлений приложения (только подписанный канал / DMG).
- Секреты никогда не передаются в `renderer`, журналы событий и crash-отчёты.

### 2.4. Agent Worker process (`utilityProcess`)
- **Основной выбор:** встроенный в Electron **`utilityProcess.fork`**. Это позволяет запускать `CoreSession` в отдельном процессе на поставляемом runtime Electron без необходимости отдельного бинарника `node` в пакете приложения.
- **Запасной вариант:** если на этапах интеграции (STEP-004/008) выявится несовместимость конкретного нативного модуля с `utilityProcess`, допустим переход на `child_process.fork` с отдельным зафиксированным ADR. Разбор текстового вывода CLI вместо структурированного IPC запрещён.
- **Важная оговорка безопасности:** отдельный процесс `worker` обеспечивает **изоляцию сбоев (fault isolation)** и неблокирующий UI, но **не является OS sandbox**. Worker работает с правами пользователя macOS и не имеет права обходить policy broker (все side-effects проходят через broker / `CoreGate`).

## 3. Протокол обмена, Handshake и Lifecycle

Все сообщения между `main`, `preload`/`renderer` и `worker` типизированы, версионированы и проходят runtime-валидацию на границах процессов (см. `app/packages/protocol/`).

### 3.1. Handshake
1. `main` создаёт `worker` и отправляет `handshake.init` с `protocolVersion`, `sessionId`, каноническим `projectRoot` и лимитами протокола.
2. `main` запускает таймер ожидания handshake: **`HANDSHAKE_TIMEOUT_MS = 5000`**.
3. `worker` валидирует версию протокола и отвечает `handshake.ack` (`protocolVersion`, `workerPid`, `capabilities`).
4. Если `handshake.ack` не получен за `5000 мс`, версия несовместима или `worker` упал до `ack`, `main` принудительно завершает процесс и возвращает ошибку `ERR_WORKER_HANDSHAKE_FAILED` (без автоматического повтора пользовательских команд).

### 3.2. Активная работа и отмена (`cancel`)
- События потока (`stream.delta`, `stream.ui`, `stream.core_event`) имеют строго монотонный `seq` (`1, 2, 3, ...`) в рамках `requestId`.
- Каждая задача (`run`) завершается **ровно одним terminal outcome**: `completed`, `cancelled` или `failed`.
- Команда `session.cancel` **идемпотентна**: повторный `cancel` для уже отменяемой или завершённой задачи безопасен и не порождает второй terminal outcome.
- Таймаут ожидания штатной отмены задачи после `session.cancel`: **`CANCEL_TIMEOUT_MS = 5000`** (согласовано с порогом STEP-001). Если worker не присылает terminal outcome `cancelled` за `5000 мс`, `main` переходит к принудительному завершению worker и групп дочерних процессов.

### 3.3. Штатное и аварийное завершение
- **Штатное закрытие (закрытие окна, выход из приложения, смена проекта):**
  1. `main` отправляет `session.cancel` для активной задачи (если есть) и `worker.shutdown`.
  2. `main` ждёт завершения `worker` в течение **`SHUTDOWN_GRACE_MS = 3000`**.
  3. Если `worker` не вышел, `main` отправляет `SIGTERM` (или `worker.kill()`), ждёт **`FORCE_KILL_GRACE_MS = 2000`**.
  4. При истечении `FORCE_KILL_GRACE_MS` `main` отправляет `SIGKILL` процессу `worker` и всем зарегистрированным группам дочерних процессов (`kill(-pgid, 'SIGKILL')`).
- **Авария worker (`exit` с ошибкой или сигналом):**
  1. `main` немедленно очищает отслеживаемые группы дочерних процессов команд, чтобы не оставлять сиротских процессов.
  2. Для активной задачи `main` формирует единственный terminal outcome `failed` с кодом `ERR_WORKER_CRASHED`.
  3. Незавершённые операции записи/команды помечаются как `outcome not confirmed`; **автоматический replay запрещён**.

## 4. Последствия и проверяемость

- Все константы таймаутов (`HANDSHAKE_TIMEOUT_MS`, `CANCEL_TIMEOUT_MS`, `SHUTDOWN_GRACE_MS`, `FORCE_KILL_GRACE_MS`) фиксируются в `@perkilo/protocol` и проверяются тестами lifecycle в STEP-004 и STEP-007.
- Смена проекта в `main` немедленно инвалидирует текущие `requestId` и ожидающие `approval` в протоколе.
