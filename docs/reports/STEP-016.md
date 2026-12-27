# Отчёт STEP-016 — Модель документов и встроенный редактор

- **Дата:** 2026-12-24
- **Статус:** Выполнено (`P-011.1` PASS, `P-008.3` dirty-буферы PASS; checkpoints/rewind — `STEP-020`)
- **ADR:** [editor-component.md](../adr/editor-component.md)

## Реализовано
1. **`@perkilo/documents`** (`packages/documents/src/document-service.mjs`):
   - Канонический владелец открытых вкладок, активного документа, позиций/выделений и монотонных версий (`version`).
   - Единый источник правды поверх `FileBroker` и `DocumentStore` (`STEP-005`): открытие/чтение/сохранение проходят исключительно через `FileBroker` (сохраняя проверки `.env`, бинарных файлов, лимитов, `realpath`/symlink escape и `ERR_STALE_DOCUMENT`).
   - Сохранение грязного (`dirty`) буфера при повторном открытии, подтверждение при закрытии `dirty`-вкладки, флаг `diskConflict` без молчаливой перезаписи при внешнем изменении диска, сериализуемое состояние открытых вкладок.
2. **CodeMirror 6 Split Stage (`</>`)** (`apps/desktop/src/renderer/editor/`):
   - Автономный ESM-бандл `codemirror-bundle.mjs` (собран `esbuild`, без `eval`/`unsafe-eval`).
   - Монтирование внутри `ShadowRoot` (`EditorView({ root: shadow })`) со статическим `codemirror-obsidian.css` (zero CSP violations под `style-src 'self'`).
   - Вкладки, переход к строке, выделение, статус `dirty`, сохранение (`Cmd+S`), `undo`/`redo` в стиле **Obsidian & Opal Liquid Glass**.

## Проверки
- `npm run test:documents`: **5/5 PASS**
- `npm run lint` и `npm run typecheck`: **0 errors**
- Реальный запуск `Electron` + `capturePage()`: `consoleErrors: []`, визуальное соответствие подтверждено.
