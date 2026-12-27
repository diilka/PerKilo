# Отчёт STEP-014 — Аккаунты и жизненный цикл подписочных сессий

- **Дата:** 2026-12-24
- **Статус:** Завершено локально (`test:accounts` 14/14 `PASS`, `test:ui` 9/9 `PASS`); подписочный live-gate `STEP-002` остаётся `not checked` (`BLOCKED` до согласованной live-сессии с владельцем).
- **Покрытые сценарии:** `P-002.1` (локально), `P-003.2` (`PASS`), `P-020.1` (`PASS`).

## Реализовано
- `@perkilo/accounts` (`app/packages/accounts/`):
  - `AccountManager` поверх `AccountMetaStore` (`@perkilo/storage`) и `KeychainSecretStore` / `SessionLease` (`@perkilo/secrets`). Секреты никогда не попадают на диск в `accounts.json` и в renderer DTO (`toView`, `getSnapshot`).
  - `RotationEngine`: стратегии `round-robin`, `least-used`, `failover-only`, скользящее 60с окно RPM, jitter-backoff при `429`, дневной сброс, фильтрация по плану/квотам/capabilities.
  - Безопасность активного запроса: при удалении (`confirmed: true`) или отключении аккаунта активные запросы отзываются (`request-revoked`), одноразовая аренда `withCredentials` блокируется, автоматический replay не выполняется.
  - Fail-closed при `locked` / `unavailable` Keychain: метаданные не теряются, plaintext-fallback отсутствует.
  - `LoginCoordinator` (`login-flows.mjs`) + `createElectronIsolatedLoginPort` (`apps/desktop/src/main/isolated-login.mjs`): разрешены только `manual_entry` и `isolated_session` (временная in-memory partition без чтения профилей сторонних браузеров).
  - `legacy-import.mjs`: `previewLegacyImport` (подсчёт `new`/`duplicate`/`invalid` + SHA-256) и `runLegacyImport` (`confirmed: true`, без изменения исходного файла, устойчивость к частичному сбою).
- UI интеграция: модальный стеклянный Sheet управления аккаунтами в стиле **Obsidian & Opal Liquid Glass** (`#accounts-sheet`) с именованным IPC-мостом.

## Ограничения и открытый live-gate
- Реальный вход в Perplexity и живой запрос подписочной сессии не выполнялись (`LIVE_GATE_STATUS.status = 'not_checked'`).
