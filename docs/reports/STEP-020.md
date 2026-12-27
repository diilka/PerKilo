# Отчёт по STEP-020: История, Checkpoints и Rewind

- **Статус:** PASS
- **Пакеты:** `app/packages/history/` (`@perkilo/history`), `app/packages/recovery/` (`@perkilo/recovery`)
- **Сценарии baseline:** `P-013.2`, `P-013.3`, `P-008.3`

## Реализовано
- `HistoryManager`: поиск по истории (`listSessions`), открытие (`openSession`), удаление отдельной задачи (`deleteSession` с `onAbortActive` для освобождения ресурсов активной задачи), подтверждённая очистка (`clearHistory({ confirmed: true })`), устойчивость к битым JSON/JSONL.
- Раздельный пользовательский экспорт (`exportTask`) и минимизированный диагностический бандл (`buildDiagnosticBundle` / `serializeDiagnosticBundle`) со строгим allowlist полей (исключены секреты, промпты, ответы, исходный код и вывод терминала).
- `CheckpointManager` и `RewindService`: атомарная запись снимков до правок, `previewRewind` с проверкой `dirty`-буферов `DocumentService`, внешних изменений на диске и предупреждением о прерванных командах с неизвестным результатом (`noReplaySideEffects: true`).
- `executeRewind`: откат файлов строго через `FileBroker.previewEdit`/`applyEdit` и синхронизация открытых буферов `DocumentService`.
- UI: поиск, удаление задачи, кнопки `Экспорт задачи` и `Копировать диагностику`, панель `Checkpoints & Rewind` в History Drawer.

## Проверки
- `npm run test:recovery` (`app/tests/recovery/recovery.test.mjs`): **3/3 PASS**.
- `npm run lint` и `npm run typecheck`: **0 errors**.
