# Отчёт по STEP-027: Экспериментальный Project/Space mode и загрузка файлов

- **STEP-ID:** `STEP-027` (закрывает `P-019` с сохранением экспериментального статуса)
- **Агент:** Antigravity (Волна 4)
- **Дата:** 2026-12-27
- **Исходный репозиторий (read-only):** `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, `git status --porcelain` — пусто)

## 1. Прочитанные документы и версии контрактов
- `research/perkilo-2026-12-22/AGENT-PLAN.md` (версия 2.2, раздел `STEP-027` и шаблон отчёта)
- `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/package.json:780-815`
- `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/agent/controller.ts:915-990,2005-2055`
- `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/agent/projectSync.ts`
- `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/api/projectClient.ts`
- `app/packages/documents/src/document-service.mjs` (`DocumentService`)
- `app/packages/host/files/src/file-broker.mjs` (`FileBroker`, `isBinaryExtension`, `containsNullByte`)
- `app/packages/policy/src/evaluator.mjs` (`evaluateBrokerPolicy`), `app/packages/policy/src/rules.mjs` (`isInsideWorkspace`, `resolveRealPathSafe`, `pathGlobToRegex`, `toPosixRelative`)
- `app/packages/protocol/src/redact.mjs` (`redactSecrets`, `containsSecretLeak`, `sanitizeErrorMessage`)
- `app/packages/secrets/src/session-lease.mjs` (`SessionLease`)
- `app/packages/storage/src/atomic-fs.mjs` (`atomicWriteFileSync`)
- `app/packages/accounts/src/account-manager.mjs` (`AccountManager`)
- `app/docs/provenance.md`

## 2. Цель и подтверждённое исходное состояние
Цель: закрыть `P-019` с сохранением экспериментального статуса — настройка Project/Space mode, подготовка проекта, отбор и загрузка файлов, ручная синхронизация, отключение и `reset` с точным описанием локальных и удалённых последствий.

Аудит исходника (`PerplexiCode-Kilo`) подтвердил:
- Настройки `projectMode` (default `false`), `projectAutoUpload` (default `true`), `projectMaxFiles` (default `15`, min `1`, max `30`).
- `PerplexityProjectClient` выполняет 3-шаговую загрузку: `POST /rest/uploads/batch_create_upload_urls` → `POST <s3_bucket_url>` (multipart/form-data) → `POST /rest/sse/attachment_processing/subscribe`, а также `list_user_collections` / `create_collection` с тегом `[pk:<hash6>]`.
- Выявленные пробелы исходника, устранённые при адаптации в PerKilo:
  - в `controller.ts:933` `forceResync` позволял обойти выключенный `projectMode`;
  - отсутствовало явное согласие пользователя (`consent`) и предварительный просмотр плана загрузки;
  - `collectWorkspaceCodeFiles` использовал `fs.promises.stat` (следование по `symlink`) и не проверял содержимое на секреты (`containsSecretLeak`), политику `@perkilo/policy`, `.perkiloignore` и `dirty`-буферы `DocumentService`;
  - при частичном сбое или таймауте/отмене `POST` не сохранялся частичный прогресс и не блокировался слепой повтор при неизвестном исходе (`unknownOutcome`);
  - `resetProject` не предупреждал явно, что удалённый Space и файлы на сервере не удаляются.

## 3. Выполненные действия: перенос, адаптация, замена, новые компоненты
- **ADR и карта данных (`app/docs/adr/project-space-data-flow.md`):**
  - Зафиксирована карта передаваемых данных (локально vs `www.perplexity.ai` vs S3), инварианты `consent`, `force`, `dirty`, запрета скрытого переключения аккаунта, `unknownOutcome` и локального `reset`.
- **Отбор файлов (`packages/project-space/src/selection.mjs`):**
  - Перенесены и усилены `isSecretUploadPath`, `hashWorkspaceRoot`, `resolveWorkspaceUploadRelative`, `prepareProjectSelectionPlan`.
  - Интегрированы `@perkilo/documents` (`DocumentService` — приоритет открытых вкладок и `dirtyPolicy`: `'include_buffer' | 'disk_only' | 'reject_dirty'`), `@perkilo/policy` (`evaluateBrokerPolicy`, `isInsideWorkspace`, `resolveRealPathSafe`), `@perkilo/host-files` (`isBinaryExtension`, `containsNullByte`), `@perkilo/protocol` (`containsSecretLeak`) и `.perkiloignore`.
- **Хранилище состояния (`packages/project-space/src/state-store.mjs`):**
  - Перенесены `loadProjectSyncState`, `saveProjectSyncState`, `clearProjectSyncState` поверх `atomicWriteFileSync` (`0600`) с санитизацией секретов, хранением `unknownOutcome` и возвратом `ProjectResetResult` (`localCleared: true`, `remoteDeleted: false`, `remoteDeletionSupported: false`, явное предупреждение).
- **HTTP-клиент и синхронизация (`project-client.mjs`, `project-sync.mjs`, `service.mjs`):**
  - `PerplexityProjectClient` использует одноразовую аренду секретов (`withCredentials` / `SessionLease`) и не отправляет Perplexity cookies на S3 `s3_bucket_url`.
  - `previewProjectSync` формирует детерминированный `planHash` без сетевых запросов.
  - `syncWorkspaceToProject` и `ProjectSpaceService` обеспечивают: запрет авто-включения из инструкций репозитория (`applyUntrustedInstructions`), блокировку при `disabled` mode (даже с `forceResync`), обязательный `consent` gate, сохранение частичного прогресса, фиксацию `unknownOutcome` при таймауте/отмене `POST` (блокировка слепого повтора до `acknowledgeUnknownOutcome`), и запрет скрытой смены аккаунта (`ERR_ACCOUNT_MISMATCH`).

## 4. Изменённые файлы и происхождение кода
- Новый пакет: `app/packages/project-space/` (`package.json`, `src/{index,constants,errors,state-store,selection,project-client,project-sync,service}.mjs`).
- Новые тесты: `app/tests/project-space/{selection-and-policy,sync-lifecycle-and-reset}.test.mjs`.
- Документация и конфиги: `app/docs/adr/project-space-data-flow.md`, `app/docs/reports/STEP-027.md`, `app/docs/provenance.md`, `app/package.json` (`test:project-space`, `lint`), `app/tsconfig.json`, symlink `app/node_modules/@perkilo/project-space`.
- Происхождение и MIT-атрибуция зафиксированы в `app/docs/provenance.md`.

## 5. Команды и результаты проверок (cwd: `app/`)
| Проверка | Команда | Exit code | Результат |
|---|---|---|---|
| Тесты Project/Space | `npm run test:project-space` | 0 | **11/11 PASS** (0 fail, 0 skip) |
| Линтер | `npm run lint` | 0 | **0 errors** |
| Проверка типов | `npm run typecheck` | 0 | **0 errors** |
| Полный регрессионный набор (все 23 `test:*` скрипта) | `for s in test:protocol ... test:project-space; do npm run --silent "$s"; done` | 0 | **100% PASS** (все 23 набора зелёные) |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто |

Что не запускалось: live-проверка внешнего Perplexity Space API (`www.perplexity.ai` и S3 presigned upload) не выполнялась из-за отсутствия живой оплаченной сессии Pro/Max в тестовом окружении.

## 6. Тестовые fixtures и артефакты
- Отбор, политика, `DocumentService` dirty/open буферы, секреты, symlink, binary, размер и лимиты: `app/tests/project-space/selection-and-policy.test.mjs`.
- Жизненный цикл, `disabled` mode, отказ `consent`, пустой отбор, `forceResync`, частичная загрузка, `timeout`/`cancel`, `unknownOutcome`, смена аккаунта, локальный `reset` и повторное связывание: `app/tests/project-space/sync-lifecycle-and-reset.test.mjs`.

## 7. Критерии приёмки
- `disabled` mode и запрет включения из инструкций репозитория: **PASS**
- Отказ согласия (`consent`) без сетевых вызовов: **PASS**
- Пустой отбор: **PASS**
- `dirty`/открытые файлы (`DocumentService` + `dirtyPolicy`): **PASS**
- Исключённые (`.perkiloignore`, `@perkilo/policy`) и секретные fixtures (путь + содержимое `containsSecretLeak`): **PASS**
- `symlink`/внешний путь, `binary`/пустой/большой файл: **PASS**
- `force` (`forceResync`, не обходит `disabled`, `consent`, `policy`, секреты и лимиты): **PASS**
- Лимиты (`maxFiles`, потолок 30 вложений): **PASS**
- `timeout`/`cancel`, частичная загрузка и `unknownOutcome`: **PASS**
- Смена аккаунта/проекта (запрет скрытого переключения): **PASS**
- Локальный `reset` (различие от удалённого удаления) и повторное связывание: **PASS**
- Изоляция credentials (`SessionLease`, отсутствие cookies на S3, `project-sync.json` без утечек): **PASS**
- Live-проверка внешнего Perplexity Space API: **not checked** (отсутствует живая сессия Pro/Max в окружении; отложено до согласованной live-проверки при наличии сессии).

## 8. Остаточные риски, блокеры, решение
- **Риски:** используемый API Perplexity Space не поддерживает удаление коллекций и загруженных вложений (`remoteDeletionSupported: false`); живая совместимость с текущим production API `www.perplexity.ai` требует отдельной согласованной live-проверки.
- **Блокеры:** для локальной реализации и unit/integration приёмки блокеры отсутствуют; live-gate внешнего API зафиксирован как `not checked`.
- **Решение:** **continue** (передача в `STEP-009` / `STEP-029` для подключения UI с обязательным отображением экспериментального статуса, preview перед согласием и предупреждения при локальном `reset`).

## 9. Передача следующему агенту (`STEP-009` / `STEP-029`)
- **`@perkilo/project-space`**: `ProjectSpaceService`, `previewProjectSync`, `syncWorkspaceToProject`, `prepareProjectSelectionPlan`, `clearProjectSyncState`, `formatProjectFilesNote`, `EXPERIMENTAL_STATUS`, `PROJECT_SPACE_ERROR_CODES`.
- **Требования к UI:**
  - отображать статус `experimental: true` и `remoteDeletionSupported: false` из `service.getStatus()`;
  - перед вызовом `syncNow` показывать `previewSync` (аккаунт, проект, список `toUpload`, `reusedCached`, `dirtyFiles`, `rejectedFiles`) и запрашивать явное согласие пользователя (`consent`);
  - при `unknownOutcome` блокировать кнопку повтора до явного подтверждения (`acknowledgeUnknownOutcome`);
  - при `resetLocalLink()` показывать пользователю `result.warning`, не выдавая локальную отвязку за удаление удалённых файлов.
