# STEP-006 — Сессии, настройки и секреты

- **Дата:** 2026-12-24
- **Статус:** PASS
- **Платформа:** macOS (`darwin`)

## 1. Выполненные артефакты

1. **Автономное хранилище сессий и настроек (`app/packages/storage/`, `@perkilo/storage`):**
   - `src/errors.mjs` — `StorageError` и коды ошибок `STORAGE_ERROR_CODES` (`ERR_CORRUPTED_DATA`, `ERR_UNSUPPORTED_SCHEMA_VERSION`, `ERR_MIGRATION_FAILED`, `ERR_CONFIRMATION_REQUIRED`, `ERR_SECRET_FIELD_FORBIDDEN`, `ERR_IO_FAILED`, `ERR_INVALID_ARGUMENT`).
   - `src/atomic-fs.mjs` — `getDefaultBaseDir` (`~/Library/Application Support/PerKilo` на macOS с переопределением `baseDir` для тестов), `ensurePrivateDirSync` (`0o700`), `safeFileId`, `atomicWriteFileSync` (временный файл + `fsyncSync` + `renameSync` + `0o600` + очистка `.tmp` при ошибке), `quarantineFileSync` (перемещение повреждённого файла в `quarantine/` с диагностическим `.diag.json`).
   - `src/migrations.mjs` — `applySchemaMigrations` (пошаговые миграции `N -> N + 1`, явный отказ при неподдерживаемой или будущей версии схемы).
   - `src/redact-utils.mjs` — `hasSecretFieldName`, `scrubDeep`, `redactJournalEvent` на базе `redactSecrets` из `@perkilo/protocol`.
   - `src/settings-store.mjs` — `SettingsStore` (`settings.json`, `SETTINGS_SCHEMA_VERSION = 1`), атомарная запись, миграции, карантин при повреждении JSON/схемы, запрет секретных полей (`ERR_SECRET_FIELD_FORBIDDEN`).
   - `src/account-meta-store.mjs` — `AccountMetaStore` (`accounts.json`, `ACCOUNTS_SCHEMA_VERSION = 1`), хранение только безопасных метаданных аккаунта без секретов.
   - `src/session-journal.mjs` — `SessionJournal`, `detectInterruptedWork`, `resumeNote`, `restoreInterruptedSession`:
     - JSONL-журнал событий + атомарный JSON-снимок сессии.
     - Карантин повреждённых/усечённых строк JSONL (`*.corrupt.jsonl`) без молчаливой потери неповреждённых событий.
     - Восстановление прерванной сессии с пометкой незавершённых команд как `command_unconfirmed` (`status: 'outcome not confirmed'`) без автоматического replay side effects.
     - Явное удаление сессии (`deleteSession`) и очистка всей истории (`clearAllHistory`) только при `confirmed: true` (`ERR_CONFIRMATION_REQUIRED`).
     - Экспорт сессии (`exportSession`) с проверкой `containsSecretLeak`.
   - `src/index.mjs` — точка входа пакета.

2. **Адаптер macOS Keychain (`app/packages/secrets/`, `@perkilo/secrets`):**
   - `src/errors.mjs` — `KeychainError`, `KEYCHAIN_ERROR_CODES` (`ERR_KEYCHAIN_UNAVAILABLE`, `ERR_KEYCHAIN_LOCKED`, `ERR_INVALID_SECRET_INPUT`, `ERR_SESSION_LEASE_CONSUMED`), совместимость с `createSafeErrorPayload`.
   - `src/session-lease.mjs` — `SessionLease` и `zeroOutSecretContainer`: одноразовый доступ через `lease.use(consumer)`, обнуление `Buffer`/`Uint8Array` и строковых полей в `finally` и `dispose()`, маскирование в `toJSON()` и `util.inspect.custom`.
   - `src/keychain-store.mjs` — `KeychainSecretStore`, `MacOsSecurityBackend`, `InMemoryKeychainBackend`:
     - Пространство имён `ai.perkilo.desktop.<namespace>` (по умолчанию `ai.perkilo.desktop.accounts`).
     - `MacOsSecurityBackend`: запись через `/usr/bin/security -i` (`stdin` с `-X <hex>`, **без передачи секрета в `argv`**) и обнуление буферов; явное отображение блокировки (`ERR_KEYCHAIN_LOCKED`, `retriable: true`) и недоступности (`ERR_KEYCHAIN_UNAVAILABLE`, `retriable: false`) **без plaintext fallback**.
     - `InMemoryKeychainBackend`: инжектируемый backend для unit/integration тестов с имитацией состояний `available` / `locked` / `unavailable`.
   - `src/index.mjs` — точка входа пакета.

3. **Тесты и конфигурация:**
   - `app/package.json` — добавлен скрипт `test:storage` (`node --test tests/storage/*.test.mjs`) и расширен `lint`.
   - `app/tsconfig.json` — подключены `packages/storage/src`, `packages/secrets/src`, `tests/storage`.
   - `app/tests/storage/storage.test.mjs` (8 тестов) и `app/tests/storage/secrets.test.mjs` (4 теста).

## 2. Фактические результаты проверок

| Проверка | Команда (cwd: `app/`) | Exit code | Результат |
|---|---|---|---|
| Тесты storage и secrets | `npm run test:storage` | 0 | 12/12 pass, 0 fail |
| Линтер | `npm run lint` | 0 | 0 errors, 0 warnings |
| Проверка типов | `npm run typecheck` | 0 | pass (`tsc -p tsconfig.json --noEmit` + `@perkilo/protocol`) |
| Тесты протокола | `npm run test:protocol` | 0 | 8/8 pass, 0 fail |
| Тесты desktop | `npm run test:desktop` | 0 | 8/8 pass, 0 fail |
| Тесты файлового брокера | `npm run test:files` | 0 | 8/8 pass, 0 fail |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто (не изменялся) |

## 3. Передача на STEP-007

- **API хранения и секретов:** `SettingsStore`, `AccountMetaStore`, `SessionJournal`, `restoreInterruptedSession`, `detectInterruptedWork`, `StorageError`, `STORAGE_ERROR_CODES` (`@perkilo/storage`); `KeychainSecretStore`, `SessionLease`, `InMemoryKeychainBackend`, `MacOsSecurityBackend`, `KeychainError`, `KEYCHAIN_ERROR_CODES` (`@perkilo/secrets`).
- **Политика восстановления:** команды с `command_start` без `command_end` помечаются как `command_unconfirmed` (`outcome not confirmed`) и никогда не перезапускаются автоматически (`autoReplayed: false`).
- **Очистка тестовых данных:** тесты используют изолированные временные директории в `os.tmpdir()` (удаляются в `finally`) и `InMemoryKeychainBackend`, не затрагивая `~/Library/Application Support/PerKilo` и пользовательский macOS Keychain.
