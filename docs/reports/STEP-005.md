# STEP-005 — Файловый broker и разрешения

- **Дата:** 2026-12-24
- **Статус:** PASS
- **Платформа и runtime:** macOS, Node.js `v24.19.0`, npm `12.2.0`

## 1. Выполненные артефакты

1. **Модуль политик (`app/packages/policy/`, `@perkilo/policy`):**
   - `src/constants.mjs` — категории инструментов (`READ_TOOLS`, `EDIT_TOOLS`, `META_TOOLS`, `MCP_TOOLS`, `WEB_TOOLS`), `CLAUDE_TOOL_NAMES`, `SECRET_PATTERNS`, `ENV_TEMPLATE_RE`.
   - `src/rules.mjs` — `parseRule`, `toolCategory`, `ruleCoversTool`, `pathGlobToRegex`, `pathMatches`, `isProtectedAgentConfigPath` (`.perplexicode/settings*.json`, `.perplexicode/mcp.json`, `.perplexicode/hooks/**`, `.claude/**`, `.claude.json`, `.mcp.json`, `.mcp.local.json`, `hooks/**`), `resolveRealPathSafe` (канонизация через `fs.realpathSync`, в т.ч. для несуществующих путей через ближайшего существующего предка), `resolveTarget` (поддержка `canonicalProjectRoot` и `additionalDirectories`), `fullAutoRefuses`.
   - `src/evaluator.mjs` — `evaluatePermission` (полное сопоставление с `src/core/permissions.ts:635–763`), `applyCoreGateHook` (`PreToolUse` hook не может превратить обязательный `ask` для `protected-config:` или `shell.unparseable` в `allow`), `enforceWorktreeToolCall`, `evaluateBrokerPolicy` (раздельные `mode`, `permissionMode`, legacy `autoApprove` только при `no opinion`, и `Full Auto` с отказом при `protected-config:`, `secrets:`, `permissions.ask:`, `hook:` и редактировании вне workspace без явного правила).
   - `src/index.mjs` — точка входа пакета.

2. **Файловый broker и контракт документов (`app/packages/host/files/`, `@perkilo/host-files`):**
   - `src/constants.mjs` — лимиты (`MAX_READ_FILE_BYTES = 5 MiB`, `MAX_READ_LINES = 500`, `MAX_READ_CHARS = 40 000`, `MAX_LIST_ENTRIES = 400`, `MAX_SEARCH_MATCHES = 300`, `MAX_SEARCH_FILES = 5000`, `MAX_SEARCH_FILE_BYTES = 1 MiB`, `MAX_DIFF_PREVIEW_LINES = 1500`, `BINARY_SNIFF_BYTES = 8192`, `IGNORED_DIRS`, `BINARY_EXTENSIONS`) и коды ошибок `FILE_ERROR_CODES`.
   - `src/document-model.mjs` — `DocumentStore` и `CheckpointRecord`: единый источник истины для открытых/несохранённых документов (`dirty`, `baseDiskHash`, `diskConflict`) и записи контрольных точек (`beforeContent`/`afterContent`, `beforeHash`/`afterHash`, `seq`).
   - `src/diff.mjs` — чистые алгоритмы `applySearchReplaceDiff`, `replaceInFileContent`, `diffStats`, `formatLineDiff`, `addLineNumbers`.
   - `src/file-broker.mjs` — `FileBroker`:
     - Единая точка авторизации всех файловых операций (`readFile`, `listFiles`, `searchFiles`, `previewEdit`, `applyEdit`) через `@perkilo/policy` и `ApprovalRegistry` (`@perkilo/protocol`).
     - Явно разрешённые цели (`additionalDirectories`, `Read(//...)` / `Edit(//...)`) работают без подмены политики универсальным запретом.
     - Защита от TOCTOU и symlink escape: повторная проверка `realpath`, политики и версии/хеша документа (`ERR_SYMLINK_ESCAPE`, `ERR_STALE_DOCUMENT`, `ERR_UNSAVED_DOCUMENT`) перед записью; не следование symlink при `listFiles`/`searchFiles` за пределы разрешённых корней.
     - Атомарная запись через временный файл в той же директории + `rename` (с сохранением `mode` и очисткой `.tmp` при `EACCES`/`EPERM`).
     - Инвалидация pending approvals и previews при `switchProject`.
   - `src/index.mjs` — точка входа пакета.

3. **Конфигурация и тесты безопасности:**
   - `app/package.json` — добавлен workspace `packages/host/*` и скрипт `test:files`.
   - `app/tsconfig.json` — подключены `packages/policy/src`, `packages/host/files/src`, `tests/security/files`.
   - `app/tests/security/files/file-broker-security.test.mjs` — 8 тестовых сценариев во временных каталогах (`os.tmpdir()`).

## 2. Фактические результаты проверок

| Проверка | Команда (cwd: `app/`) | Exit code | Результат |
|---|---|---|---|
| Тесты файлового брокера | `npm run test:files` | 0 | 8/8 pass, 0 fail |
| Линтер | `npm run lint` | 0 | 0 errors, 0 warnings |
| Проверка типов | `npm run typecheck` | 0 | pass (`tsc -p tsconfig.json --noEmit` + `@perkilo/protocol`) |
| Тесты протокола | `npm run test:protocol` | 0 | 8/8 pass, 0 fail |
| Тесты desktop | `npm run test:desktop` | 0 | 8/8 pass, 0 fail |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто (не изменялся) |

## 3. Передача на STEP-006

- **API политик и файлового брокера:** `evaluateBrokerPolicy` (`@perkilo/policy`), `FileBroker`, `DocumentStore`, `FileBrokerError`, `FILE_ERROR_CODES` (`@perkilo/host-files`).
- **Лимиты:** 5 MB на чтение файла, 500 строк / 40 000 символов на страницу чтения, 400 записей для `listFiles`, 300 совпадений / 5000 файлов / 1 MB на файл для `searchFiles`, проверка бинарных расширений и null-байтов.
- **Остаточные риски / зависимости:** реальные `PreToolUse` hook-скрипты (вызов внешнего процесса) и выполнение shell-команд (`execute_command`) будут подключены в STEP-007 и STEP-008; в STEP-006 предстоит реализовать автономное хранение сессий, настроек и секретов (macOS Keychain без plaintext fallback).
