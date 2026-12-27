# STEP-013 — Фиксация реестра соответствия и границ переноса

- **Дата:** 2026-12-24
- **Статус:** **PASS** (исчерпывающий двусторонний реестр зафиксирован и защищён автоматическим валидатором в `npm run test:acceptance`)
- **Исходный репозиторий (read-only):** `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo` (версия `4.5.2`, SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, `git status --porcelain` — пусто)

---

## 1. Выполненные артефакты

1. **[app/docs/parity/source-inventory.md](../parity/source-inventory.md)** — 100% инвентаризация всех деклараций исходника:
   - **38 из 38 команд** `contributes.commands`;
   - **64 из 64 настроек** `contributes.configuration` (включая единственное строго обоснованное исключение `N/A-WIN-01` для `perplexicodeKilo.agent.windowsCompat`, где `package.json:807` прямо документирует *"Has no effect on macOS and Linux"*);
   - **64 из 64 исходящих UI-сообщений** (`webview -> controller.ts`) и **13 из 13 входящих UI-сообщений** (`controller.ts -> webview`).
2. **[app/docs/parity/vscode-api-map.md](../parity/vscode-api-map.md)** — модульная классификация всех `75` файлов `src/`:
   - `65` файлов (`86.7%`) не имеют импортов `vscode` и переносятся по принципу **Reuse-First** с MIT-атрибуцией;
   - `10` файлов с импортом `vscode` имеют посимвольную карту замены всех используемых `vscode.*` API на безопасные desktop-компоненты PerKilo.
3. **[app/docs/parity/scenarios.md](../parity/scenarios.md)** — развёртка предварительной матрицы `P-001`–`P-021` в **50 атомарных сценариев** (`P-001.1`..`P-021.3`) без перенумерации родительских ID, с указанием исходных файлов/строк, владельца `STEP`, целевого компонента, скрипта проверки и честного runtime-статуса (`PASS` только для фактически подтверждённых сценариев `STEP-001..009`, остальные — `not checked`).
4. **[app/tests/acceptance/parity-registry-consistency.test.mjs](../../tests/acceptance/parity-registry-consistency.test.mjs)** — автоматический двусторонний валидатор, сверяющий `source-inventory.md`, `scenarios.md` и `vscode-api-map.md` непосредственно с `package.json` и `src/agent/controller.ts` зафиксированного исходного репозитория.
5. **[app/docs/handoffs/STEP-014-EXEC-PROMPT.md](../handoffs/STEP-014-EXEC-PROMPT.md)** — готовый исполнительный промпт для старта Волны 1 (`STEP-014`).

---

## 2. Проверка обратной совместимости с `@perkilo/protocol` v1.0 (`STEP-003`)

Сверка зафиксированного baseline показала, что базовые конверты `@perkilo/protocol` v1.0 (`handshake.*`, `run.*`, `stream.event`, `approval.*`, `auth.*`, `worker.shutdown`, `error`) полностью покрывают ядро `STEP-001`–`STEP-009` и не требуют ломающих изменений. Расширения для функциональных волн (`STEP-014`–`STEP-028`) добавляются аддитивно через именованные IPC-каналы `window.perkilo` и типизированные адаптеры владельцами соответствующих этапов по правилам `AGENT-PLAN.md` v2.2.

---

## 3. Результаты проверок

| Проверка | Команда (cwd: `app/`) | Exit code | Результат |
|---|---|---|---|
| Автоматическая двусторонняя сверка реестра + adversarial-щит | `npm run test:acceptance` | 0 | **7/7 pass**, 0 fail |
| Линтер и проверка типов | `npm run lint && npm run typecheck` | 0 | pass (0 errors) |
| Чистота исходного репо | `git -C ../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain` | 0 | пусто |
