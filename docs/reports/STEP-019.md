# Отчёт по STEP-019: Контекст, repo map, инструкции и compaction

- **Статус:** PASS
- **Пакет:** `app/packages/context/` (`@perkilo/context`)
- **Сценарии baseline:** `P-010.1`, `P-010.2`, `P-010.3`, `P-010.4`

## Реализовано
- `parseMentions` / `expandMentions`: поддержка `@path`, `@"путь с пробелами/Unicode"`, `@problems`, `@git-changes`, `@url:...`. Чтение открытых/dirty-файлов идёт напрямую из `DocumentService.getStateSnapshot()`, остальных — через `FileBroker` без прямого `fs` обхода.
- `normalizeAttachments`: валидация изображений (`image/png`, `image/jpeg`, `image/webp`, `image/gif`), лимиты числа и размера (8 MB), отклонение некорректных вложений.
- `loadInstructions`: загрузка user (`~/.perkilo/AGENTS.md`) и project (`AGENTS.md`, `CLAUDE.md`, `.perplexicode/rules/*.md`) инструкций с жёсткой маркировкой `untrusted: true, grantsPermissions: false, enablesFullAuto: false`.
- `buildRepoMap`: ранжированная карта репозитория с защитой от broad-scan (`/` и `$HOME`).
- `assembleContext` + `ContextInspectorState`: инспекция, `setContextItemExcluded`, маскирование секретов и живой токен-метр в **Tahoe Status Island** (`#context-popover`).
- `compactConversation` + `findSafeCompactionBoundary`: структурированное сжатие с сохранением границ `tool-call` / `tool-result` и запретом повтора side-effect команд.
- `enhancePrompt`: изолированный вызов с `AbortSignal` и возвратом исходного текста при ошибке/отмене (кнопка `✨` в Composer).

## Проверки
- `npm run test:context` (`app/tests/context/context.test.mjs`): **7/7 PASS**.
- `npm run lint` и `npm run typecheck`: **0 errors**.
