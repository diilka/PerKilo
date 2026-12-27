# Исполнительный промпт для STEP-007 — Команды, потоковый вывод и отмена

Выполни **STEP-007 — Команды, потоковый вывод и отмена** для проекта PerKilo. Общайся и пиши документы на русском.

## Контекст и текущее состояние
- Исходный репозиторий (только для чтения): `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`).
- **STEP-001..STEP-006 пройдены**:
  - Контракты IPC/worker, `ApprovalRegistry` и `redactSecrets` реализованы в `@perkilo/protocol` (`app/packages/protocol/`).
  - Desktop-каркас и `WorkerManager` реализованы в `app/apps/desktop/`.
  - Модуль политик (`@perkilo/policy`) и файловый broker (`@perkilo/host-files`) реализованы и протестированы в STEP-005 (`app/docs/reports/STEP-005.md`).
  - Автономное хранилище (`@perkilo/storage`) и адаптер Keychain (`@perkilo/secrets`) реализованы и протестированы в STEP-006 (`app/docs/reports/STEP-006.md`).

## Что прочитать перед началом
1. `research/perkilo-2026-12-22/AGENT-PLAN.md` (раздел «STEP-007 — Команды, потоковый вывод и отмена»).
2. `app/docs/security/THREAT-MODEL.md` и `app/docs/security/PERMISSION-MATRIX.md`.
3. `app/docs/reports/STEP-005.md` и `app/docs/reports/STEP-006.md`.
4. Исходную реализацию команд и shell helpers в `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (`spawnShellCommand`, обработчик `runCommandTool`, `NodeHost` и исходные тесты команд).

## Что нужно сделать (артефакты STEP-007)
1. **Адаптер процессов (`app/packages/host/processes/`, `@perkilo/host-processes`)**:
   - Сверить `spawnShellCommand`, `runCommandTool` и исходные тесты; определить необходимость интерактивного ввода / PTY (если обнаружен обязательный PTY-сценарий — выделить отдельное задание до закрытия этапа).
   - Подключить решение `@perkilo/policy` для точной команды, `cwd` и контекста сессии:
     - при `ask` — запрашивать одноразовое подтверждение через `ApprovalRegistry`, не запуская процесс до ответа;
     - при `allow` — выполнять без лишнего ожидания;
     - при `deny` или отказе в `Full Auto` (`protected-config:`, `shell.unparseable` и др.) — не создавать процесс вообще.
   - Реализовать потоковый `stdout`/`stderr` с жёсткими лимитами памяти/буфера, backpressure, таймаутом и идемпотентной отменой (`cancel`).
   - Обеспечить надёжную очистку дерева дочерних процессов (группы процессов `pgid`, graceful shutdown -> `SIGKILL` эскалация) при отмене, закрытии окна или потере worker.
   - Интегрироваться с `SessionJournal` (`@perkilo/storage`): при сбое/аварии не подтверждённые команды фиксируются со статусом `outcome not confirmed` без автоматического replay.
2. **Тесты и документация (`app/tests/processes/`, `app/docs/reports/STEP-007.md`)**:
   - Подключить скрипт `test:processes` в `app/package.json`.
   - Протестировать: flood output (ограничение буфера), child/grandchild процессы (отсутствие сиротских процессов), долгий процесс, cancel в пределах таймаута, закрытие окна / потерю worker, а также сценарии `manual ask/allow/deny`, `auto-approve`, `Full Auto`, `protected-config:` и `shell.unparseable` без затрагивания реальных пользовательских конфигов.

## Ограничения
- Не изменяй файлы в `research/perkilo-2026-12-22/repos/`.
- Не ломай существующие `app/spikes/`, `app/packages/protocol/`, `app/packages/policy/`, `app/packages/host/files/`, `app/packages/storage/`, `app/packages/secrets/` и `app/apps/desktop/`.
- Shell имеет полномочия пользователя и не должен описываться как OS sandbox; вывод процесса не трактуется как IPC.

## Завершение и передача на STEP-008
1. Добейся 100% прохождения `npm run test:processes`, `npm run lint`, `npm run typecheck`, `npm run test:protocol`, `npm run test:desktop`, `npm run test:files`, `npm run test:storage`.
2. Запиши отчёт о проделанной работе, матрицу отмены и фактические проверки в `app/docs/reports/STEP-007.md`.
3. Подготовь исполнительный промпт для **STEP-008 — Продуктовая интеграция агентного ядра** в `app/docs/handoffs/STEP-008-EXEC-PROMPT.md`.
