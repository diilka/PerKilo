Выполни **STEP-004 — Каркас самостоятельного приложения** для проекта PerKilo. Общайся и пиши документы на русском.

## Контекст и текущее состояние
- Исходный репозиторий (только для чтения): `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`).
- **STEP-001, STEP-002 и STEP-003 пройдены**:
  - `CoreSession` работает вне VS Code (`app/spikes/core-portability/dist/core.cjs`).
  - Контракты процессов, lifecycle, секретов, модель угроз и матрица полномочий зафиксированы в STEP-003.
  - Пакет протокола `@perkilo/protocol` (`version: "1.0"`) реализован и протестирован в `app/packages/protocol/`.

## Что прочитать перед началом
1. `research/perkilo-2026-12-22/AGENT-PLAN.md` (раздел «STEP-004 — Каркас самостоятельного приложения»).
2. `app/docs/adr/0001-process-model-and-runtime.md` и `app/docs/adr/0002-secrets-and-keychain.md`.
3. `app/docs/security/THREAT-MODEL.md` и `app/docs/security/PERMISSION-MATRIX.md`.
4. `app/packages/protocol/src/index.mjs` и `app/packages/protocol/src/index.d.ts`.
5. `app/docs/reports/STEP-003.md`.

## Что нужно сделать (артефакты STEP-004)
1. **Корневой workspace и desktop-каркас (`app/package.json`, `app/apps/desktop/`)**:
   - Настроить `app/package.json` (workspaces/scripts: `lint`, `typecheck`, `test:desktop`, локальный lockfile).
   - Реализовать Electron `main`, `preload` и минимальный `renderer` в `app/apps/desktop/`:
     - `BrowserWindow` с `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, строгим CSP, запретом произвольной навигации (`will-navigate`) и открытия окон (`setWindowOpenHandler`).
     - `preload` экспортирует только именованные операции через `contextBridge.exposeInMainWorld` (без сырого `ipcRenderer`).
2. **Worker bootstrap, handshake и lifecycle**:
   - Запуск worker через Electron `utilityProcess.fork` (если выявится несовместимость — зафиксировать отдельным ADR, не разбирать текст CLI).
   - Валидация всех сообщений на границах `main ↔ preload/renderer` и `main ↔ worker` через `@perkilo/protocol` (`validateEnvelope`, `ProtocolSessionTracker`).
   - Таймауты из ADR-0001: `HANDSHAKE_TIMEOUT_MS = 5000`, `CANCEL_TIMEOUT_MS = 5000`, `SHUTDOWN_GRACE_MS = 3000`, `FORCE_KILL_GRACE_MS = 2000`.
   - Корректное штатное и аварийное завершение: отображение crash worker в UI, отсутствие автоматического replay и отсутствие оставшихся процессов после закрытия окна/приложения.
3. **Документация и тесты (`app/docs/development.md`, `app/tests/desktop/`)**:
   - Описать команды запуска, сборки и среды в `app/docs/development.md`.
   - Написать и запустить тесты lifecycle/запуска/закрытия/crash worker (`npm run test:desktop`), `npm run lint`, `npm run typecheck`.

## Ограничения
- Не изменяй файлы в `research/perkilo-2026-12-22/repos/`.
- Не ломай и не удаляй существующие spikes в `app/spikes/` и пакет `app/packages/protocol/`.
- Не начинай реализацию файлового broker (STEP-005), Keychain/storage (STEP-006) или переноса полного webview UI (STEP-009).
- Не давай `renderer` доступ к Node, FS, секретам или произвольному IPC.

## Завершение и передача на STEP-005
1. Добейся 100% прохождения `npm run lint`, `npm run typecheck`, `npm run test:desktop` (и `npm run test:protocol`).
2. Запиши отчёт о проделанной работе и фактических проверках в `app/docs/reports/STEP-004.md`.
3. Подготовь исполнительный промпт для **STEP-005 — Файловый broker и разрешения** в `app/docs/handoffs/STEP-005-EXEC-PROMPT.md` и выведи его в финальном ответе.
