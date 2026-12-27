# Происхождение файлов STEP-001

Исходный репозиторий: `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/`.
Исходный commit: `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`.
Назначение: `app/spikes/core-portability/vendor/`.
Лицензия: MIT; полный текст сохранён в `vendor/LICENSE`.
Copyright (c) 2026 yuki-20.
Copyright (c) 2026 MRX7999 (Kilo Edition changes).

Файлы скопированы побайтово без функциональных правок. Git blob SHA-1 рассчитан по содержимому локального файла; SHA-256 позволяет проверить копию.
accountManager.ts намеренно не перенесён: запрещён исполнительным заданием и недостижим после удаления типов в выполненном AST-анализе.
Полный исходный и предварительный emitted-граф: `app/spikes/core-portability/artifacts/import-graph.json`. Граф не доказывает успешную сборку.
Динамические зависимости sql.js и puppeteer-core обнаружены, но не установлены; их влияние на сборку ещё не проверено.

| Путь источника | Git blob SHA-1 | SHA-256 | Лицензия |
| --- | --- | --- | --- |
| LICENSE | f45783c0ee138cb7badabd72fb1ae441977a02a3 | 8e7761e539b55fe3e359c57bdb909ab1e5a8599bd57b49a44ba72ad9431232bc | MIT |
| src/agent/diffEngine.ts | 7f2dd9e613d6631a2e1a7cc5801b764b7bccad81 | 0b0667d0cb004e361b42a1325decd1c0704239d3e8b6cd8367f6bd5f2260709d | MIT |
| src/agent/modes.ts | 39d9e2c973d7fb92477a8a1748980d5cf4d318c3 | b559c583cb02563b275f43c31fd3e4db02e9611a511d30e02b06e4f01151213e | MIT |
| src/agent/projectSync.ts | 8e8e49eb51e2fdaad5e3e1a94ca3303ca63b7458 | 33f843524f1c25529d9340e9743f0f7cbf76b863a10ddd80d90477dd636be35a | MIT |
| src/agent/prompts.ts | 528d77ae0ec66659b3428671289e89195f35328d | ec426e5a12fe8e2152795dc95be004685bac438d80c8a6a3038ebd7d8ded168c | MIT |
| src/agent/repoMap.ts | 13e4bbea5af9729afe6b93b3667db509dc8cb30f | daad2ed82e842ccfe00490441c7a0b4d9243d304fd7c42e49b0bde4ac4031ce6 | MIT |
| src/agent/shellParser.ts | 748273fef83b70e887ba254d28501b4d1a49d767 | d029f82038efe089413c94999c167097153d964534704c6aaa8609cb28099c9e | MIT |
| src/agent/ssrf.ts | 98e44588cede4d61c259f66d6d6780cdcfa4171a | 21fad1732fa29ee306dc444447f81f5b70613e810ea7de428672820f8a7b12c6 | MIT |
| src/agent/task.ts | 693e97d2307ce86d178420110b871ea3be285c38 | b8084af16819d6ec504cabe92010abf5cafedd4fc666f62de15434eb9fad2e6f | MIT |
| src/agent/toolParser.ts | df2c47397f73c91f80186044b32a25da962f0a82 | a3380ada7e80b09e1367c247c3bee15158035e808abd0b99f81f308da6483df1 | MIT |
| src/agent/tools.ts | 73acb2491fad4d899e9b6385feb89063b5198205 | b1459d33670534f9565b1af3346870ec835ee179bd4290a7685aabf59557ab1b | MIT |
| src/agent/transport.ts | 503d2c2fbf7475f479e9c03e9e3c09a2189feb4c | bf077c8e95abb0693400ddae6ed33f446b00ecfcc5590baaa9829845885a2ed5 | MIT |
| src/agent/types.ts | defe7b4c89a82d5654ee823147a88ea2f3a9fecb | 46728047a4ea23f5de462fb216655e94d2437cbce65e4761ff58361bbd890789 | MIT |
| src/agent/winCommandPolicy.ts | e9f92ffd7be38623bfef114eb4022e3ca902a2a7 | cfce0cd48d29fba01c9fd9fe3e8d19587365a4bd8274066b91f80e9ade88e91c | MIT |
| src/agent/winShell.ts | e9dc9f4f6dc533b5dc66a5d536a05bbcc5377dcf | 4816a9cc2bd3305598b74f4cb86ee0c5cc3c4053b20f8374aa1193a729e1f68f | MIT |
| src/api/bundledModelsConfig.json | ffd5bea338d657657142366bc9a30ab605d67106 | a2e147bd0f266222348f9465b07125e854af05ab0b77fb2e29bcf024ff62fbee | MIT |
| src/api/capabilityFetcher.ts | 34267246685ff5b5e4a87c78624ace8a6e8950a5 | b9dd8afcc9552c291bb6e7df23a4e8b1e52b3620fcbbd58f4c2dc07d55980ab4 | MIT |
| src/api/cookieReader.ts | 3686666d04315f4a3b66438554b2e6732e4f7edf | 04f0c0dd7293a93d30927f3e5beac756d08f89d7dc2e0547237635db811610c8 | MIT |
| src/api/modelCatalog.ts | d52e15b7d57903f37de1118de5b1fe797929ee4f | 9fa9aba5570664dffba7996d76f9a2a86fc8cdfd36c2d9565baba23316dbf9c1 | MIT |
| src/api/modelsConfigFetcher.ts | 256b2195e9c0528f765861219636e5f1eedd294b | 1954cd4f6e48db01bffd316d5f88b73c9966578bcc956d099b6bf492c6c68c2c | MIT |
| src/api/perplexityClient.ts | 67f8330e55b9493caf1a58dc1591c57722273794 | b699e99122c910cc47cf43c1240c7da76a2c9d052b1151f0ffc6b43ec0a6eaca | MIT |
| src/api/projectClient.ts | 88c7aa2a89af1bad348688a6d68fc7e544ce78a5 | c9892a4ef70011983d64d6809fd972e046ccb61cca89e791694fa786aaba2391 | MIT |
| src/api/rotationEngine.ts | 606ac2fc250921c8ae5a20dd8c2f0c288f7c395a | 618cf2af4d145004c654ee24dd80ea731feca4336817827ece3f2b77fa626ad6 | MIT |
| src/api/types.ts | 8357985ded28594e940f89d95f9b265a2c8fd270 | 8fd6cdb436b8f88d2223c8fbad0c8454c92915d84bcdebd2399fba791c97aca8 | MIT |
| src/api/winBrowser.ts | 38b6d01f4a03269db29ee6e8ad1f1cdeef84c91f | 8d6ad645d0385115fa595f55de7568215d1a08bcbe090ab81dfb03ec80c705c2 | MIT |
| src/core/agents.ts | 19025e7d09516f7f1b2725e085fcfc8b55c227e0 | bf6566e7cffb1362b07a96cd67ad5a3c62c22a7103d675374929b570a6f5b293 | MIT |
| src/core/compaction.ts | c717ad7c2911cc49b1aa51effeba5ba0ee048595 | 5b20874c68ae7c8a7d5ee3dce9ebee8686ddaf694e80e74a9e6300900110783a | MIT |
| src/core/contextDocuments.ts | 9d0a418d918172963407c7d7b9e32cb74d0ed927 | 937371ddc4f537a73c78d57b45ad258ad6b4a39e14bd2312b40c34276fb1f950 | MIT |
| src/core/contextInspector.ts | 5cde1f606d5d4c8fc38498788265be97b47365bc | faa18d2ae71c92d271a2bd9c4cadf63b91c5ff856e606b90a731c619b1bac89d | MIT |
| src/core/crossReview.ts | abbbd823595d4a5de1fe54e70fce2ac6aa004afa | ab8d46431d6d75b4b84d6a4d988d80cef889802a5d5f02337845672650e49f79 | MIT |
| src/core/diagnostics.ts | f61003951c05bf1e11d15358223e10b992891441 | 11b7cdeb106fdf5455d749f85c5e77c75dbcce7a4f7a7cce4df3a042c72b5b2b | MIT |
| src/core/gate.ts | 24e990defd4ed1c60fb08ce993d60587bcd5a482 | ba2f41c4e07a36e19272d3451dde1ee444f8912041cba9a8167c048340a4469c | MIT |
| src/core/hooks.ts | 5ff1a7cc5ea4db2c7bad6b358bded175eb1fd8f3 | 03f43587413ebcebf68dc76bdbd3c97c189fb14936ce6770c95fdc5d4c99e19d | MIT |
| src/core/journal.ts | 2b2e3ff2784e133361bc1aa986566ed6d5033f31 | f69058874a4aeb69bb19e02d68519139b2b26230899f9e5b7c36d7af610c6a71 | MIT |
| src/core/library.ts | 4c33fcde9cb85d73e70220cca08c3a6f57a8d9b0 | cc17c51add7f2b39daf73237bb7d005d3a1c1f29b1658d978ce1af013a239c98 | MIT |
| src/core/lsp.ts | a6720349ef135a5e34975c84b292fcc36ac666c1 | 98db7fbe76e320f8b216596f175cafc1a82b897c75637a3c6b81637648a79dea | MIT |
| src/core/messageBudget.ts | 262a2e71fbe733930d14442fd20e66fcad4ca225 | 6ff6178060d9f5e9b59f13077cccb9986958488baff723c1b3a69cf2966b491d | MIT |
| src/core/modelRouting.ts | 71bed8c4e74d294899a751c747a4328cf3ec780b | 19d2175161c9fca7602c973996c508558c50abc529f09dcf0e8f11c636b75b10 | MIT |
| src/core/nodeHost.ts | 055cc66583fad95329884a10d963a36b478bf127 | a7552688a0dce3ab9808722da88064c14ae566ac37d9572f78071acbe5d6c492 | MIT |
| src/core/permissions.ts | 8a607e84fd74c1071eef10743cc1a060ca9d175b | 0c4a6fc9e4672fdbf29acb56ae565e294be6b079cc2b929225e1f7e41de1a0a1 | MIT |
| src/core/platform.ts | 9146e43da4497edaf97578731d873a58a8742c45 | cefa85ecc7e9e4a727e5c84abf3b56e353ec525b8dc0eed6120cb298a0cdf519 | MIT |
| src/core/runner.ts | 4330a18e384ca0a97bb3d7f1899c8de276864e8c | 2399b4e51c6cf9e8219eb56f304464092ceb0ab6335ac26505dd4fb4d2e583d9 | MIT |
| src/core/settings.ts | 5c0b16c7078189fbba8f98136965131a51a9c85c | f72411e58bec9dc724fc00a84999625f35b9fba37cbd4689c0e5bcb89c44d608 | MIT |
| src/core/skillSources.ts | 06aa9d93630f35940c86bdcd91f79da22c1adebd | 72cf2f1d0b49e3d3fa38fad8c63c4114d1e99b1a6fc0821ddb10ff44df8d9c8c | MIT |
| src/core/types.ts | fdbc523d547137d5078f11b05704e959eaa01998 | a1f5e046ca986f2770ae24c8119721b952bc272c0176712b4a3778fa67ec0f98 | MIT |
| src/core/verification.ts | 20a31d6b6f41582da65f21ae22dd87f6d8903e1d | 2143aacbc61f04d4cbbed705efd1272b7cbd522169ee90bc58deefb688ee1cf2 | MIT |
| src/core/winCore.ts | 8ee58ab112bbe1a31141dc6afed83108cc4aa206 | ea0e32e31667428328833e78cef8564dd9a31dc721a4c2179a4bd9b8b4111012 | MIT |
| src/core/winFs.ts | 7ddca6fa050732e626b3edc12730b95a78db8549 | 6b59fdb9642d96ce33635aed561c04e454dca367012c2b0e5121bdfb41269f53 | MIT |
| src/core/winSpawn.ts | e6acef1813742f42a9a3102137c3f01bd11b6b28 | 0885f76aa292639a7f0d0103c83c9e775b839615dcbc1a0679f7227c867a110b | MIT |
| src/core/worktree.ts | ac74b70d8c4e16784901a36633edb85aef496a10 | bfaf5eddb86f4812e2923d5da47d67b409b847373be8dbf45bf01652debc0a28 | MIT |

