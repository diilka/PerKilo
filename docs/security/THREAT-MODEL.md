# Модель угроз PerKilo (Threat Model)

- **Статус:** Зафиксировано (STEP-003)
- **Дата:** 2026-12-24
- **Связанные документы:** [ADR-0001](../adr/0001-process-model-and-runtime.md), [ADR-0002](../adr/0002-secrets-and-keychain.md), [Матрица полномочий](PERMISSION-MATRIX.md)

## 1. Границы доверия (Trust Boundaries)

| ID | Граница | Недоверенная / ограниченная сторона | Доверенная сторона | Механизм контроля |
|---|---|---|---|---|
| **TB-1** | `Renderer` ↔ `Main` | `Renderer` (отображает текст/Markdown модели, ответы MCP и данные workspace) | `Main` (Policy Broker) | `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, строгий CSP, именованный `preload` API, запрет `will-navigate` и `setWindowOpenHandler`. |
| **TB-2** | `Main` ↔ `Agent Worker` | `Worker` (`CoreSession` + адаптер провайдера + парсер инструментов) | `Main` (Policy Broker) | Версионированный протокол `@perkilo/protocol`, runtime-валидация envelope и лимитов, единая точка утверждения side-effects в broker. |
| **TB-3** | `Main` ↔ `macOS Keychain` / Диск | Локальная ФС (`Application Support/PerKilo/`), логи, crash-репорты | `KeychainSecretStore` | Секреты только в macOS Keychain (без plaintext fallback), `SessionLease` с обнулением памяти, `redactSecrets` на всех ошибках и логах. |
| **TB-4** | `Worker / Host` ↔ `Workspace & OS Shell` | Инструкции репозитория, имена/содержимое файлов, shell-команды | Пользователь macOS + Broker | Каноническая проверка путей (`realpath`), одноразовый `approval` с `argsHash`, явное предупреждение об отсутствии OS sandbox для shell. |
| **TB-5** | `Main / Worker` ↔ `Внешние источники` | Perplexity Web API, MCP-серверы, репозиторные `.kilocode`/`.claude` | `Main` + явный выбор пользователя | Автоматическая загрузка endpoint из репозитория запрещена; repo-инструкции не включают `Full Auto` и не выдают полномочий. |

## 2. Явная модель для shell-команд (без ложных обещаний OS sandbox)

1. **Отдельный процесс worker не является OS sandbox.** Выполнение команд через `execute_command` запускает процессы с правами текущего пользователя macOS и **не ограничено корнем `cwd` на уровне ОС**.
2. При решении `ask` UI обязан отображать **точную команду** и **точный `cwd`** до подтверждения пользователем.
3. Автоматический запуск команды допускается **только** по действующей пользовательской политике (`permissions.allow`, `bypassPermissions`, или `autoApprove.execute` + `allowedCommands` при отсутствии `deny`/`ask`/`protected-config`/`shell.unparseable`).
4. `shell.unparseable` (динамический/нераспознанный синтаксис) и `protected-config:` (обращение к защищённым конфигам агента/MCP/hooks) **всегда** требуют ручного `ask` в интерактивном режиме и **отклоняются** в `Full Auto` (см. [PERMISSION-MATRIX.md](PERMISSION-MATRIX.md)).
5. Дерево дочерних процессов отслеживается по группам процессов (`pgid`), чтобы при отмене, закрытии окна или аварии worker завершать потомков через `SIGKILL` (урок STEP-001).
6. Если в будущем потребуется гарантированная OS-изоляция shell (например, Seatbelt/sandbox-exec или VM), это требует отдельного архитектурного решения и остановки выпуска до его реализации.

## 3. Ключевые угрозы и меры смягчения

| Угроза | Вектор | Последствие | Мера защиты в PerKilo |
|---|---|---|---|
| **T-01: XSS / RCE через ответ модели** | Модель или MCP возвращает `<script>`, `javascript:` URI или обработчики событий в Markdown | Выполнение JS в UI, попытка вызова IPC | `sandbox: true`, `contextIsolation: true`, CSP без `unsafe-inline`/`unsafe-eval`, санитизация Markdown без исполнения HTML/JS, белый список схем ссылок (`https:`, `http:`). |
| **T-02: Произвольный IPC из Renderer** | Скомпрометированный renderer пытается вызвать `fs`, `child_process` или прочитать Keychain | Полный доступ к ОС и секретам | `preload` экспортирует только именованные операции; `main` валидирует каждый входящий payload по схемам `@perkilo/protocol` (fail-closed). |
| **T-03: Подмена аргументов после Preview (TOCTOU)** | Между `approval.request` и `approval.response` меняются путь, команда, `cwd`, проект или содержимое файла | Запись в неразрешённый файл или запуск не той команды | `approval` одноразовый, привязан к `approvalId`, `sessionId`, `canonicalProjectRoot`, `operation` и SHA-256 `argsHash`; смена проекта аннулирует pending approvals; перед записью в STEP-005 повторно проверяется `realpath` и версия документа. |
| **T-04: Обход политики через `Full Auto` или `hooks`** | Репозиторные настройки или `PreToolUse` hook пытаются разрешить доступ к `.env`, `~/.ssh` или защищённым конфигам | Кража секретов или модификация правил безопасности | `evaluatePermission` проверяет `deny` и `secrets` первыми; `CoreGate` не позволяет hook превратить обязательный `ask` (`protected-config:`, `shell.unparseable`) в `allow`; `Full Auto` отказывает при `fullAutoRefuses(...)`. |
| **T-05: Утечка секретов Perplexity / OAuth** | Токены попадают в `error.message`, JSONL-журнал, `renderer`, `ps` или plaintext-файл при сбое Keychain | Компрометация аккаунта пользователя | Секреты только в macOS Keychain (без plaintext fallback); `SessionLease` обнуляет поля после использования; `/usr/bin/security` не получает секрет в `argv`; `redactSecrets` чистит ошибки и логи. |
| **T-06: Повторный side-effect после сбоя worker** | После `SIGKILL` или crash `main` автоматически перезапускает задачу и повторяет запись/команду | Повреждение данных или повторное выполнение опасной команды | Авария worker даёт ровно один terminal outcome `failed` (`ERR_WORKER_CRASHED`); незавершённые команды помечаются `outcome not confirmed`; автоматический replay запрещён. |
| **T-07: DoS / переполнение памяти по IPC** | Повреждённый или огромный payload, бесконечный stream, переупорядоченные/дублированные пакеты | Падение `main`/`renderer` или нарушение состояния UI | Жёсткие лимиты размера (`MAX_ENVELOPE_BYTES = 1 MiB`), монотонный `seq` для `stream.event`, проверка дубликатов `requestId` и идемпотентный `run.cancel`. |
