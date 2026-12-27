# STEP-004 — Каркас самостоятельного приложения

- **Дата:** 2026-12-24
- **Статус:** PASS
- **Платформа и runtime:** macOS, Node.js `v24.19.0`, npm `12.2.0`, Electron `v34.5.8`

## 1. Выполненные артефакты

1. **Корневой workspace и конфигурация (`app/`):**
   - `app/package.json` — корневой workspace (`packages/*`, `apps/*`), скрипты `lint`, `typecheck`, `test:protocol`, `test:desktop`, `dev:desktop`.
   - `app/package-lock.json` — зафиксированный локальный lockfile (`electron@34.5.8`, `eslint@^9.17.0`, `typescript@^5.7.2`, `@types/node@^22.10.2`).
   - `app/tsconfig.json`, `app/eslint.config.mjs`.
   - `app/apps/desktop/package.json` (`@perkilo/desktop`).
2. **Electron desktop-каркас (`app/apps/desktop/src/`):**
   - `main/constants.mjs` — константы таймаутов из ADR-0001 (`HANDSHAKE_TIMEOUT_MS = 5000`, `CANCEL_TIMEOUT_MS = 5000`, `SHUTDOWN_GRACE_MS = 3000`, `FORCE_KILL_GRACE_MS = 2000`), имена IPC-каналов и `STRICT_CSP`.
   - `main/window-policy.mjs` — `BrowserWindow` с `nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`, `webSecurity: true`, строгим `Content-Security-Policy` через `onHeadersReceived`, запретом `will-navigate` (кроме локального `renderer/index.html`) и `setWindowOpenHandler` (`action: 'deny'`).
   - `main/worker-manager.mjs` — управление `utilityProcess.fork`, валидация всех сообщений через `@perkilo/protocol` (`validateEnvelope`, `ProtocolSessionTracker`), handshake с таймаутом `5000 мс`, идемпотентный `cancelRun`, штатное и принудительное завершение (`SHUTDOWN_GRACE_MS` -> `SIGTERM` -> `FORCE_KILL_GRACE_MS` -> `SIGKILL`), фиксация аварийного завершения (`ERR_WORKER_CRASHED`) без автоматического replay.
   - `main/ipc-bridge.mjs` — только именованные IPC-обработчики (`perkilo:get-state`, `perkilo:run-start`, `perkilo:run-cancel`, `perkilo:restart-worker`, `perkilo:open-external`) с проверкой аргументов.
   - `main/index.mjs` — точка входа Electron `main`, обработка `before-quit` и `window-all-closed`, поддержка `--smoke-test`.
   - `preload/preload.cjs` — `contextBridge.exposeInMainWorld('perkilo', ...)` с именованными методами, без передачи сырого `ipcRenderer`.
   - `renderer/index.html`, `renderer/styles.css`, `renderer/renderer.js` — минимальный UI со строгим CSP, отображением статуса/PID worker, кнопками запуска/отмены и баннером сбоя при `crash` с явным перезапуском (без автоматического replay).
   - `worker/worker.mjs` — bootstrap для Electron `utilityProcess` (`process.parentPort`) с поддержкой `@perkilo/protocol` и опциональным режимом `PERKILO_WORKER_USE_CORE=1`.
3. **Документация и тесты:**
   - `app/docs/development.md` — описание среды, установки зависимостей, команд разработки и структуры `apps/desktop/`.
   - `app/tests/desktop/desktop-security-and-lifecycle.test.mjs` — 7 unit/integration тестов (константы таймаутов, политики `BrowserWindow`/CSP/навигации, ограничения `preload`/`renderer`, handshake/run/shutdown, идемпотентный `cancel` и crash без replay, эскалация до `SIGKILL`, timeout handshake).
   - `app/tests/desktop/electron-smoke.test.mjs` — реальный запуск Electron `BrowserWindow` + `utilityProcess.fork` handshake и проверка отсутствия оставшегося процесса worker после выхода.

## 2. Фактические результаты проверок

| Проверка | Команда (cwd: `app/`) | Exit code | Результат |
|---|---|---|---|
| Линтер | `npm run lint` | 0 | 0 errors, 0 warnings |
| Проверка типов | `npm run typecheck` | 0 | pass (`tsc -p tsconfig.json --noEmit` + `@perkilo/protocol`) |
| Тесты протокола | `npm run test:protocol` | 0 | 8/8 pass, 0 fail |
| Тесты desktop | `npm run test:desktop` | 0 | 8/8 pass, 0 fail (включая Electron smoke) |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто (не изменялся) |

## 3. Передача на STEP-005

- **Lifecycle hooks & boundary:** `WorkerManager` (`app/apps/desktop/src/main/worker-manager.mjs`), `registerIpcBridge` (`app/apps/desktop/src/main/ipc-bridge.mjs`), `worker.mjs` (`app/apps/desktop/src/worker/worker.mjs`).
- **Electron `utilityProcess.fork`:** подтверждён в реальном запуске Electron `v34.5.8` (`electron-smoke.test.mjs`), отдельный ADR о несовместимости не потребовался.
- **Следующий шаг:** STEP-005 — Файловый broker и разрешения (`app/packages/host/files/`, `app/packages/policy/`, `app/tests/security/files/`).