---

# Происхождение адаптированных файлов Волны 1 (`STEP-014`, `STEP-026`, `STEP-015`)

Исходный репозиторий: `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, лицензия MIT).
Copyright (c) 2026 yuki-20. Copyright (c) 2026 MRX7999 (Kilo Edition changes).

| Назначение в PerKilo (`app/`) | Источник (`src/...`) | Примечание по адаптации |
|---|---|---|
| `packages/accounts/src/account-manager.mjs` | `src/storage/accountManager.ts`, `src/agent/controller.ts:1827-1854` | Замена `Memento`/`SecretStorage` на `AccountMetaStore` + `KeychainSecretStore`/`SessionLease`, отзыв активных запросов без replay |
| `packages/accounts/src/rotation-engine.mjs` | `src/api/rotationEngine.ts` | Перенос скользящего окна RPM, jitter-backoff, round-robin/least-used/failover-only поверх безопасных DTO |
| `packages/accounts/src/capabilities.mjs` | `src/api/capabilityFetcher.ts:197-295` | `accountCanSatisfyRequirement`, `planSatisfiesRequirement`, `getQuotaItem`, `markModelUnavailable`, маскирование e-mail |
| `packages/accounts/src/login-flows.mjs`, `apps/desktop/src/main/isolated-login.mjs` | `src/providers/loginProvider.ts` | Только `manual_entry` и `isolated_session` (in-memory partition Electron); чтение браузерных профилей запрещено |
| `packages/accounts/src/legacy-import.mjs` | `src/migration/legacyImport.ts` | Перенос на явный выбор `.json` файла, `previewLegacyImport` (SHA-256) + `runLegacyImport` с `confirmed: true` |
| `packages/models/catalog/data/bundledModelsConfig.json(.sha256)` | `src/api/bundledModelsConfig.json(.sha256)` | Побайтовая копия bundled snapshot (`2026-11-27`, SHA-256 `a2e147bd...`) |
| `packages/models/catalog/src/config-normalizer.mjs` | `src/api/modelsConfigFetcher.ts` | Нормализация payload + лимиты на число и длину полей |
| `packages/models/catalog/src/catalog-builder.mjs`, `model-catalog.mjs` | `src/api/modelCatalog.ts` | Неизменяемый `ModelCatalog`, строгое разрешение без молчаливой подмены неизвестных моделей |
| `packages/models/catalog/src/remote-updater.mjs` | `src/api/remoteCatalogUpdater.ts` | Атомарный кэш `0600`, проверка SHA-256, защита от отката по `snapshot_date`, карантин битого кэша |
| `packages/models/selection/src/compute-modes.mjs`, `selection.mjs` | `src/api/modelCatalog.ts`, `src/agent/controller.ts:1688-1715` | Выбор модели, `thinking`, трёхсостоянийный `webSearch: true \| false \| null`, 9 `COMPUTE_MODES` и `resolveComputeRoute` |
| `packages/models/routing/src/model-routing.mjs` | `src/core/modelRouting.ts`, `src/agent/controller.ts:1716-1740` | Пресеты, 9 ролей, наследование, `resetModelRoutingRoles` без скрытого выключения `enabled` |
| `packages/models/routing/src/fallback-trace.mjs` | `src/agent/transport.ts:268-305,620-628` | Политика `stopOnFallback`, запрет replay при side effects, прозрачная трассировка |
| `packages/models/routing/src/cross-review.mjs` | `src/core/crossReview.ts` | Кросс-семейный ревьювер, парсинг вердиктов, обработка `AbortSignal` и сбоев без скрытых вызовов |

---

# Происхождение адаптированных файлов Волны 2 (`STEP-016`, `STEP-017`, `STEP-018`)

Исходный репозиторий: `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, лицензия MIT).
Copyright (c) 2026 yuki-20. Copyright (c) 2026 MRX7999 (Kilo Edition changes).

