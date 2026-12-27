# Отчёт STEP-026 — Каталог моделей, обновление и bundled fallback

- **Дата:** 2026-12-24
- **Статус:** Завершено (`test:model-catalog` 10/10 `PASS`, `test:ui` 9/9 `PASS`).
- **Покрытые сценарии:** `P-018.1` (`PASS`), `P-004.1` (каталог и доступность — локально `PASS`).

## Реализовано
- `@perkilo/models-catalog` (`app/packages/models/catalog/`):
  - Bundled snapshot `bundledModelsConfig.json` (`2026-11-27`) с проверкой `.sha256` (`loadBundledCatalog`), полностью рабочий offline (`133` модели).
  - `config-normalizer.mjs` с лимитами на число и длину записей; `catalog-builder.mjs` и неизменяемый `ModelCatalog` без молчаливой подмены неизвестных идентификаторов моделей.
  - `availability.mjs`: строгое разделение «модель есть в каталоге» vs «модель доступна аккаунту» (`available` / `unverified` / `unavailable` с объяснимыми причинами).
  - `remote-updater.mjs` (`CatalogManager`): проверка `https://`, лимитов размера (`5 MB` каталог, `4 KB` SHA-256), проверка SHA-256, защита от отката по `snapshot_date`, атомарная запись кэша (`0600`), сохранение последнего валидного кэша при повреждённом/враждебном ответе, карантин битого кэша.
  - Удалённый URL не смешивается с release update manifest приложения и по умолчанию не настроен (`remote_not_configured`).
