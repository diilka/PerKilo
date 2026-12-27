# STEP-001 — Переносимость реального CoreSession

Дата: 23.12.2026.
Агент: PerplexiCode.
Статус: PASS для локально исправленного прототипа — сборка и все сценарии проходят. Исходная неизменённая версия сохраняет обнаруженный дефект; результат не означает PASS неизменённого upstream.

Актуальный итог приведён ниже, в разделе «Исправление поздних callbacks». Последующие разделы сохранены как хронология предыдущих попыток; их BLOCKED и утверждения о неизменности vendor относятся к состоянию до исправления.

## Исправление поздних callbacks

По указанию владельца «исправляй» выполнена ограниченная функциональная правка vendor/src/agent/task.ts. Исследуемый репозиторий не изменён.

Для каждого запроса захватывается его AbortSignal и вводится флаг requestActive. Callbacks onText, onInfo, onRetry и onAccount игнорируются после отмены либо завершения конкретного запроса. При успешном завершении и в catch флаг сбрасывается. Результат провайдера, вернувшийся после отмены, отбрасывается с удалением временных сообщений. Mock и критерии приёмки не ослаблялись.

Повторные проверки после исправления:
- node --check scripts/worker.mjs и scripts/run.mjs — exit 0.
- npm run build — exit 0; esbuild 0.20.2, 48 входных файлов.
- npm run spike:core — exit 0 в двух последовательных прогонах.
- positive, denied, stream-cancel, command-cancel, crash-approval и crash-command — pass.
- В stream-cancel lateEventsIgnored=true; во всех сценариях проверки единственного terminal outcome, завершения worker и очистки проходят.
- Финальная сверка — exit 0, verificationStatus=pass: проверены 50 файлов; исходные хеши совпадают с provenance; git status исследуемого репозитория пустой; локально отличается только src/agent/task.ts.

Базовый artifacts/provenance.json сохранён без перезаписи исходных хешей. Намеренное отличие зафиксировано отдельно: artifacts/stream-cancel.patch и artifacts/final-verification.json содержат патч и исходный/изменённый SHA-256. Актуальные результаты сценариев находятся в artifacts/scenario-results.json.

Граница результата: исходный критерий побайтово неизменённого vendor больше не выполняется для одного явно учтённого файла. PASS относится к исправленной локальной версии и проверенным сценариям прототипа, а не к неизменённому upstream или готовому desktop-приложению. Отдельных регрессионных сценариев для поздних onInfo/onRetry/onAccount и успешного ответа после отмены не добавлялось; существующий тест непосредственно проверяет поздний onText.

Прежние ограничения сохраняются: после SIGKILL потомков очищает parent; произвольная демонизация и гонки polling не исключены; реальный провайдер, сеть, Electron utility process, чистая машина и отдельные lint/typecheck не проверялись. STEP-002 не начинался.

## Цель и нормативные документы

Проверить реальный CoreSession вне extension host, без замены агентного цикла и без vscode stub.
Нормативные документы: research/perkilo-2026-12-22/AGENT-PLAN.md (2-draft), STEP-001-EXEC-PROMPT.md (версия 1), RESEARCH.md и PARITY-MATRIX.md.
Новый код и документы создаются только в app/. Исследуемая копия доступна только для чтения.

## Согласования и ограничения

В сохранённом контексте переписки владелец явно согласовал начало STEP-001, фазу C с локальной установкой из registry.npmjs.org по описанной процедуре, предел отмены 5 секунд и локальный Node как среду прототипа.
Пустые отметки исходного исполнительного шаблона агентом не изменялись.
Поставляемый runtime остаётся открытым критерием.
STEP-002 и последующие этапы не начинаются.

## Фаза A — исходное состояние

Исходный HEAD: 1b49712ab6f8da98ce8726dfeb28ee208f7d77ee.
Коммиты не выполняются; итоговый SHA пока неприменим.
git status --porcelain исследуемой копии: пустой вывод, exit code 0.