| Назначение в PerKilo (`app/`) | Источник (`src/...`) | Примечание по адаптации |
|---|---|---|
| `packages/documents/src/document-service.mjs` | `src/agent/controller.ts:1872-1891`, `src/agent/task.ts:2280-2301` | Замена `vscode.workspace` / `TextDocument` на `DocumentService` поверх `FileBroker` и единого `DocumentStore` |
| `apps/desktop/src/renderer/editor/cm-stage.js` | Новый desktop-компонент (ADR-0005) | CodeMirror 6 в `ShadowRoot` (`adoptedStyleSheets` + внешний `codemirror-obsidian.css`), без `unsafe-eval` и inline `style="..."` |
| `packages/editor-actions/src/insert-code.mjs` | `src/agent/tools.ts:506-564`, `src/agent/diffEngine.ts:210-335` | Прямой перенос `replaceExistingFunctionOnInsert`, `extractSingleFunctionHeader`, `parseFunctionHeaderLine`, `findFunctionBlockEnd` |
| `packages/editor-actions/src/inline-quick-edit.mjs` | `src/agent/inlineQuickEdit.ts` | Адаптация `buildQuickEditPrompt`, `extractStreamingQuickEditCode`, `QuickEditStreamAssembler` и `QuickEditCoordinator` с привязкой к версии документа и `@perkilo/models-routing` |
| `packages/editor-actions/src/editor-commands.mjs` | `src/agent/controller.ts:1540-1615, 2047-2074` | Адаптация `explainCode`, `fixCode`, `improveCode`, `askAboutSelection`, `askAboutFile`, `addToContext`, `generateCommitMessage` (без `git commit`/`push`) |
| `packages/language-services/src/lsp-config.mjs` | `src/core/lsp.ts:1-210` | Перенос `loadLspConfigs` с жёсткой проверкой `WorkspaceTrust`, `lspUriKey`, `fileUriToPath`, матрица доступности серверов |
| `packages/language-services/src/lsp-client.mjs` | `src/core/lsp.ts:215-520` | JSON-RPC `Content-Length` stdio-клиент с поддержкой `dirty`-буферов, `AbortSignal`, таймаутов и очистки процессов |
| `packages/language-services/src/lsp-manager.mjs`, `packages/agent/src/agent-host.mjs` | `src/core/lsp.ts`, `src/agent/task.ts:2303-2321` | `LspManager` с контролем версий (stale guard) и интеграция `BrokerAgentHost.getDiagnostics` / `writeFileAndDiagnose` |


