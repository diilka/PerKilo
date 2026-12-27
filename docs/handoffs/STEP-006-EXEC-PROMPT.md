Выполни **STEP-006 — Сессии, настройки и секреты** для проекта PerKilo. Общайся и пиши документы на русском.

## Контекст и текущее состояние
- Исходный репозиторий (только для чтения): `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`).
- **STEP-001..STEP-005 пройдены**:
  - Контракты процессов и `redactSecrets` / `createSafeErrorPayload` зафиксированы в `@perkilo/protocol` (`app/packages/protocol/`).
  - Desktop-каркас и `WorkerManager` реализованы в `app/apps/desktop/`.
  - Модуль политик (`@perkilo/policy`) и файловый broker с `DocumentStore` / `CheckpointRecord` (`@perkilo/host-files`) реализованы и протестированы в STEP-005 (`app/docs/reports/STEP-005.md`).

## Что прочитать перед началом
1. `research/perkilo-2026-12-22/AGENT-PLAN.md` (раздел «STEP-006 — Сессии, настройки и секреты»).
2. `app/docs/adr/0002-secrets-and-keychain.md` и `app/docs/security/THREAT-MODEL.md`.
3. `app/packages/protocol/src/redact.mjs` и `app/docs/reports/STEP-005.md`.
4. Исходные модули хранения и секретов в `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/`:
   - `src/core/journal.ts`
   - `src/config/settingsStore.ts`
   - `src/storage/accountManager.ts`

## Что нужно сделать (артефакты STEP-006)
1. **Хранилище сессий и настроек (`app/packages/storage/`)**:
   - Версионированное хранилище в `Application Support/PerKilo/` (с возможностью переопределения `baseDir` для тестов).
   - Атомарные записи (temp file + rename) и явная схема миграций.
   - Журнал сессий (JSONL/версионированный формат), восстановление прерванной (`interrupted`) сессии без автоматического replay неподтверждённых side effects, явное удаление истории по действию пользователя.
   - Повреждённые записи не теряются молча (quarantine / явная диагностика и сохранение неповреждённой части).
   - Интеграция с `redactSecrets` — секреты никогда не попадают в историю, настройки и логи.
2. **Адаптер macOS Keychain (`app/packages/secrets/`)**:
   - Реализовать `KeychainSecretStore` и `SessionLease` согласно `ADR-0002` (включая обнуление буферов/полей после использования и отсутствие секрета в `argv` при вызове `/usr/bin/security` или поддерживаемой библиотеки).
   - При недоступности или блокировке Keychain возвращать явную ошибку (`ERR_KEYCHAIN_UNAVAILABLE` / `ERR_KEYCHAIN_LOCKED`), **никакого plaintext fallback**.
   - Для unit/integration тестов предусмотреть инжектируемый mock/test backend, не затрагивающий реальный пользовательский Keychain.
3. **Тесты и документация (`app/tests/storage/`, `app/docs/reports/STEP-006.md`)**:
   - Подключить скрипт `test:storage` в `app/package.json`.
   - Протестировать: truncation, crash during write, locked/unavailable Keychain, повреждённую версию/запись, повторный запуск и восстановление прерванной сессии, отсутствие секретов в экспортируемых файлах и логах.

## Ограничения
- Не изменяй файлы в `research/perkilo-2026-12-22/repos/`.
- Не ломай существующие `app/spikes/`, `app/packages/protocol/`, `app/packages/policy/`, `app/packages/host/files/` и `app/apps/desktop/`.
- Не начинай реализацию shell-команд (STEP-007) и UI (STEP-009).

## Завершение и передача на STEP-007
1. Добейся 100% прохождения `npm run test:storage`, `npm run lint`, `npm run typecheck`, `npm run test:protocol`, `npm run test:desktop`, `npm run test:files`.
2. Запиши отчёт о проделанной работе и фактических проверках в `app/docs/reports/STEP-006.md`.
3. Подготовь исполнительный промпт для **STEP-007 — Команды, потоковый вывод и отмена** в `app/docs/handoffs/STEP-007-EXEC-PROMPT.md` и выведи его в финальном ответе.
