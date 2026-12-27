# Отчёт по STEP-021: Библиотека agents, skills, bundles и presets

- **STEP-ID:** `STEP-021` (закрывает `P-014`: `P-014.1` backend/API, `P-014.2`, `P-014.3`)
- **Агент:** Antigravity (Волна 4)
- **Дата:** 2026-12-27
- **Исходный репозиторий (read-only):** `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, `git status --porcelain` — пусто)

## 1. Прочитанные документы и версии контрактов
- `research/perkilo-2026-12-22/AGENT-PLAN.md` (версия 2.2, раздел `STEP-021` и шаблон отчёта)
- `app/docs/parity/scenarios.md`, `app/docs/parity/source-inventory.md`, `app/docs/reports/STEP-013.md`, `STEP-019.md`
- `app/docs/provenance.md`
- Контракты: `@perkilo/protocol` v1.0, `@perkilo/policy`, `@perkilo/storage`, `@perkilo/orchestration`, `@perkilo/context`

## 2. Цель и подтверждённое исходное состояние
Цель: перенести и защищённо адаптировать библиотеку субагентов, навыков, бандлов и пресетов задач (`P-014`) без зависимости от `vscode.*`, без создания альтернативных файловых/сетевых/process-брокеров и с сохранением инвариантов безопасности (`Full Auto`, traversal/symlink, недоверенность содержимого, запрет секретов в `taskPresets`).

Аудит исходника (`package.json:93–112, 782–785, 861–875, 883–924`, `src/agent/controller.ts:1631–1668, 2379–2620`, `src/extension.ts:488–520`, `src/agent/task.ts:2515–2685`, `src/core/agents.ts`, `src/core/library.ts`, `src/core/skillSources.ts`, `src/agent/ssrf.ts`) подтвердил:
- Субагенты и навыки хранятся в `.perplexicode/` и `.claude/` (`project` перекрывает `user`, встроенные режимы `MODES` не переопределяются).
- Имеются два пути `skillInstall`: пользовательский (`installSkillFromSource` с превью и модальным подтверждением) и агентный (`find_skill` + `install_skill` с ограничениями `Full Auto`: максимум 3 установки на задачу, только источники из `find_skill` в текущей задаче или `catalog:<id>`, вердикт строго `clean`).
- Отсутствовали явные запреты на `http://` URL-источники в `parseSkillSource`, статус `unchecked` при отсутствии сканирования и явная детекция попыток включить `fullAuto` текстом навыка — эти защитные меры добавлены при переносе.

## 3. Выполненные действия: перенос, адаптация, замена, новые компоненты
- **Перенос с адаптацией (`@perkilo/library`):**
  - `frontmatter.mjs`: `parseFrontmatter`, `splitToolList`, `normalizeName`, `yamlValue`, `stripBom`.
  - `catalog.mjs`: `AGENT_PRESETS`, `SKILL_PRESETS`, `BUILTIN_TASK_PRESETS`, `renderAgentMarkdown`, `renderSkillMarkdown`.
  - `loader.mjs`: `loadSubagents`, `loadSkills`, `loadMemory`, `formatSessionContext` с проверкой `realpathSync` + `isInsideWorkspace` и маркировкой `untrusted: true, grantsPermissions: false, enablesFullAuto: false`.
  - `presets.mjs`: `loadTaskPresets`, `savePresetToFile`, `deletePresetFromFile`, `applyPresetPrompt` с `atomicWriteFileSync` и фильтрацией/маскированием секретов (`hasSecretFieldName`, `scrubDeep`, `redactSecrets`).
- **Замена VS Code API (`@perkilo/library`):**
  - `library-service.mjs`: `LibraryService` (`refreshLibrary`, `createLibraryItem`, `openLibraryFile`, `removeLibraryItem`, `installPreset`, `installBundle` с отчётом о частичных сбоях, `runPreset`, `saveTaskPreset`, `deleteTaskPreset`, `buildSessionContext`).
- **Перенос и усиление безопасности (`@perkilo/skill-installation`):**
  - `ssrf.mjs`: `validateSafeFetchUrl`, `classifyBlockedIp`, `isBlockedHostname`, `SsrfBlockedError`.
  - `sources.mjs`, `http-fetch.mjs`, `archive.mjs`, `search.mjs`: парсинг источников (с запретом `http://`), `createSafeSkillFetch` с пиннингом DNS, ревалидацией редиректов, таймаутом, `AbortSignal` и лимитом 5 MB; `readZip` (лимиты 200 файлов / 2 MB файл / 8 MB суммарно, защита от traversal); `searchSkills`.
  - `scanner.mjs`: `scanSkill`, `scanResolvedSkill`, `createUncheckedScanReport` (отсутствие проверки никогда не помечается как `clean`), правила блокировки попыток включить `Full Auto` / обойти подтверждения.
  - `installer.mjs`: `resolveSkillSource`, staging + проверка + атомарная установка для обоих путей (`prepareSkillInstall`/`commitSkillInstall` и `SkillInstallSession`), `skills-lock.json`, `verifyInstalledSkills`, `checkSkillUpdates`, `removeInstalledSkill`.