---

# Происхождение адаптированных файлов Волны 3 (`STEP-019`, `STEP-020`, `STEP-023`, `STEP-024`)

Исходный репозиторий: `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, лицензия MIT).
Copyright (c) 2026 yuki-20. Copyright (c) 2026 MRX7999 (Kilo Edition changes).

| Назначение в PerKilo (`app/`) | Источник (`src/...`) | Примечание по адаптации |
|---|---|---|
| `packages/context/src/mentions.mjs`, `instructions.mjs`, `enhance-prompt.mjs` | `src/core/contextDocuments.ts`, `src/agent/controller.ts:1625-1675,1856-1871` | Поддержка `@mentions` (пробелы/Unicode) через `DocumentService`/`FileBroker`, untrusted-маркировка инструкций без прав/Full Auto, `enhancePrompt` с `AbortSignal` |
| `packages/context/src/repo-map.mjs` | `src/agent/repoMap.ts` | Ранжирование по активным/открытым/изменённым файлам, защита от `isBroadScanRoot` |

---

# Происхождение адаптированных файлов Волны 4 (`STEP-027`)

Исходный репозиторий: `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, лицензия MIT).
Copyright (c) 2026 yuki-20. Copyright (c) 2026 MRX7999 (Kilo Edition changes).

| Назначение в PerKilo (`app/`) | Источник (`src/...`) | Примечание по адаптации |
|---|---|---|
| `packages/project-space/src/selection.mjs` | `src/agent/projectSync.ts:1-345` | Перенос `isSecretUploadPath`, `hashWorkspaceRoot`, `resolveWorkspaceUploadRelative`, `collectWorkspaceCodeFiles` (`prepareProjectSelectionPlan`) с интеграцией `@perkilo/policy`, `@perkilo/documents` (`dirty`-буферы), `.perkiloignore`, `lstat`/`realpath` symlink-защиты и `containsSecretLeak` |
| `packages/project-space/src/state-store.mjs` | `src/agent/projectSync.ts:130-165` | Перенос `loadProjectSyncState`, `saveProjectSyncState`, `clearProjectSyncState` поверх `atomicWriteFileSync` (`0600`), санитизации секретов, учёта `unknownOutcome` и явного `ProjectResetResult` |
| `packages/project-space/src/project-client.mjs` | `src/api/projectClient.ts` | Перенос `PerplexityProjectClient`, `isSubscribedPlan`, `guessContentType`, `buildMultipartBody`, `sanitizeUploadFilename` с одноразовой арендой секретов (`SessionLease`), `AbortSignal`/timeout, частичным прогрессом и изоляцией S3 от Perplexity cookies |
| `packages/project-space/src/project-sync.mjs`, `service.mjs` | `src/agent/projectSync.ts:350-477`, `src/agent/controller.ts:917-990,2011-2045` | Перенос `syncWorkspaceToProject`, `formatProjectFilesNote` и `ProjectSpaceService` с обязательным `consent`, запретом обхода через `force`, запретом скрытой смены аккаунта и блокировкой повтора при `unknownOutcome` |
| `packages/context/src/compaction.mjs`, `inspector.mjs` | `src/core/compaction.ts`, `src/core/contextInspector.ts` | Compaction на границах `tool-call`/`tool-result` без повтора команд, `ContextInspectorState` с редактированием секретов |
| `packages/history/src/history-manager.mjs`, `diagnostics-bundle.mjs` | `src/core/diagnostics.ts`, `src/agent/controller.ts:1770-1810,1902-1909,2081-2127` | Поиск, удаление активных задач, подтверждённая очистка, раздельный `exportTask` и allowlisted `buildDiagnosticBundle` |
| `packages/recovery/src/checkpoint-manager.mjs`, `rewind-service.mjs` | `src/agent/task.ts:2250-2347` | Атомарные checkpoints, preview конфликтов `dirty`/disk, `executeRewind` через `FileBroker` + синхронизация `DocumentService` |
| `packages/orchestration/src/modes.mjs`, `orchestrator.mjs` | `src/agent/modes.ts`, `src/agent/task.ts:118-137` | 6 режимов с серверными ограничениями, `TaskOrchestrator` поверх `TaskCoordinator`, `clampChildPolicy`, каскадная отмена, `updateTodoList` |
| `packages/hooks/src/hook-engine.mjs` | `src/core/hooks.ts`, `src/core/gate.ts:78-125` | `HookEngine` с `WorkspaceTrust`, `ProcessBroker`, `applyCoreGateHook` (защита обязательных `ask`), журнал с редактированием секретов |
| `packages/worktrees/src/worktree-manager.mjs` | `src/core/worktree.ts`, `src/agent/controller.ts:1935-2009` | Изолированные Git worktrees с маркером владения, `enforceToolBoundary` (`git -C`), `Apply` / `Discard` через `FileBroker` без auto-commit/push |

