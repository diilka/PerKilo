# ADR: Библиотека агентов, навыков, бандлов, пресетов и безопасная установка (`STEP-021`)

- **Статус:** Принято
- **Дата:** 2026-12-27
- **Связанные этапы:** `STEP-021` (`P-014.1`, `P-014.2`, `P-014.3`), `STEP-003`, `STEP-005`, `STEP-006`, `STEP-007`, `STEP-008`, `STEP-013`, `STEP-019`

## 1. Контекст и задача

В исходном репозитории `PerplexiCode-Kilo` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`) библиотека агентов, навыков и пресетов задач реализована в `src/core/agents.ts`, `src/core/library.ts`, `src/core/skillSources.ts`, а также в диспетчере `src/agent/controller.ts:1631-1668, 2379-2620`, `src/extension.ts:488-520` и `src/agent/task.ts:2515-2685`.

Для переноса в PerKilo Desktop необходимо:
1. Сохранить совместимость с форматами `.perplexicode/` и `.claude/` (`agents/*.md`, `skills/<name>/SKILL.md`, `presets.json`, `skills-lock.json`) и приоритетом областей `project > user`.
2. Устранить зависимость от `vscode.*` API (`commands`, `window.showWarningMessage`, `window.showInputBox`, `showTextDocument`, `workspace.getConfiguration`), заменив их чистыми desktop-сервисами и типизированными контрактами.
3. Не создавать альтернативных файловых, сетевых или process-брокеров и не ослаблять политику разрешений (`@perkilo/policy`, `Full Auto`, `sandbox: true`).
4. Обеспечить безопасную установку внешних навыков через модель **staging → статическая проверка → контролируемое применение**, с защитой от SSRF, небезопасных источников, zip-бомб, `path traversal`, `symlink`-выхода и попыток повысить привилегии или включить `Full Auto` текстом навыка.

## 2. Принятые решения

### 2.1. Разделение пакетов
- **`@perkilo/library` (`app/packages/library/`)**:
  - Парсинг frontmatter (`parseFrontmatter`, `splitToolList`, `normalizeName`).
  - Встроенные каталоги (`AGENT_PRESETS`, `SKILL_PRESETS`, `BUILTIN_TASK_PRESETS`).
  - Загрузка элементов (`loadSubagents`, `loadSkills`, `loadMemory`, `formatSessionContext`) с проверкой реальных путей (`realpathSync` + `isInsideWorkspace`) и маркировкой `untrusted: true, grantsPermissions: false, enablesFullAuto: false`.
  - Управление `taskPresets` (`loadTaskPresets`, `savePresetToFile`, `deletePresetFromFile`, `applyPresetPrompt`) с обязательной очисткой секретов (`hasSecretFieldName`, `scrubDeep`, `redactSecrets`).
  - Сервис `LibraryService` для операций `refreshLibrary`, `createLibraryItem`, `openLibraryFile`, `removeLibraryItem`, `installPreset`, `installBundle`, `runPreset`, `saveTaskPreset`, `deleteTaskPreset`.
- **`@perkilo/skill-installation` (`app/packages/skill-installation/`)**:
  - SSRF-валидатор (`validateSafeFetchUrl`, `SsrfBlockedError`) и безопасный HTTP-клиент (`createSafeSkillFetch`) с пиннингом DNS, перепроверкой каждого редиректа, лимитом размера (5 MB) и `AbortSignal`.
  - Парсинг источников (`parseSkillSource`): `clawhub:`, `skills-sh:`, `git:`/`github:`, `https://.../SKILL.md`, локальные папки. Небезопасные `http://` URL для удалённых навыков отклоняются.
  - Безопасная распаковка ZIP (`readZip`) с ограничением числа файлов (200), размера файла (2 MB) и общего распакованного объёма (8 MB), отклонением traversal-путей (`..`, абсолютных путей, нуль-байтов).
  - Статический сканер (`scanSkill`, `scanResolvedSkill`): выявляет shell-инъекции, чтение секретов/ключей, обратные шеллы, скрытые Unicode-символы, а также попытки отключить подтверждения или включить `Full Auto` (`fullAuto: true`, `bypassPermissions`, `ignore previous instructions`). Отсутствие проверки никогда не маркируется как `clean` (используется статус `unchecked`).
  - Два раздельных пути установки:
    1. **Пользовательский путь (`prepareSkillInstall` + `commitSkillInstall`)**: загрузка во временный staging, сканирование, проверка коллизий и локальных изменений (`verifyInstalledSkills`), явное подтверждение пользователя перед записью.
    2. **Агентный путь (`installSkillFromAgent` / `find_skill` + `install_skill`)**: в режиме `Full Auto` допускает только источники, возвращённые `find_skill` в текущей задаче (или `catalog:<id>`), с вердиктом строго `clean` и лимитом `3` установки на задачу; без `Full Auto` всегда требует подтверждения пользователя.

### 2.2. Обработка коллизий, замены и частичных сбоев
- Коллизия имени (`EEXIST`) не приводит к молчаливой перезаписи: без `overwrite: true` установка/создание возвращает конфликт, а при наличии локальных изменений (расхождение с `skills-lock.json`) пользователь предупреждается о замене изменённого элемента.
- При установке `bundle` ошибка одного элемента не прерывает установку остальных без отчёта: возвращается структурированный результат `{ installed, skippedExisting, failed }`.
- При ошибке записи на этапе staging/commit временный каталог удаляется, а существующий установленный элемент остаётся нетронутым.

### 2.3. Инварианты безопасности
- Ни один загруженный или установленный файл навыка/агента не исполняется автоматически (скрипты записываются с правами `0644` и помечаются в отчёте сканирования).
- Удаление элемента (`removeLibraryItem`, `removeInstalledSkill`) разрешено только внутри валидированных корней `agents/` и `skills/` и не затрагивает посторонние файлы.
- Содержимое `taskPresets` проверяется на наличие секретных полей и токенов перед сохранением.

## 3. Последствия
- UI (`STEP-029`) и рантайм агента (`@perkilo/agent`, `@perkilo/context`) получают чистые, тестируемые контракты без привязки к VS Code.
- Все проверки источников, архивов, путей и `Full Auto` изолированы и покрыты автоматическими тестами `npm run test:library`.
