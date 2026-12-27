# ADR-0005: Выбор компонента встроенного редактора (CodeMirror 6)

- **Статус:** Принято (STEP-016)
- **Дата:** 2026-12-24
- **Связанные документы:** [DESIGN-SYSTEM.md](../design/DESIGN-SYSTEM.md), [THREAT-MODEL.md](../security/THREAT-MODEL.md), [AGENT-PLAN.md](../../../research/perkilo-2026-12-22/AGENT-PLAN.md)

## Контекст
Для закрытия сценариев `P-008.3` и `P-011.1`–`P-011.3` приложению PerKilo требуется встроенный редактор кода в правом Split Stage (`</>`) с поддержкой:
- вкладок, перехода к строке/колонке, выделения диапазонов, `dirty state`, сохранения, `undo`/`redo`;
- инкрементального diff-превью и потокового Inline Quick Edit (`Cmd+I`);
- работы под строгим CSP (`default-src 'none'; script-src 'self'; style-src 'self'`, **без `unsafe-eval`, без `unsafe-inline` и без inline `style="..."` в HTML**);
- изоляции renderer (`nodeIntegration: false`, `contextIsolation: true`, `sandbox: true`).

## Рассмотренные варианты
1. **Monaco Editor** — требует Web Workers, сложной конфигурации AMD/ESM путей и часто использует динамическую генерацию стилей/worker-скриптов, плохо совместимую с `default-src 'none'; script-src 'self'; style-src 'self'` без ослабления CSP. Большой размер бандла.
2. **CodeMirror 6 (`@codemirror/view`, `@codemirror/state`, `@codemirror/commands`, `@codemirror/language`, `@codemirror/search`, `@codemirror/lang-*`)** — модульная архитектура, лицензия MIT, компактный размер, нативная поддержка `EditorView({ root: shadowRoot })`, где `style-mod` автоматически использует `CSSStyleSheet` + `adoptedStyleSheets` вместо инъекции `<style>` тегов.

## Решение
Выбран **CodeMirror 6**, собираемый локально в автономный ESM-бандл `apps/desktop/src/renderer/editor/codemirror-bundle.mjs` (через `esbuild`, без `eval` и без динамической загрузки с CDN).
- Редактор монтируется внутри `ShadowRoot` (`EditorView({ root: shadow })`).
- Тема **Obsidian & Opal** подключается как статический файл `apps/desktop/src/renderer/editor/codemirror-obsidian.css` через `<link rel="stylesheet">` внутри `ShadowRoot` (`style-src 'self'`).
- Каноническим владельцем состояния открытых файлов, версий, `dirty`-буферов и записи через `FileBroker` выступает `DocumentService` (`@perkilo/documents`) в процессе `main`.

## Последствия
- Нулевые ослабления CSP (`unsafe-eval` и `unsafe-inline` не требуются).
- Единый источник правды (`DocumentStore` в `FileBroker`) исключает рассинхронизацию между агентом и редактором.
- Полный контроль над границами `undo`/`redo` при `insertCode` и `Quick Edit`.
