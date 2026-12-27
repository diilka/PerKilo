# ADR-0006: Языковые сервисы (LSP) и диагностика документов

- **Статус:** Принято (STEP-018)
- **Дата:** 2026-12-24
- **Связанные документы:** [THREAT-MODEL.md](../security/THREAT-MODEL.md), [PERMISSION-MATRIX.md](../security/PERMISSION-MATRIX.md), [AGENT-PLAN.md](../../../research/perkilo-2026-12-22/AGENT-PLAN.md)

## Контекст
Для закрытия сценариев `P-012.1` (`definition`, `references`, `hover`, `diagnosticsPreview`) и `P-012.2` (post-write диагностика в `tool-result`) в автономном macOS-приложении PerKilo нельзя полагаться на провайдеры расширений VS Code (`vscode.languages`).

## Решение
Реализуется пакет `@perkilo/language-services` (`LspManager` + `StdioLspClient`) поверх стандартного протокола LSP (JSON-RPC 2.0 по `stdio` с `Content-Length` фреймингом):
1. **Явная граница доверия (`WorkspaceTrust`):**
   - Пользовательские конфигурации (`~/.perkilo/lsp.json`, `~/.perplexicode/lsp.json`, `~/.claude/.lsp.json`) разрешены по умолчанию.
   - Проектные конфигурации (`<cwd>/.lsp.json`, `<cwd>/.perplexicode/lsp.json`) **игнорируются**, пока пользователь явно не подтвердил доверие проекту (`trustProject === true`).
   - Языковые серверы запускаются как отдельные дочерние процессы (без shell) с правами пользователя macOS — они **не объявляются OS sandbox**.
2. **Контроль версий и stale responses:**
   - Каждый запрос (`definition`, `references`, `hover`, `diagnosticsPreview`) фиксирует `version` документа в `DocumentService`; если версия изменилась или запрос отменён (`AbortSignal`), устаревший ответ отбрасывается.
   - Несохранённые (`dirty`) буферы синхронизируются в LSP через `textDocument/didOpen` / `textDocument/didChange` с текстом из `DocumentService`, не требуя предварительной записи на диск.
3. **Матрица языковых серверов и лицензии:**
   - `TypeScript / JavaScript`: `typescript-language-server` (Apache-2.0, пользовательский или проектный `node_modules/.bin`, без скрытой установки VS Code / CLT).
   - `Python`: `pyright-langserver` / `pylsp` (MIT).
   - `Go`: `gopls` (BSD-3-Clause).
   - `Rust`: `rust-analyzer` (MIT / Apache-2.0).
   - `C / C++`: `clangd` (Apache-2.0 with LLVM Exception).
   - `Swift`: `sourcekit-lsp` (Apache-2.0, если доступен в системе).
   - При отсутствии бинарника сервера `getCapabilities()` честно помечает язык как `unavailable`, не подменяя LSP синтетическим JSON.
4. **Post-write диагностика (`P-012.2`):**
   - `BrokerAgentHost.getDiagnostics(absPath)` запрашивает `LspManager.getDiagnosticsForFile(absPath)` после записи файла агентом и добавляет актуальные ошибки/предупреждения в `tool-result`.
