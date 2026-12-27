# STEP-010 (Проход A) — Базовый аудит безопасности и регрессионный щит

- **Дата:** 2026-12-24
- **Статус Прохода A:** **PASS** (для базового контура `STEP-001`–`STEP-009`; 3 найденных дефекта безопасности исправлены и покрыты регрессионными тестами; 0 открытых Critical/High дефектов в реализованном ядре)
- **Статус полного гейта STEP-010 (Проход B):** **OPEN / BLOCKED** до завершения `STEP-013`–`STEP-029` и согласованного live-gate `STEP-002` (в соответствии с `AGENT-PLAN.md` v2.2)
- **Исходный репозиторий:** `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo` (`1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, не изменялся)
- **Среда:** macOS (`darwin` arm64), Node.js `v24.19.0`, npm `12.2.0`

---

## 1. Выполненные артефакты

1. **Независимый набор adversarial и acceptance тестов:**
   - `app/tests/acceptance/baseline-security-acceptance.test.mjs` (`npm run test:acceptance`, 6 комплексных сценариев `[ADV-01]`..`[ADV-06]`):
     - `[ADV-01]` Граница протокола и IPC: prototype pollution (`__proto__`), превышение `MAX_ENVELOPE_BYTES`, устаревшая версия протокола, нарушение монотонности `seq`, fail-closed валидация IPC и требование `confirmed` для `CLEAR_HISTORY`, фильтрация `file:`/`javascript:` в `openExternal`.
     - `[ADV-02]` Файловый брокер: атака TOCTOU с подменой симлинка между `previewEdit` и `applyEdit`, защита от перезаписи изменённого извне файла (`ERR_STALE_DOCUMENT`), защита `.env` при сохранении доступа к `.env.example`, принудительный `ask` на `protected-config:` (`.mcp.json`, `.perplexicode/settings.json`) в `bypassPermissions` и мгновенный отказ в `Full Auto`.
     - `[ADV-03]` Процессный брокер и `SEC-010-02`: блокировка автоматического выполнения команд с `cwd` за пределами `canonicalProjectRoot` (даже при включённом `autoApprove.execute` + `allowedCommands`), отказ в `Full Auto` и строгий `deny` при выходе `cwd` за пределы `worktreeIsolation`.
     - `[ADV-04]` Одноразовые подтверждения (`ApprovalRegistry`): отклонение подменённого `argsHash`, защита от replay (`ERR_APPROVAL_ALREADY_USED`) и истечение TTL (`ERR_APPROVAL_EXPIRED`).
     - `[ADV-05]` Prompt Injection & XSS: вредоносные инструкции внутри репозитория (`AGENTS.md`, `.perplexicode/settings.json`) не повышают привилегии и не включают `Full Auto`; `PreToolUse` hook не может превратить обязательный `ask` (`protected-config:`, `shell.unparseable`) в `allow`; `renderSafeMarkdown` нейтрализует `<img onerror=...>` и `javascript:`.
     - `[ADV-06]` Защита секретов и восстановление после сбоя (`SEC-010-01`): обнуление памяти в `SessionLease`, отсутствие plaintext fallback при заблокированном Keychain, fail-closed запрет секретов в `SettingsStore`, canary-сканирование всех файлов `Application Support/PerKilo` на диске и бандла `exportSession`, проверка `restoreInterruptedSession` и `AgentSessionRuntime.recoverInterrupted` (`autoReplayed: false`, `outcome not confirmed`).
2. **Устранённые в ходе аудита дефекты:**
   - **SEC-010-01 (High):** исправлена утечка ключей `pplx-*`/`sk-*`/`ghp_*`/`xox*` в `redactSecrets` (`app/packages/protocol/src/redact.mjs`).
   - **SEC-010-02 (Medium):** закрыт обход границы `canonicalProjectRoot` и `worktreeIsolation` через параметр `cwd` в `execute_command` (`app/packages/policy/src/rules.mjs`, `evaluator.mjs`, `app/packages/host/processes/src/process-broker.mjs`).
   - **SEC-010-03 (Low):** очищено условие фильтрации симлинков в `FileBroker.listFiles` и унифицировано подтверждение `SessionJournal.clearAllHistory` в `ipc-bridge.mjs`.
3. **Документ аудита:**
   - `app/docs/security/audit.md` — полный реестр найденных/закрытых дефектов, таблица границ доверия `TB-1..TB-5` и честная трассировка `P-001..P-021`.

---

## 2. Фактические результаты всех проверок

| Проверка | Команда (cwd: `app/`) | Exit code | Результат |
|---|---|---|---|
| Линтер (включая `tests/acceptance`) | `npm run lint` | 0 | 0 errors, 0 warnings |
| Проверка типов | `npm run typecheck` | 0 | pass |
| Adversarial & Acceptance тесты | `npm run test:acceptance` | 0 | **7/7 pass**, 0 fail |
| Тесты протокола | `npm run test:protocol` | 0 | **8/8 pass**, 0 fail |
| Тесты файлового брокера | `npm run test:files` | 0 | **8/8 pass**, 0 fail |
| Тесты storage и secrets | `npm run test:storage` | 0 | **12/12 pass**, 0 fail |
| Тесты процессов | `npm run test:processes` | 0 | **5/5 pass**, 0 fail |
| Тесты агентного ядра | `npm run test:agent` | 0 | **7/7 pass**, 0 fail |
| Тесты UI и дизайн-системы | `npm run test:ui` | 0 | **8/8 pass**, 0 fail |
| Тесты desktop + Electron smoke | `npm run test:desktop` | 0 | **8/8 pass**, 0 fail |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто (`1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`) |

---

## 3. Передача следующим этапам

- Скрипт `npm run test:acceptance` обязателен к запуску после каждой функциональной волны (`STEP-014`–`STEP-029`).
- Следующий шаг Волны 0: **`STEP-013` — Фиксация реестра соответствия и границ переноса**, открывающий Волну 1 (`STEP-014` — Аккаунты и жизненный цикл подписочных сессий).