- **Документация и конфиги:**
  - `app/docs/adr/library-installation.md`, `app/docs/provenance.md`, `app/package.json` (`test:library`, `lint`), `app/tsconfig.json`.

## 4. Изменённые файлы и происхождение кода
- Новые пакеты: `app/packages/library/` (`package.json`, `src/{index,frontmatter,catalog,loader,presets,library-service}.mjs`), `app/packages/skill-installation/` (`package.json`, `src/{index,ssrf,sources,http-fetch,archive,scanner,search,installer}.mjs`).
- Новые тесты: `app/tests/library/{library,skill-installation}.test.mjs`.
- Документация и конфигурация: `app/docs/adr/library-installation.md`, `app/docs/reports/STEP-021.md`, `app/docs/provenance.md`, `app/package.json`, `app/tsconfig.json`.
- Происхождение и MIT-атрибуция зафиксированы в `app/docs/provenance.md`.

## 5. Команды и результаты проверок (cwd: `app/`)
| Проверка | Команда | Exit code | Результат |
|---|---|---|---|
| Тесты библиотеки и установки | `npm run test:library` | 0 | **14/14 PASS** (0 fail, 0 skip) |
| Линтер | `npm run lint` | 0 | **0 errors** |
| Проверка типов | `npm run typecheck` | 0 | **0 errors** |
| Полный регрессионный набор (все 20 `test:*` скриптов) | `for s in test:protocol ... test:library; do npm run "$s"; done` | 0 | **100% PASS** (все 20 наборов зелёные) |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто |

Что не запускалось: live-запросы к внешним реестрам `clawhub.ai` / `skills.sh` / `api.github.com` (в тестах использованы детерминированные моки `SkillHttpFetch` и локальные временные каталоги).

## 6. Тестовые fixtures и артефакты
- Синтетические ZIP-архивы (stored/deflate, traversal, oversized, corrupt) и mock `SkillHttpFetch` в `app/tests/library/skill-installation.test.mjs`.
- Временные `home`/`cwd` деревья `.perplexicode/` и `.claude/` в `app/tests/library/library.test.mjs`.

## 7. Критерии приёмки
- Оба пути `skillInstall` (`prepareSkillInstall`/`commitSkillInstall` и `SkillInstallSession`): **PASS**
- Поддерживаемые источники и форматы (`clawhub:`, `skills-sh:`, `git:`, `https://.../SKILL.md`, локальная папка, `.perplexicode/` / `.claude/`): **PASS**
- `offline` / `timeout` / `cancel` (`AbortSignal`): **PASS**
- Неизвестный источник, недопустимый URL / редирект / запрет `http://` / SSRF: **PASS**
- Повреждённый или чрезмерный архив, `traversal` / `symlink`: **PASS**
- Коллизия имени, замена изменённого элемента (`locallyModified`), частичный сбой `bundle`, ошибки записи / откат staging: **PASS**
- Приоритет `user` / `project`, защита встроенных режимов: **PASS**
- Создание / открытие / удаление элементов без затрагивания посторонних файлов: **PASS**
- `run` / `save` / `delete` task presets без сохранения секретов: **PASS**
- Попытка включить автоматизацию / `Full Auto` содержимым skill блокируется, отсутствие проверки помечается `unchecked` (не `clean`): **PASS**
- UI-панель («Agents, Skills & Presets» Sheet) в `apps/desktop/src/renderer/`: **not checked** (отнесено к `STEP-029` согласно `AGENT-PLAN.md` и `scenarios.md`).

## 8. Остаточные риски, блокеры, решение
- **Риски:** статический сканер (`scanSkill`) выявляет известные опасные паттерны, но не является гарантией отсутствия вредоносного содержимого — пользовательское подтверждение и изоляция исполнения (`untrusted`, `0644`, отсутствие автозапуска скриптов) остаются обязательными.
- **Блокеры:** отсутствуют.
- **Решение:** **continue** (передача в `STEP-029` для подключения UI Sheet и в `STEP-010 Проход B` для финального аудита).

## 9. Передача следующему агенту (`STEP-029`, `@perkilo/agent`, `@perkilo/context`)
- **`@perkilo/library`**: `LibraryService` (`refreshLibrary`, `createLibraryItem`, `openLibraryFile`, `removeLibraryItem`, `installPreset`, `installBundle`, `runPreset`, `saveTaskPreset`, `deleteTaskPreset`, `buildSessionContext`).
- **`@perkilo/skill-installation`**: `searchSkills`, `prepareSkillInstall`, `commitSkillInstall`, `SkillInstallSession`, `verifyInstalledSkills`, `checkSkillUpdates`, `removeInstalledSkill`, `installedSkillOrigins`.
- **Ограничения для UI и рантайма:** не передавать содержимое навыков в доверенный контекст разрешений; при `locallyModified: true` и `verdict !== 'clean'` показывать явное предупреждение; при `verdict === 'unchecked'` запрещать отображение статуса как `clean`.
