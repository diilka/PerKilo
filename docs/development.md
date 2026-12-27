# Разработка PerKilo Desktop (`app/`)

## 1. Требования к среде

- **ОС:** macOS (Apple Silicon / Intel)
- **Node.js:** v24+ (проверено на `v24.19.0`)
- **npm:** v12+ (workspaces)
- **Electron:** `34.5.8` (устанавливается локально в `app/node_modules/electron`)

## 2. Первичная установка зависимостей

Все команды выполняются из каталога `app/` с локальным кэшем `.npm-cache`:

```bash
cd app
npm install --cache ./.npm-cache --no-audit --no-fund
```

Если политика `allowScripts` / `ignore-scripts` заблокировала postinstall-скрипт `electron`, докачайте бинарник `Electron.app` явно:

```bash
node node_modules/electron/install.js
```

Проверка установленного бинарника:

```bash
./node_modules/.bin/electron --version
```

## 3. Команды разработки и проверки

| Команда | Назначение |
|---|---|
| `npm run dev:desktop` | Запуск Electron-приложения `PerKilo` (`apps/desktop/src/main/index.mjs`) |
| `npm run lint` | Проверка ESLint для `apps/desktop/src`, `packages/protocol/src`, `tests/desktop` |
| `npm run typecheck` | Проверка типов (`tsc --noEmit` + JSDoc `checkJs`) и `@perkilo/protocol` |
| `npm run test:desktop` | Тесты desktop-каркаса, политик безопасности окна, preload, lifecycle и Electron smoke |
| `npm run test:protocol` | Тесты пакета `@perkilo/protocol` (`1.0`) |

Для smoke-теста запуска окна и `utilityProcess` без показа окна на экране:

```bash
./node_modules/.bin/electron apps/desktop/src/main/index.mjs --smoke-test
```

## 4. Структура `apps/desktop/`

- `src/main/index.mjs` — точка входа Electron `main`: создание защищённого `BrowserWindow`, регистрация IPC и корректное завершение при `window-all-closed` / `before-quit`.
- `src/main/window-policy.mjs` — настройки `BrowserWindow` (`nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`), строгий `Content-Security-Policy`, запрет `will-navigate` и `setWindowOpenHandler`.
- `src/main/worker-manager.mjs` — управление `utilityProcess.fork`, `ProtocolSessionTracker` (`@perkilo/protocol`), таймауты из ADR-0001 (`HANDSHAKE_TIMEOUT_MS = 5000`, `CANCEL_TIMEOUT_MS = 5000`, `SHUTDOWN_GRACE_MS = 3000`, `FORCE_KILL_GRACE_MS = 2000`), штатное и аварийное завершение без автоматического replay.
- `src/main/ipc-bridge.mjs` — только именованные IPC-каналы между `preload` и `main`.
- `src/preload/preload.cjs` — `contextBridge.exposeInMainWorld('perkilo', ...)` без передачи сырого `ipcRenderer`.
- `src/renderer/` — минимальный UI без Node/FS/секретов и без `innerHTML`.
- `src/worker/worker.mjs` — bootstrap worker для `utilityProcess` (`process.parentPort`), поддерживающий `@perkilo/protocol` и запуск `CoreSession` (`PERKILO_WORKER_USE_CORE=1`).
