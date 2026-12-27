# Отчёт STEP-018 — LSP и диагностика документов/workspace

- **Дата:** 2026-12-24
- **Статус:** Выполнено (`P-012.1`, `P-012.2` — **PASS**)
- **ADR:** [language-services.md](../adr/language-services.md)

## Реализовано
1. **`@perkilo/language-services`** (`packages/language-services/src/`):
   - `loadLspConfigs` (`lsp-config.mjs`): поддержка пользовательских и проектных `.lsp.json` с обязательной границей `WorkspaceTrust` (проектные серверы игнорируются при `trustProject === false`).
   - `StdioLspClient` (`lsp-client.mjs`): JSON-RPC 2.0 `Content-Length` фрейминг, синхронизация открытых и несохранённых (`dirty`) буферов, отмена через `$/cancelRequest` + `AbortSignal`, таймауты и корректное завершение процессов (`shutdown` -> `exit` -> `SIGTERM` -> `SIGKILL`).
   - `LspManager` (`lsp-manager.mjs`): `definition`, `references`, `hover`, `diagnosticsPreview` с проверкой актуальности версии документа (stale responses отбрасываются), явная capability matrix (`getCapabilities()`), очистка процессов при смене проекта.
2. **Post-write диагностика (`P-012.2`)**:
   - В `BrokerAgentHost` (`packages/agent/src/agent-host.mjs`) добавлены `getDiagnostics(absPath)` и `writeFileAndDiagnose(absPath, content)`, добавляющие актуальные проблемы в `tool-result` после записи файла агентом.
3. **UI Problems Drawer (`>_` / `Cmd+J`)**:
   - Отображение capability matrix, тумблера `Доверять .lsp.json`, списка диагностик и переход к нужной строке в CodeMirror 6 по клику.

## Проверки
- `npm run test:language-services`: **2/2 PASS**
- `npm run lint` и `npm run typecheck`: **0 errors**