---

# Происхождение адаптированных файлов Волны 4 (`STEP-021`)

Исходный репозиторий: `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, лицензия MIT).
Copyright (c) 2026 yuki-20. Copyright (c) 2026 MRX7999 (Kilo Edition changes).

| Назначение в PerKilo (`app/`) | Источник (`src/...`) | Примечание по адаптации |
|---|---|---|
| `packages/library/src/frontmatter.mjs` | `src/core/agents.ts:36-96`, `src/core/library.ts:380-405` | Прямой перенос `parseFrontmatter`, `splitToolList`, `normalizeName`, `yamlValue` |
| `packages/library/src/catalog.mjs` | `src/core/library.ts:52-415` | Перенос `AGENT_PRESETS`, `SKILL_PRESETS`, `BUILTIN_TASK_PRESETS`, `renderAgentMarkdown`, `renderSkillMarkdown` |
| `packages/library/src/loader.mjs` | `src/core/agents.ts:98-254` | Загрузка `agents`, `skills`, `memory` и `formatSessionContext` с проверкой `realpathSync`/`isInsideWorkspace` и маркировкой `untrusted: true, grantsPermissions: false, enablesFullAuto: false` |
| `packages/library/src/presets.mjs` | `src/core/library.ts:520-605` | Управление `taskPresets` с `atomicWriteFileSync`, `hasSecretFieldName`, `scrubDeep`, `redactSecrets` |
| `packages/library/src/library-service.mjs` | `src/core/library.ts`, `src/agent/controller.ts:1631-1668,2379-2620` | Замена VS Code API на `LibraryService` (`refreshLibrary`, `createLibraryItem`, `openLibraryFile`, `removeLibraryItem`, `installPreset`, `installBundle` с частичными сбоями, `runPreset`, `saveTaskPreset`, `deleteTaskPreset`) |
| `packages/skill-installation/src/ssrf.mjs` | `src/agent/ssrf.ts` | Перенос `validateSafeFetchUrl`, `classifyBlockedIp`, `isBlockedHostname`, `SsrfBlockedError` |
| `packages/skill-installation/src/sources.mjs`, `http-fetch.mjs`, `archive.mjs`, `search.mjs` | `src/core/skillSources.ts:1-665` | Перенос парсинга источников (с запретом `http://`), SSRF-безопасного `createSafeSkillFetch`, `readZip` (лимиты и traversal-защита) и `searchSkills` |
| `packages/skill-installation/src/scanner.mjs` | `src/core/skillSources.ts:666-745` | Статический сканер с `createUncheckedScanReport` (`unchecked !== clean`) и блокировкой попыток включить `Full Auto` текстом навыка |
| `packages/skill-installation/src/installer.mjs` | `src/core/skillSources.ts:746-993`, `src/agent/task.ts:2515-2685` | Staging + проверка + атомарное применение для обоих путей (`prepareSkillInstall`/`commitSkillInstall` и `SkillInstallSession` с ограничениями `Full Auto`), `skills-lock.json`, `verifyInstalledSkills`, `checkSkillUpdates` |