Команды выполнялись из корня workspace:

| Команда | Exit code | Наблюдаемый вывод |
| --- | --- | --- |
| git -C research/perkilo-2026-12-22/repos/PerplexiCode-Kilo rev-parse HEAD | 0 | 1b49712ab6f8da98ce8726dfeb28ee208f7d77ee |
| git -C research/perkilo-2026-12-22/repos/PerplexiCode-Kilo status --porcelain | 0 | пусто |
| node --version | 0 | v24.19.0 |
| npm --version | 0 | 12.2.0 |
| sw_vers | 0 | macOS 26.6.2, build 25G83 |
| /bin/zsh -c 'command -v code' | 1 | пусто |

command -v code подтверждает только отсутствие команды в PATH, а не отсутствие установленного VS Code.
Поиск AGENTS.md вне исследуемых repos/, .git/ и node_modules/ завершился с кодом 0 и пустым выводом.
До начала изменений каталог app/ отсутствовал.

## Исследование графа

CoreSession: src/core/runner.ts, класс CoreSession, интерфейс CoreSessionOptions.
Host по умолчанию: src/core/nodeHost.ts, NodeAgentHost.
Mock должен реализовывать CompletionProvider из src/agent/task.ts.
AgentTask использует runtime-функцию buildRouteSummary из src/agent/transport.ts.
Импорт AccountManager в transport.ts используется как тип параметра конструктора; строка обычного import сама по себе не доказывает runtime-достижимость vscode.
Сохранён artifacts/import-graph.json: TypeScript 5.3.3 AST, включая literal require/import(), и отдельный обход импортов после transpileModule с удалением типов. Это предварительный emitted-граф, не доказательство runtime-загрузки или окончательный граф bundle.
В исходном графе 50 файлов; после удаления типов достижимы 47. Только в исходном графе: agent/types.ts, api/types.ts, storage/accountManager.ts. vscode отсутствует в emittedExternal; обнаружены sql.js и puppeteer-core.
Сборка остановилась до получения metafile. Отсутствие runtime-зависимости от VS Code не считается доказанным.

Попытка обзора импортов через rg завершилась с кодом 127: утилита не установлена.
Дополнительные утилиты не устанавливались; исследование продолжено встроенными read_file/search_files.

## Происхождение и лицензия

Исходник: research/perkilo-2026-12-22/repos/PerplexiCode-Kilo/.
Лицензия MIT.
Copyright (c) 2026 yuki-20.
Copyright (c) 2026 MRX7999 (Kilo Edition changes).
Созданы app/docs/provenance.md и artifacts/provenance.json: путь источника/назначения, Git blob SHA-1, SHA-256, размер и MIT для каждого файла.
Перенесены 49 файлов исходного графа и LICENSE, всего 50 файлов. storage/accountManager.ts не переносился по прямому запрету задания; extension controller не переносился.
Повторная сверка: 50 файлов побайтово совпадают с исходником, mismatches = []. Функциональных правок vendor нет.

## Установка и сборка

Установки пока не выполнялись. Локальная проверка require.resolve не обнаружила typescript и esbuild из корня workspace, каталога прототипа или исследуемого репозитория.

