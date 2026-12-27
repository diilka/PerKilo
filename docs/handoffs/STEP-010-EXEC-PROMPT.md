# Исполнительный промпт: STEP-010 — Сквозная надёжность и аудит безопасности

Выполни **STEP-010 — Сквозная надёжность и аудит безопасности** для проекта **PerKilo**. Общайся и пиши документы на русском.

## Контекст и текущее состояние
- Исходный репозиторий (только для чтения): `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`).
- `STEP-001`..`STEP-009` пройдены:
  - `@perkilo/protocol` (`app/packages/protocol/`)
  - Desktop-каркас и `WorkerManager` (`app/apps/desktop/`)
  - `@perkilo/policy` и `@perkilo/host-files` (`app/docs/reports/STEP-005.md`)
  - `@perkilo/storage` и `@perkilo/secrets` (`app/docs/reports/STEP-006.md`)
  - `@perkilo/host-processes` (`app/docs/reports/STEP-007.md`)
  - `@perkilo/agent` (`app/docs/reports/STEP-008.md`)
  - Базовый Desktop UI чата, diff, истории и настроек (`app/docs/reports/STEP-009.md`).
- **Важно по зависимостям плана (`AGENT-PLAN.md`):**
  - В `AGENT-PLAN.md` зафиксировано, что полная итоговая приёмка зависит от интеграции подсистем `STEP-013..STEP-028` и `STEP-029`.
  - Если `STEP-013..STEP-029` ещё не выполнены на момент запуска `STEP-010`, проведи независимый аудит безопасности и надёжности **текущего базового контура (`STEP-001..STEP-009`)**, явно зафиксировав непокрытые требования `P-001..P-021` со статусом `not checked` / `BLOCKED` (без подмены mock-тестами!).

## Что прочитать перед началом
1. `research/perkilo-2026-12-22/AGENT-PLAN.md` (раздел «STEP-010 — Сквозная надёжность и аудит безопасности»).
2. `app/docs/security/THREAT-MODEL.md` и `app/docs/security/PERMISSION-MATRIX.md`.
3. Все отчёты `app/docs/reports/STEP-001.md`..`STEP-009.md`.

## Что нужно сделать (артефакты STEP-010)
1. **Независимые adversarial и acceptance тесты (`app/tests/acceptance/`):**
   - Трассировка требований `P-001..P-021` к тестам.
   - Негативные IPC, file-broker (TOCTOU, symlink escape, `protected-config:`, `.env`), approval (подмена `argsHash`, повторное использование, смена проекта, истечение срока) и process-тесты.
   - Prompt injection fixtures (проверка, что содержимое репозитория не выдаёт разрешений и не включает `Full Auto`, а Markdown не исполняет HTML/JS).
   - Crash/restart и проверка журналов/настроек на отсутствие утечек секретов.
   - Подключить `test:acceptance` в `app/package.json`.
2. **Аудит безопасности и отчёт (`app/docs/security/audit.md`, `app/docs/reports/STEP-010.md`):**
   - Матрица требований `P-001..P-021` с честным результатом `pass` / `fail` / `not checked` и доказательством (команды, файлы, строки).
   - Список выявленных дефектов (с приоритетами Critical/High/Medium/Low).
   - Точный build SHA (или состояние git), среда и фактические результаты всех `test:*` скриптов, `lint` и `typecheck`.

## Ограничения
- Не изменяй файлы в `research/perkilo-2026-12-22/repos/`.
- Не ослабляй защиту ради прохождения тестов.
- Не заменяй `live`-проверку подписочного доступа mock-тестом в отчёте (отмечай `not checked`, если live-gate не пройден).

## Завершение
- Добейся прохождения `npm run test:acceptance`, `npm run lint`, `npm run typecheck` и всех предыдущих `test:*` скриптов.
- Запиши `app/docs/security/audit.md` и `app/docs/reports/STEP-010.md`.
