# ADR: Поток данных, согласие и границы экспериментального режима Project/Space (`P-019`)

- **Статус:** Принято (`STEP-027`, экспериментальный статус `experimental: true` сохранён)
- **Дата:** 2026-12-27
- **Связанные этапы:** `STEP-002`, `STEP-005`, `STEP-006`, `STEP-008`, `STEP-013`, `STEP-014`, `STEP-016`, `STEP-019`, `STEP-027`

## 1. Контекст и цель
Режим Project/Space (`@perkilo/project-space`) позволяет по явному выбору пользователя связать локальный workspace с Perplexity Space (Collection) на аккаунте с подпиской (Pro/Max/Enterprise) и загрузить отобранные текстовые файлы кода в виде вложений через 3-шаговый S3 presigned upload.

Функция имеет статус **экспериментальной** и сопряжена с передачей фрагментов исходного кода на внешний сервис. Поэтому архитектура фиксирует строгие границы отбора, согласия, изоляции учётных данных и различия между локальным сбросом и удалённым состоянием.

## 2. Карта передаваемых данных (Data-Flow Map)

| Категория данных | Остаётся строго локально | Передаётся на `www.perplexity.ai` | Передаётся на S3 (`s3_bucket_url`) |
|---|---|---|---|
| Учётные данные (`SessionLease`, `sessionToken`, `csrfToken`, cookies) | В `@perkilo/secrets` (`KeychainSecretStore`); одноразовая аренда на время HTTP-вызова | Только заголовок `Cookie` в запросах `list_user_collections`, `create_collection`, `batch_create_upload_urls`, `attachment_processing/subscribe` | **НИКОГДА не передаётся** (только presigned `fields` из шага 1) |
| Секреты (`.env`, ключи, приватные ключи, `secrets.*`, а также содержимое с `containsSecretLeak`) | Отклоняются на этапе отбора (`secret_path` / `secret_content`) | Не передаются | Не передаются |
| Запрещённые `@perkilo/policy`, `.perkiloignore`, `symlink` наружу, `binary`, `> 1.5 MB`, пустые файлы | Отклоняются до построения плана загрузки | Не передаются | Не передаются |
| Метаданные проекта (`workspaceName`, `workspaceHash.slice(0,6)`) | Полный `workspaceRoot` и индекс в `.perkilo/project-sync.json` (`0600`) | `title` (`PerplexiCode: <name>`), `description` (`[pk:<hash6>]`), `instructions` (очищенные `redactSecrets`) | Не передаются |
| Отобранные файлы (включая `dirty`-буферы из `DocumentService` при `dirtyPolicy: 'include_buffer'`) | Исходные файлы и `dirty`-маркеры | Плоское имя (`sanitizeUploadFilename`), `content_type`, `file_size` | Multipart `file` + presigned `fields` |

## 3. Инварианты безопасности и управления

1. **Явное включение и запрет авто-активации из репозитория:**
   - `enabled` по умолчанию `false`.
   - `applyUntrustedInstructions(...)` всегда отвергает попытки включить или настроить режим из `AGENTS.md`, `CLAUDE.md` или иных инструкций репозитория.
2. **Обязательное согласие (`consent`) перед передачей:**
   - `previewProjectSync` формирует детерминированный план (`planHash`, аккаунт, целевой Space, список `toUpload`, `reusedCached`, `dirtyFiles`, `rejectedFiles`) **без сетевых запросов**.
   - `syncWorkspaceToProject` не выполняет ни одного сетевого вызова без `consent.granted === true` с совпадающими `planHash` и `accountId`.
3. **Семантика `force` (`forceResync: true`):**
   - Игнорирует только локальный SHA-256 кэш ранее загруженных файлов, чтобы принудительно перевыгрузить **уже разрешённые** файлы.
   - **Не обходит** `disabled` mode, отсутствие `consent`, запреты `@perkilo/policy`, фильтры секретов, защиту от `symlink`-побега и лимит `MAX_PERPLEXITY_ATTACHMENTS = 30`.
4. **Обработка `dirty` и открытых документов (`@perkilo/documents`):**
   - Открытые вкладки `DocumentService` имеют приоритет в отборе.
   - Политики `dirtyPolicy`: `'include_buffer'` (по умолчанию — загружает актуальный буфер с явной пометкой `dirty: true` в preview), `'disk_only'`, `'reject_dirty'`.
5. **Запрет скрытого переключения аккаунта:**
   - Если `expectedAccountId` или сохранённый `state.accountId` не совпадает с текущим аккаунтом и не передано явное `allowAccountSwitch: true`, операция блокируется (`ERR_ACCOUNT_MISMATCH`).
6. **Сетевые сбои, частичный успех и неизвестный исход (`unknownOutcome`):**
   - Каждый успешно загруженный в S3 файл немедленно фиксируется в локальном состоянии (`onFileUploaded`), чтобы при падении последующего файла прогресс не терялся.
   - При таймауте или отмене (`AbortSignal`) после отправки запроса с побочным эффектом (`create_collection`, S3 `POST`) записывается `unknownOutcome`, и повторная синхронизация блокируется (`ERR_UNKNOWN_OUTCOME_PENDING`) до явного подтверждения пользователем (`acknowledgeUnknownOutcome`).
7. **Локальный `reset` vs удалённое удаление:**
   - `resetLocalLink()` / `clearProjectSyncState()` удаляет **только локальный файл привязки и кэш**.
   - Используемый API Perplexity Space не имеет подтверждённого endpoint удаления Space или вложений (`remoteDeletionSupported: false`, `remoteDeleted: false`), о чём пользователю выдаётся явное предупреждение.
