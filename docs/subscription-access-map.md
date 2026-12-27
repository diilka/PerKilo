# STEP-002 — карта подписочного доступа

Дата: 23.12.2026. Итог полного gate: BLOCKED.
Исходный SHA: `1b49712ab6f8da98ce8726dfeb28ee208f7d77ee`.
Карта статическая: исходные модули не импортировались и не выполнялись.
Номера строк относятся к исследуемой копии, а не к изменённому vendor STEP-001.

## Область и источники

Основание: [AGENT-PLAN, строки 55–71](../../research/perkilo-2026-12-22/AGENT-PLAN.md#L55),
[PARITY-MATRIX, строки 13–16](../../research/perkilo-2026-12-22/PARITY-MATRIX.md#L13),
[RESEARCH, строки 97–102](../../research/perkilo-2026-12-22/RESEARCH.md#L97).
MIT не подтверждает допустимость взаимодействия с внешним сервисом.
Согласование локальной работы не разрешает live-запросы и использование аккаунта.
Пользовательские профили, cookies, Keychain и аккаунтные файлы не читались.
cookieReader — непрозрачная BLOCKED-граница: код не исследовался, не переносился и не запускался.
Anti-detection не исследуется и не переносится.

## Карта вызовов

1. Extension создаёт LoginProvider и PerplexityTransport: `src/extension.ts:58,63`.
2. Команда `perplexicodeKilo.addAccount` вызывает `loginProvider.login()`, затем
   `AccountManager.addAccount`; после добавления вызывает обновление capabilities и моделей:
   [extension.ts:156–177](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/extension.ts#L156).
3. LoginProvider выбирает import/auto/manual; отмена возвращает null:
   [loginProvider.ts:18–65](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/providers/loginProvider.ts#L18).
4. AccountManager получает Memento/SecretStorage через constructor; initialize загружает
   метаданные и секреты, addAccount сохраняет их раздельно, updateTokens обновляет сессию:
   [accountManager.ts:19–52,59–109,170–192](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/storage/accountManager.ts#L19).
   addAccount при отсутствующем CSRF сам вызывает сеть; наличие записи не доказывает авторизацию.
5. AgentTask вызывает CompletionProvider.complete с prompt, моделью, режимами, signal
   и callbacks; интерфейс структурный, явное implements не требуется:
   [task.ts:83–85,1179–1202](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/agent/task.ts#L1179).
6. PerplexityTransport.complete получает аккаунты, вычисляет route, использует RotationEngine
   для thread-account, выбора аккаунта и ожидания RPM; при отсутствии аккаунта возможен fallback:
   [transport.ts:208–319](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/agent/transport.ts#L208).
7. ClientFactory по умолчанию создаёт PerplexityWebClient из sessionToken/csrfToken/fullCookies.
   `_stream` вызывает streamQuery; onChunk накапливает text, onDone завершает результат,
   onError отклоняет promise; abort запроса вызывает controller.abort:
   [transport.ts:215–216,452–515](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/agent/transport.ts#L452).
8. PerplexityWebClient.streamQuery создаёт AbortController и запускает `_doRequest`:
   [perplexityClient.ts:54–76](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/api/perplexityClient.ts#L54).
   Сетевой stream и фактическая отмена не проверены.
9. Результат возвращается в AgentTask; callbacks обновляют сообщения/banner/account,
   итог обновляет thread и request_end:
   [task.ts:1192–1253](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/agent/task.ts#L1192).
   Это направление ответа, а не вызов AgentTask из сетевого клиента.

Альтернативный bootstrap `createPerplexityBackend` использует cliStores, AccountManager,
RotationEngine, CapabilityFetcher и ModelFetcher; при refreshCapabilities может обращаться
к сети и логировать error.message:
[core/perplexity.ts:1–36](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/core/perplexity.ts#L1).
Этот bootstrap не запускался: он обращается к существующему CLI-хранилищу.

## Способы входа и источники сессии

Все статусы ниже относятся к реальному входу, не к synthetic fixtures.

| Способ | Точка входа и зависимости | Источник данных без значений | Адаптируемость и ограничения | Статус |
|---|---|---|---|---|
| Import from Browser | LoginProvider.login → `_importFromBrowser`, loginProvider.ts:18–47,71–163; vscode и ChromeCookieReader | Существующий профиль браузера | Непрозрачная граница; не открывать профиль и не исследовать обход защиты. Наличие fallback UI не разрешает альтернативный обход | BLOCKED |
| Auto Login | loginProvider.ts:48–59,168; `_autoLogin`; объявление puppeteer-core на строке 169; верхнеуровневый detectBrowserExecutable, строки 1–3,435–436 | Браузерная сессия входа | Исходный комментарий строк 6–13 обозначает stealth/anti-detection. Реализация не исследуется и не переносится; безопасный разрешённый вариант не доказан | BLOCKED |
| Manual Paste | `_manualLogin`, loginProvider.ts:372–429; vscode UI/openExternal | Введённая пользователем строка session/cookies | Функция разбора переносима как текстовая логика, но это не разрешение на web-доступ. В исходном showInputBox не задан password; CSRF может стать placeholder. AccountManager.addAccount затем способен вызвать сеть | Требует live и подтверждения допустимости; не выполнялся |
| CLI manual/env/stdin | cmdLogin, cli/index.ts:2025–2058; parseCookieInput, core/nodeStores.ts:117–145 | Явный ввод, stdin или PPLX_COOKIE; parser также принимает Netscape-формат текста | Env не читать автоматически. CLI сохраняет данные через plaintext FileSecretStorage; как готовый live-путь неприемлем | BLOCKED для текущей процедуры |
| CLI browser | cmdLogin, cli/index.ts:2031–2037 → browserLogin; cli/browserLogin.ts:1–30 | Результат отдельного браузерного входа | При дополнительном статическом чтении 23.12.2026 обнаружены постоянный профиль в пользовательском perplexicodeHome, puppeteer-core и настройки подавления признаков автоматизации. Дальнейшая anti-detection-часть не исследуется; функция не запускается. Общий CLI storage небезопасен для реальных секретов | BLOCKED; только ограниченное статическое чтение |
| Share Accounts with CLI | extension.ts:180–205 → cliStores → AccountManager.importAccount | Уже сохранённые extension-аккаунты | Не новый способ авторизации; копирование реальных секретов в plaintext запрещено | BLOCKED |
| Legacy migration | extension.ts:132–154; AccountManager.importAccount, accountManager.ts:116–153 | Мост старого расширения; детали не проверены | Не новый вход; мост и его транзитивные зависимости не исследованы, реальные данные не читать | NOT CHECKED |
| Повторный вход | LoginProvider.login; AccountManager.updateTokens, accountManager.ts:170–192 | Новые явно предоставленные session-данные | Сохранение токена не доказывает валидность и завершённый повторный вход | Требует live; NOT CHECKED |

Ссылки на дополнительные исходники:
[CLI cmdLogin](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/cli/index.ts#L2025),
[nodeStores](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/core/nodeStores.ts#L75),
[shareAccountsWithCli](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/extension.ts#L180).

## Прямые импорты и транзитивные границы

Это статический перечень прямых зависимостей ключевых модулей, не фактический bundle graph.
Обычный TypeScript import не равен доказанной runtime-загрузке: используемые только в типах
имена могут исчезнуть при emit. Сборка реального подписочного backend здесь не выполнялась.
Динамические зависимости непрочитанных частей не считаются полностью перечисленными.

| Модуль / строки | Value/runtime-кандидаты | Типовые ссылки / ограничения |
|---|---|---|
| providers/loginProvider.ts:1–3 | vscode, cookieReader, winBrowser | puppeteer-core объявлен внутри `_autoLogin`:169; полный внутренний граф метода исключён |
| storage/accountManager.ts:1–3,266–267 | PerplexityWebClient импортирован; `require('https')` внутри `_fetchCsrfToken` | vscode используется в показанном коде как типы Memento/SecretStorage; AccountSession/AccountMeta — типы. Сохранение неиспользуемого импорта клиента и vscode зависит от emit |
| agent/transport.ts:1–27 | cookieReader; capabilityFetcher; modelCatalog; perplexityClient; rotationEngine; toolParser | api/types и AccountManager используются в сигнатурах; отсутствие runtime AccountManager требует проверки emit |
| api/perplexityClient.ts:1–9 | https, string_decoder, tls; modelCatalog | api/types — сигнатуры; tls.SecureVersion — типовая ссылка; фактическое сохранение tls зависит от emit |
| api/rotationEngine.ts:1–2 | capabilityFetcher.accountCanSatisfyRequirement | api/types — типы |
| api/capabilityFetcher.ts:1–12 | https, ModelsConfigFetcher | api/types — типы; дальнейшие сетевые вызовы и зависимости составная граница |
| api/modelCatalog.ts:1–10 | modelsConfigFetcher.normalizeModelsConfigPayload; bundledModelsConfig.json | api/types — типы |
| api/modelFetcher.ts:1–10 | modelCatalog функции; capabilityFetcher.planSatisfiesRequirement | AccountPlan/AccountSession/ModelInfo — типы |
| api/modelsConfigFetcher.ts:1–14 | fs, https, os, path, winBrowser | api/types — типы; winBrowser не раскрыт и не запущен |
| api/types.ts; agent/toolParser.ts | В статическом сканировании верхнеуровневых import-деклараций нет | Это не самостоятельное доказательство отсутствия всех require/import() |
| core/perplexity.ts:1–7 | transport, capabilityFetcher, modelCatalog, modelFetcher, rotationEngine, accountManager, nodeStores | Bootstrap не запускать без отдельной безопасной границы |
| core/nodeStores.ts:1–4 | fs, path, journal, winCore | Дальнейшие journal/winCore imports не раскрыты |
| agent/task.ts:1–81 | fs/path; diffEngine; modes; prompts; toolParser; tools; shellParser; repoMap; projectSync; core/modelRouting; transport; modelCatalog; rotationEngine; core/compaction; contextInspector; messageBudget; contextDocuments; crossReview; diagnostics; permissions; skillSources; library; settings; worktree; core/types | Смешанные imports содержат типы; явные import type: api/types:52, core/types:67; agent/types:69–81 — типовые ссылки. Подграф ядра составной, не пересобирался |

Исходные заголовки:
[transport](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/agent/transport.ts#L1),
[task](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/agent/task.ts#L1),
[modelsConfigFetcher](../../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/src/api/modelsConfigFetcher.ts#L1).
Наличие ClientFactory не устраняет верхнеуровневую связь transport с cookieReader.
Безопасность DI-границы upstream не доказана; vscode shim не добавлялся.

## Риски, блокирующие запуск исходного backend

- Browser refresh: `_nextAttempt` вызывает `_tryAutoRefresh` при expired,
  transport.ts:576–584; определение `_tryAutoRefresh` начинается на строке 696.
  Тело метода не исследовано в этой карте. С учётом импорта cookieReader и неподтверждённой
  безопасной границы refresh считается запрещённым к выполнению, а не проверенным безопасным путём.
- Retry: reset follow-up, повторы пустого/оборванного ответа, backoff и изменение sources
  находятся в transport.ts:536–573. При пустых sources код может включить web.
- Account failover: transport.ts:598–616; смена account возможна до проверки stopOnFallback.
- Model/compute/request-mode fallback: transport.ts:267–314,629–688.
  stopOnFallback не является общим запретом retry, refresh, sources change или account failover.
- Нижний клиент: perplexityClient.ts:16 объявляет MAX_RETRIES=2; transport.ts:692
  указывает на внутренние retry сетевых ошибок/5xx. Точная реализация нижних повторов здесь не проверена.
- Raw errors: transport.ts:441–445 переносит error.message в TransportError;
  строки 619–624 включают его в fallback-ошибку. core/perplexity.ts:31–32 логирует error.message.
  Это потенциальный канал чувствительных данных, а не доказанная фактическая утечка.
- Plaintext storage: nodeStores.ts:27–30,75–113 сериализует секреты в JSON.
  Файловые права 0600 не заменяют защищённое хранилище; реальный CLI bootstrap не запускался.
- Дополнительная сеть: accountManager.ts:69–77,266–309 автоматически получает CSRF;
  capabilityFetcher.ts:39–48 начинает параллельные запросы. Нельзя согласовать только один stream URL
  и считать весь этот транзитивный сетевой путь разрешённым.

## Отношение к локальному harness и STEP-001

[Harness README](../spikes/subscription-access/README.md) и
[результаты](../spikes/subscription-access/artifacts/RESULTS.md)
описывают новый synthetic contract provider, не upstream transport.
30 fixture-тестов проходят; это не доказывает реальный вход, сетевой stream,
tool-result цикл с этим провайдером или live cancel.
Его runtime-import ограничен node:util; build — ESM copy, не TypeScript bundle.
Контракт fixture-транспорта отличается от StreamingClient и явно не заявляет совместимости.
CoreSession не заменён новым циклом и не интегрирован с этим адаптером в данном harness.

[STEP-001](reports/STEP-001.md#L9) подтверждает локально исправленную версию task.ts,
а не неизменённый upstream. Правка поздних callbacks должна сохраняться.
Защищённые task.ts и core.cjs сверены существующим verify spike.

## Допустимость и результат

Актуальное разрешение сервиса на обязательный сценарий не подтверждено.
В восстановленном контексте указан HTTP 403 официальной страницы условий 23.12.2026;
в этой карте запрос не повторялся и первичный протокол HTTP не приведён.
Поэтому это только запись о предыдущем наблюдении, не юридическое основание.
Наличие исходников, подписки или согласия владельца аккаунта не закрывает этот вопрос.

Полный STEP-002 BLOCKED: нет подтверждённой допустимости и отдельного live-согласования;
не выполнены реальный подписочный цикл, cancel и повторный вход;
безопасная граница исходного transport не доказана.
Способы входа нельзя объявлять пройденными по результатам synthetic fixtures.
Зависимые этапы не начинать.
