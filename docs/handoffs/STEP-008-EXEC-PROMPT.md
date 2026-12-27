# Исполнительный промпт: STEP-008 — Продуктовая интеграция агентного ядра

Выполни **STEP-008 — Продуктовая интеграция агентного ядра** для проекта PerKilo. Общайся и пиши документы на русском.

## Контекст и текущее состояние
- Исходный репозиторий (только для чтения): `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`).
- **STEP-001..STEP-007 пройдены**:
  - Контракты IPC/worker, `ApprovalRegistry`, `ProtocolSessionTracker` и `redactSecrets` реализованы в `@perkilo/protocol` (`app/packages/protocol/`).
  - Desktop-каркас и `WorkerManager` реализованы в `app/apps/desktop/`.
  - Модуль политик (`@perkilo/policy`) и файловый broker (`@perkilo/host-files`) реализованы и протестированы в STEP-005 (`app/docs/reports/STEP-005.md`).
  - Автономное хранилище (`@perkilo/storage`) и адаптер Keychain (`@perkilo/secrets`) реализованы и протестированы в STEP-006 (`app/docs/reports/STEP-006.md`).
  - Адаптер процессов (`@perkilo/host-processes`) и bash-политика реализованы и протестированы в STEP-007 (`app/docs/reports/STEP-007.md`).

## Что прочитать перед началом
1. `research/perkilo-2026-12-22/AGENT-PLAN.md` (раздел «STEP-008 — Продуктовая интеграция агентного ядра»).
2. `app/docs/security/THREAT-MODEL.md` и `app/docs/security/PERMISSION-MATRIX.md`.
3. `app/docs/reports/STEP-005.md`, `app/docs/reports/STEP-006.md`, `app/docs/reports/STEP-007.md`.
4. `app/spikes/core-portability/` (прототип `CoreSession` из STEP-001) и `app/packages/providers/` (контракт провайдера из STEP-002).

## Что нужно сделать (артефакты STEP-008)
1. **Интегрированный пакет агентного ядра (`app/packages/agent/`, `@perkilo/agent`)**:
   - Реализовать жизненный цикл сессии и создание `CoreSession` с явным `AgentHost`, который маршрутизирует файловые операции через `FileBroker` (`@perkilo/host-files`) и команды через `ProcessBroker` (`@perkilo/host-processes`) под единой политикой `@perkilo/policy`.
   - Подключить маршрутизацию `stream.event` (с монотонным `seq`), `approval.request`/`approval.response` и идемпотентный `run.cancel` к `WorkerManager` / `@perkilo/protocol`.
   - Интегрировать `SessionJournal` (`@perkilo/storage`) и `KeychainSecretStore` / `SessionLease` (`@perkilo/secrets`): восстановление после сбоя/перезапуска без автоматического replay команд и записей с неподтверждённым результатом.
   - Предусмотреть типизированные точки подключения для `hooks`, `MCP`, `worktree` и дочерних задач (root task, child tasks, явные идентификаторы, владельцы ресурсов и области отмены, ограничение числа одновременно активных задач по исходной семантике).
   - Обеспечить безопасный mapping ошибок провайдера (с `redactSecrets`, без утечки токенов в логи/UI).
2. **Интеграционные тесты и документация (`app/tests/integration/agent/`, `app/docs/reports/STEP-008.md`)**:
   - Подключить скрипт `test:agent` в `app/package.json`.
   - Протестировать с детерминированным mock provider: полный цикл `chat -> read -> diff -> approval -> write -> command`, отказ в approval, отмена (`cancel`), сбой провайдера, аварийный перезапуск / восстановление без replay, смена проекта (инвалидация approvals) и отсутствие секретов в логах.
   - Зафиксировать согласованный live-сценарий (если применим в данной среде или пометкой `not checked` при отсутствии сетевого/аккаунтного доступа).

## Ограничения
- Не изменяй файлы в `research/perkilo-2026-12-22/repos/`.
- Не ломай существующие `app/spikes/`, `app/packages/protocol/`, `app/packages/policy/`, `app/packages/host/`, `app/packages/storage/`, `app/packages/secrets/` и `app/apps/desktop/`.
- Shell и внешние MCP-серверы не объявляются файловой песочницей; репозиторные инструкции не выдают полномочий и не включают `Full Auto`.

## Завершение и передача на STEP-009
1. Добейся 100% прохождения `npm run test:agent`, `npm run lint`, `npm run typecheck`, `npm run test:protocol`, `npm run test:desktop`, `npm run test:files`, `npm run test:storage`, `npm run test:processes`.
2. Запиши отчёт и event trace fixtures в `app/docs/reports/STEP-008.md`.
3. Подготовь исполнительный промпт для **STEP-009 — UI чата, файлов и diff** в `app/docs/handoffs/STEP-009-EXEC-PROMPT.md`.