---

# Происхождение адаптированных файлов Волны 4 (`STEP-022`)

Исходный репозиторий: `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, лицензия MIT).
Copyright (c) 2026 yuki-20. Copyright (c) 2026 MRX7999 (Kilo Edition changes).

| Назначение в PerKilo (`app/`) | Источник (`src/...`) | Примечание по адаптации |
|---|---|---|
| `packages/mcp/src/config.mjs` | `src/core/mcp.ts:1-470` | Загрузка 5 слоёв конфигурации (`~/.claude.json`, `~/.claude/.mcp.json`, `~/.perplexicode/mcp.json`, `.mcp.json`, `.mcp.local.json`, `--mcp-config`), версионирование, атомарная запись (`@perkilo/storage`), безопасные DTO (`toSafeServerConfigDto`) без секретных `env`/`headers` |
| `packages/mcp/src/credentials.mjs` | `src/core/mcpCredentials.ts` | Адаптация `McpCredentialStore` поверх `@perkilo/secrets` (`KeychainSecretStore` / `SessionLease`) вместо VS Code `SecretStorage`, fail-closed без plaintext fallback |
| `packages/mcp/src/oauth.mjs` | `src/core/mcpOAuth.ts` | Перенос PKCE (`S256`), RFC 9728 / RFC 8414 discovery, loopback `127.0.0.1` callback, `KeychainMcpOAuthStore` поверх `KeychainSecretStore` (без plaintext fallback), изоляция logout по `(serverName, serverUrl)` |
| `packages/mcp/src/transports.mjs` | `src/core/mcp.ts:471-1010` | `StdioMcpConnection` (`detached` + `killProcessGroup` из `@perkilo/host-processes`), `HttpMcpConnection` (Streamable HTTP + legacy GET SSE endpoint handshake), лимиты размера, `AbortSignal`, таймауты, санитизация ошибок (`redactSecrets`) |
| `packages/mcp/src/catalog.mjs` | `src/core/mcpCatalog.ts` | Перенос `MCP_CATALOG`, `buildMcpCatalogConfig` (запрет сырых секретов, только `${KEY}`), `installMcpCatalogEntry` без запуска сервера и без выдачи прав |
| `packages/mcp/src/registry.mjs` | `src/core/mcp.ts:1011-1526` | `McpRegistry` с `WorkspaceTrust`, проверкой `@perkilo/policy` (`evaluateBrokerPolicy`), пагинацией `nextCursor`, `disconnect`/`reconnect`/`switchProject`/`removeServer`, `createMcpAdapter` (`@perkilo/agent/src/contracts.mjs`) |



---

# Происхождение адаптированных файлов Волны 4 (`STEP-025`)

Исходный репозиторий: `research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/` (SHA `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`, лицензия MIT).
Copyright (c) 2026 yuki-20. Copyright (c) 2026 MRX7999 (Kilo Edition changes).

| Назначение в PerKilo (`app/`) | Источник (`src/...`) | Примечание по адаптации |
|---|---|---|
| `packages/remote/src/validation.mjs` | `src/core/remoteCore.ts:1-90` | Перенос `assertNoSessionSecretsOnWire` (усилена `containsSecretLeak` из `@perkilo/protocol`), `verifyBearerTokenConstantTime`, `generateServeToken`; добавлены `validateRemoteEndpoint` (запрет не-loopback `ws://`) и `isProtocolVersionCompatible` |
| `packages/remote/src/ws-codec.mjs` | `src/core/remoteCore.ts:95-248` | Прямой перенос `encodeWsFrame` и `WsStreamAdapter` (чистый Node RFC 6455) с ограничением `DEFAULT_MAX_REMOTE_MESSAGE_BYTES = 8 MiB` |
| `packages/remote/src/rpc-peer.mjs` | `src/core/remoteCore.ts:255-405` | Адаптация `BidirectionalRpcPeer` с `requestTimeoutMs`, лимитом размера, дедупликацией и учётом поздних/дублированных ответов |
| `packages/remote/src/credentials.mjs` | `src/agent/controller.ts:242-278` | Замена VS Code `SecretStorage` на `RemoteCredentialsStore` поверх `@perkilo/secrets` (`KeychainSecretStore` / `SessionLease`, fail-closed) |
| `packages/remote/src/approvals.mjs` | Новый модуль поверх `@perkilo/protocol` | `RemoteApprovalManager` на базе `ApprovalRegistry` с привязкой к `(nodeId, connectionId, endpoint, canonicalProjectRoot, sessionId, operation, argsHash)` и инвалидацией при смене узла/проекта/соединения |
| `packages/remote/src/server.mjs` | `src/core/remoteCore.ts:415-880` | Адаптация `startRemoteCoreServer` (Unix socket `0600` + `ws`/`wss`), `resolveWorkspacePath`/`resolveRealPathSafe` (`@perkilo/policy`), `killProcessGroup` (`@perkilo/host-processes`), `nodeId`/`protocolVersion`/`capabilities`, запрет выдачи прав из проекта |
| `packages/remote/src/client.mjs` | `src/core/remoteCore.ts:885-1252` | Адаптация `RemoteCoreClient` и `RemoteAgentHost` + новый `RemoteConnectionManager` с проверкой `nodeId`/доверия/версии, отслеживанием `unknown` исходов при разрыве/таймауте/неподтверждённом `cancel`, запретом автоматического replay при `reconnect` |