Создан app/spikes/core-portability/package.json с точными devDependencies: esbuild 0.20.2, typescript 5.3.3, @types/node 20.11.30.
Объявлены scripts build, spike:core и clean; соответствующие scripts/*.mjs ещё предстоит создать. Наличие записей в package.json не является доказательством работы.

### Планируемая фаза C — зафиксировано до установки

Cwd относительно workspace: app/spikes/core-portability.
Источник пакетов: [https://registry.npmjs.org/](https://registry.npmjs.org/).
Команда:

```sh
npm install --save-exact --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/ --cache ../../.npm-cache esbuild@0.20.2 typescript@5.3.3 @types/node@20.11.30
```

Ожидаемые побочные эффекты: сетевые GET к npm registry; создание локальных node_modules/ и package-lock.json; возможная нормализация package.json; кэш и журналы npm только в app/.npm-cache/. Lifecycle scripts отключены. Глобальные установки, npm audit, отправка кода проекта, обращения к провайдерам и изменение исследуемого репозитория не разрешаются. node_modules/ и .npm-cache/ не предназначены для коммита; коммиты не выполняются.
Установка esbuild с ignore-scripts требует отдельной проверки запуска локального бинарного пакета; успех установки не считается успехом сборки.
Фактическая установка: exit code 0, «added 5 packages in 5s». Версии подтверждены локальными пакетами: esbuild 0.20.2, typescript 5.3.3, @types/node 20.11.30. npm предложил глобальное обновление; оно не выполнялось.

### Проверки фазы D

Все пути artifacts/ ниже относятся к app/spikes/core-portability/.

| Команда/проверка | Exit code | Результат |
| --- | --- | --- |
| node --check scripts/build.mjs | 0 | синтаксис корректен после исправления искажённого редактором regex |
| node --check scripts/run.mjs | 0 | синтаксис корректен |
| node --check scripts/clean.mjs | 0 | синтаксис корректен |
| npm run build | 1 | Could not resolve "sql.js", vendor/src/api/cookieReader.ts:237:30 |
| npm run spike:core | 1 | BLOCKED, пять сценариев not checked; worker не запускался |
| Повторная сверка HEAD/status/50 файлов | 0 | HEAD прежний, status пустой, несовпадений нет |

Script build использует реальный vendor/src/core/runner.ts как entry point, bundle/platform=node/format=cjs, без external, alias, plugins или vscode shim; настройки записаны в artifacts/build-options.json.
Диагностика: artifacts/build-result.json. Ошибка возникает на require('sql.js') в cookieReader.ts. puppeteer-core также присутствует в предварительном emitted-графе, но отдельной ошибки сборки для него не получено.
Metafile не создан, потому что сборка завершилась ошибкой. Пакет node_modules/vscode отсутствует (проверено), но успешного запуска bundle нет.
Scripts build/spike:core/clean созданы. run.mjs сейчас только честно фиксирует блокировку prerequisites и возвращает 1; это не реализация worker/harness. clean.mjs удаляет только dist; команда clean не запускалась.
Детерминированный mock provider и fork-worker не реализованы после выявления блокера; функциональное ядро не заменялось.
artifacts/scenario-results.json содержит пять not checked, terminalOutcome=null, workerExitCode=null; artifacts/verification.json содержит версии, исходный HEAD/status и сверку файлов.
Итоговый код составной команды проверки равен 0, поскольку её последним шагом была успешная сверка; фактический код вложенного npm run spike:core отдельно сохранён как 1.

## Критерии приёмки

| Критерий | Статус |
| --- | --- |
| Зафиксированный исходный SHA и чистота копии | pass |
| Реальный CoreSession без функциональной переработки | исходники скопированы без правок; запуск not checked |
| Сборка без external vscode и без shim | fail: не разрешён sql.js; зависимости от vscode не доказаны |
| Позитивный stream/tool/approval/tool-result/completion | not checked |
| Отказ approval без файловых побочных эффектов | not checked |
| Отмена stream, поздние события, повторный cancel | not checked |
| Отмена команды вместе с потомками за 5 секунд | not checked |
| SIGKILL worker при approval и при команде | not checked |
| Ровно один terminal outcome в каждом сценарии | not checked |
| Снимки процессов и отсутствие оставшихся потомков | not checked |

## Остаточные риски и решение

Mock provider не доказывает поведение реального Perplexity-провайдера.
child_process.fork с IPC не доказывает совместимость Electron utility process.
Локальный Node не является поставляемым runtime.
Чистая система без VS Code, Node и Xcode CLT не проверялась.
Решение: BLOCKED. Остановка на зависимости sql.js при сборке в рамках трёх согласованных пакетов. Это ограниченный блокер процедуры/сборки, не доказательство необходимости переработки архитектуры и не доказательство невозможности переноса.
Не выполнялись обходы через external sql.js, дополнительные установки, удаление provider-кода или правки vendor.
Все пять сценариев: ожидаемые результаты заданы исполнительным промптом, наблюдаемое поведение не получено, статус not checked. Terminal outcome, время отмены, снимки ps, отсутствие потомков после cancel/crash не проверены. Отсутствие запущенного worker не засчитывается как проверка очистки процессов.
Допущение: запрет дополнительных зависимостей трактуется буквально; разрешение на три пакета не расширялось автоматически. Отдельная сборка экспортируемого CoreSession использована как предварительный prerequisite; полноценный worker ещё отсутствует.

## Изменения плана и передача

План не изменялся.
Handoff зависимому этапу не создавался.
Ограниченная задача разбора блокера: app/docs/handoffs/STEP-001-BLOCKER-PROMPT.md. Зависимая реализация не продолжалась, следующий агент не запускался.

## Возобновление STEP-001 после дополнительного согласования

23.12.2026 владелец явно разрешил необходимые установки и продолжение работ: «устанавливай и делай все что надо, я разрешаю».
Прежний BLOCKED описывает предыдущую попытку; этап возобновлён, итоговый PASS пока не заявляется.
Согласование применяется к локальным зависимостям и проверкам STEP-001; запреты на реальные секреты, браузерные профили, изменение repos/, глобальные установки, commit/push и зависимые этапы сохраняются.

Следующая установка: sql.js 1.14.1, точная версия в диапазоне ^1.14.1 из исходного package.json.
Cwd: app/spikes/core-portability.
Команда до исполнения:

```sh
npm install --save-exact --ignore-scripts --no-audit --no-fund --registry=https://registry.npmjs.org/ --cache ../../.npm-cache sql.js@1.14.1
```

Источник: registry.npmjs.org. Побочные эффекты: сетевое получение npm-пакета, изменение локальных package.json/package-lock.json/node_modules и кэша app/.npm-cache. Lifecycle scripts отключены. Установка не разрешает запуск browser/cookie-функций.
puppeteer-core пока не устанавливается: отдельной ошибки сборки для него не получено.
## Итог повторного исполнения

После дополнительного разрешения владельца локально установлен sql.js 1.14.1; версия проверена в node_modules. puppeteer-core дополнительно не устанавливался. Сборка `npm run build` завершилась с exit code 0: esbuild 0.20.2, 48 входных файлов, metafile сохранён. Проверка build не обнаружила внешних импортов, кроме встроенных модулей Node; vscode shim, alias и external не добавлялись.

Созданы scripts/worker.mjs и полноценный scripts/run.mjs. Parent запускает worker через child_process.fork с IPC, worker использует экспорт настоящего CoreSession из dist/core.cjs. Mock реализует CompletionProvider без HTTP, аккаунтов и браузерных профилей. HOME, USERPROFILE, XDG_CONFIG_HOME, home и journalDir перенаправлены во временный каталог. Рабочая папка и журналы удаляются после сценария. В артефакте временные пути заменяются на TEMP_ROOT.

### Фактические проверки

| Проверка | Exit code | Результат |
| --- | --- | --- |
| node --check scripts/worker.mjs | 0 | pass |
| node --check scripts/run.mjs | 0 | pass |
| npm run build | 0 | bundle настоящего CoreSession; metafile получен |
| npm run spike:core | 1 | воспроизводимый fail сценария stream-cancel |
| Сверка provenance и исследуемой копии | 0 | 50 файлов совпадают побайтово и по SHA-256; HEAD прежний; git status пустой |

Исправлены ошибки самого harness: редактор обрезал XML внутри содержимого инструмента и удалил индекс первого элемента массива; генерация XML теперь выполняется во время работы, первый terminal читается через at(0). Проверка поздних событий дополнена счётчиком реально отправленных UI-сообщений: одного snapshot задачи оказалось недостаточно. Порог отмены и критерии приёмки не ослаблялись.

### Пять обязательных сценариев

| Сценарий | Ожидание | Наблюдение | Итог |
| --- | --- | --- | --- |
| Позитивный цикл | stream, approval записи, запись, tool-result, completed | proof.txt содержит ожидаемый текст с завершающим переводом строки; два запроса провайдера; completed; worker exit 0 | pass |
| Отказ approval | отказ без файловых изменений | снимки имён файлов до/после совпали, proof.txt отсутствует; completed; worker exit 0 | pass |
| Отмена stream | cancelled, повторный cancel безопасен, поздние события игнорируются | cancelled и worker exit 0; двойной abort безопасен, но callback через 180 мс отправляет UI с текстом Late stream after cancellation | fail |
| Отмена команды | cancelled, вся группа команды завершена за 5 секунд | потомки наблюдались; cancelled; worker exit 0; около 17 мс в повторном контрольном запуске; утечек до очистки parent нет | pass |
| Авария worker | parent обнаруживает SIGKILL при approval и при команде; не повторяет действие, убирает потомков | оба подслучая: signal SIGKILL, exit code null; один failed от parent; автоматического перезапуска нет; после очистки потомков нет | pass |

Точные времена, exit code/signal, terminal outcomes, сообщения и снимки PID/PPID/PGID/stat хранятся в artifacts/scenario-results.json. Контрольная сверка — artifacts/final-verification.json. На каждый обычный запуск получен один terminal outcome от worker; для аварии единственный failed формирует parent по событию exit.

Важное ограничение аварийного сценария: после SIGKILL worker во время команды до очистки parent наблюдались три процесса. Само ядро при SIGKILL их не убирает. В prototype parent отслеживает отдельные группы команд через ps и завершает их SIGKILL; pass относится к связке parent/worker, не к автономной защите CoreSession. Polling каждые 60 мс покрывает наблюдавшееся дерево тестовой команды, но не доказывает отсутствие гонок для произвольных процессов и демонизации.

Проверка отсутствия побочных эффектов при отказе относится к пустой тестовой workspace и операции создания одного файла; она не является универсальной проверкой неизменности существующих файлов. Настоящий провайдер и сеть не тестировались.

### Новый блокер и границы результата

Ранее сборку блокировал sql.js; этот блокер устранён. Текущий блокер функциональный: в vendor/src/agent/task.ts callback onText (исходные строки 1150–1175) не проверяет abort signal перед обновлением streaming UI. Детерминированный mock вызывает сохранённый callback после отклонения запроса по отмене. Новое UI-событие подтверждено повторными запусками; сценарий намеренно остаётся fail.

Vendor не изменён: условия STEP-001 требуют копию без функциональных правок. Исправление следует выполнять отдельным явно ограниченным изменением с регрессионной проверкой поздних callbacks, а не фильтрацией mock, подменой цикла или ослаблением теста. Настоящий run возвращает completed/cancelled, сборка не требует vscode; это положительное свидетельство переносимости, но не полный PASS этапа.

Допущения: дополнительное разрешение владельца покрывает локальную зависимость sql.js и продолжение проверок; правило неизменности vendor сохраняется. SIGKILL-проверка включает ответственность parent за группы команд. Локальный Node и IPC — только среда прототипа; Electron utility process, поставляемый runtime и чистая машина без VS Code/Node/Xcode CLT не проверены. Отдельные lint/typecheck scripts не запускались; успешная esbuild-сборка не заменяет проверку типов.

Решение: STEP-001 остаётся BLOCKED до устранения поздних событий после отмены. STEP-002 и последующие этапы не начинались. Исследуемая копия, реальные аккаунты и профили не менялись; commit/push и глобальные установки не выполнялись.
