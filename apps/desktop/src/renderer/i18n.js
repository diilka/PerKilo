const MODE_METADATA = {
  ru: {
    code: {
      label: 'Код',
      tag: 'полный доступ',
      desc: 'Чтение, правки файлов и запуск команд с проверкой Policy Broker',
    },
    architect: {
      label: 'Архитектор',
      tag: 'план · .md',
      desc: 'Проектирование архитектуры и спецификаций (правки только в Markdown)',
    },
    ask: {
      label: 'Вопрос',
      tag: 'только чтение',
      desc: 'Ответы, объяснение кода и документация без модификации файлов',
    },
    debug: {
      label: 'Отладка',
      tag: 'диагностика',
      desc: 'Системный поиск первопричины багов, анализ логов и точечные фиксы',
    },
    orchestrator: {
      label: 'Оркестратор',
      tag: 'подзадачи',
      desc: 'Декомпозиция сложных задач и координация специализированных режимов',
    },
    review: {
      label: 'Ревью',
      tag: 'аудит diff',
      desc: 'Проверка локальных изменений перед коммитом без записи в файлы',
    },
  },
  en: {
    code: {
      label: 'Code',
      tag: 'full tools',
      desc: 'Read, edit files, and run commands gated by Policy Broker',
    },
    architect: {
      label: 'Architect',
      tag: 'plan · .md',
      desc: 'System design and specifications (edits restricted to Markdown)',
    },
    ask: {
      label: 'Ask',
      tag: 'read-only',
      desc: 'Answers, code explanations, and docs without modifying files',
    },
    debug: {
      label: 'Debug',
      tag: 'diagnostics',
      desc: 'Systematic root-cause analysis, log inspection, and targeted fixes',
    },
    orchestrator: {
      label: 'Orchestrator',
      tag: 'subtasks',
      desc: 'Decompose multi-step workflows across specialized agent modes',
    },
    review: {
      label: 'Review',
      tag: 'diff audit',
      desc: 'Inspect uncommitted changes for bugs and security without edits',
    },
  },
};

const POLICY_PRESETS = {
  ru: {
    review: {
      shortLabel: 'С подтверждением',
      title: 'Запрос подтверждения',
      desc: 'Проверять пути через Policy Broker и спрашивать перед правками и командами.',
    },
    auto: {
      shortLabel: 'Авто',
      title: 'Авто',
      desc: 'Автоматически применять правки файлов в проекте; спрашивать перед командами.',
    },
    turbo: {
      shortLabel: 'Турбо',
      title: 'Турбо',
      desc: 'Выполнять операции без запросов (секреты и защищённые конфиги остаются под защитой).',
    },
    plan: {
      shortLabel: 'План',
      title: 'Только план',
      desc: 'Режим чтения и анализа без изменения файлов и запуска команд.',
    },
  },
  en: {
    review: {
      shortLabel: 'Request Review',
      title: 'Request Review',
      desc: 'Verify paths via Policy Broker and ask before file edits or commands.',
    },
    auto: {
      shortLabel: 'Auto',
      title: 'Auto',
      desc: 'Automatically apply workspace file edits; ask before shell commands.',
    },
    turbo: {
      shortLabel: 'Turbo',
      title: 'Turbo',
      desc: 'Run operations without prompts (secrets and protected configs stay guarded).',
    },
    plan: {
      shortLabel: 'Plan',
      title: 'Plan Only',
      desc: 'Read-only analysis and planning without modifying files or running commands.',
    },
  },
};

const PERMISSION_LABELS = {
  ru: {
    default: 'По умолчанию',
    acceptEdits: 'Принимать правки',
    plan: 'План (только чтение)',
    bypassPermissions: 'Без запросов (Bypass)',
  },
  en: {
    default: 'Default',
    acceptEdits: 'Accept Edits',
    plan: 'Plan (Read-only)',
    bypassPermissions: 'Bypass Permissions',
  },
};

const ROLE_LABELS = {
  ru: {
    architect: 'Архитектор',
    code: 'Код',
    debug: 'Отладка',
    review: 'Ревью',
    ask: 'Вопрос',
    orchestrator: 'Оркестратор',
    subtask: 'Субагент',
    quickEdit: 'Быстрая правка',
    compact: 'Сжатие контекста',
  },
  en: {
    architect: 'Architect',
    code: 'Code',
    debug: 'Debug',
    review: 'Review',
    ask: 'Ask',
    orchestrator: 'Orchestrator',
    subtask: 'Subagent',
    quickEdit: 'Quick Edit',
    compact: 'Compact',
  },
};

const COMPUTE_MODE_LABELS = {
  ru: {
    search: 'Поиск (стандарт)',
    computer: 'Computer (Авто)',
    light: 'Вычисления · Лёгкий',
    standard: 'Вычисления · Стандарт',
    high: 'Вычисления · Высокий',
    ultra: 'Вычисления · Ультра',
    research: 'Глубокое исследование',
    agentic_research: 'Агентное исследование',
    labs: 'Лаборатория (Студия)',
  },
  en: {
    search: 'Search (Standard)',
    computer: 'Computer (Auto)',
    light: 'Compute · Light',
    standard: 'Compute · Standard',
    high: 'Compute · High',
    ultra: 'Compute · Ultra',
    research: 'Deep Research',
    agentic_research: 'Agentic Research',
    labs: 'Labs (Studio)',
  },
};

const AVAILABILITY_REASONS = {
  ru: {
    no_accounts: 'Нет подключённых аккаунтов',
    account_unusable: 'Аккаунты отключены, на паузе или без доступа к Keychain',
    blocked_by_account: 'Модель отклонена провайдером для аккаунта',
    not_in_account_models: 'Модель не входит в список доступных аккаунту',
    plan_too_low: 'Требуется более высокий тариф',
    feature_unavailable: 'Режим недоступен текущему аккаунту',
  },
  en: {
    no_accounts: 'No connected accounts',
    account_unusable: 'Accounts disabled, on cooldown, or Keychain locked',
    blocked_by_account: 'Model blocked for this account by provider',
    not_in_account_models: 'Model not in account available list',
    plan_too_low: 'Higher subscription tier required',
    feature_unavailable: 'Feature unavailable for account',
  },
};

const HERO_TEMPLATES = {
  ru: {
    architect: 'Проанализируй архитектуру текущего проекта, ключевые модули и потоки данных, затем предложи пошаговый план улучшений в Markdown.',
    review: 'Проведи код-ревью текущих локальных изменений: проверь корректность логики, крайние случаи, типизацию и инварианты безопасности.',
    debug: 'Найди первопричину ошибки, проверь связанные модули и предложи минимальное безопасное исправление: ',
    worktree: 'Подготовь решение задачи для работы в изолированном Git worktree с проверкой тестов перед применением: ',
  },
  en: {
    architect: 'Analyze the current project architecture, core modules, and data flows, then propose a step-by-step Markdown implementation plan.',
    review: 'Review the current uncommitted changes for correctness, edge cases, type safety, and security invariants.',
    debug: 'Diagnose the root cause of the issue, inspect related modules, and propose a minimal safe fix: ',
    worktree: 'Implement the following task cleanly for an isolated Git worktree with test verification before applying: ',
  },
};

const TRANSLATIONS = {
  ru: {
    'chrome.aria': 'Статус рабочего пространства',
    'island.projectTitle': 'Выбрать или сменить рабочий проект',
    'island.policyTitle': 'Настроить модель, мышление, веб-поиск и маршрутизацию',
    'island.contextTitle': 'Инспектор контекста и бюджет токенов',
    'island.tokensUnit': 'токенов',
    'island.routedTag': ' [роутинг]',
    'island.autoTag': ' · Авто',

    'project.title': 'Рабочий репозиторий',
    'project.closeAria': 'Закрыть панель проекта',
    'project.rootTitle': 'Текущий канонический корень проекта',
    'project.pickBtn': 'Открыть папку в Finder…',
    'project.pathPlaceholder': '/путь/к/проекту',
    'project.pathAria': 'Путь к корневой папке проекта',
    'project.switchBtn': 'Перейти',

    'context.title': 'Инспектор контекста',
    'context.refresh': 'Обновить',
    'context.closeAria': 'Закрыть инспектор контекста',
    'context.listAria': 'Элементы контекста',
    'context.include': 'Вернуть',
    'context.exclude': 'Исключить',
    'context.charsUnit': 'симв.',

    'models.popoverAria': 'Модели, параметры и маршрутизация',
    'models.title': 'Модель и маршрутизация',
    'models.catalogBundled': 'Встроенный',
    'models.catalogRemote': 'Удалённый',
    'models.accountsBtnPrefix': 'Аккаунты',
    'models.closeAria': 'Закрыть панель моделей',
    'models.thinking': 'Мышление',
    'models.webSearch': 'Веб-поиск',
    'models.wsAuto': 'Авто',
    'models.wsOn': 'Вкл',
    'models.wsOff': 'Выкл',
    'models.computeMode': 'Режим вычислений',
    'models.computeModeAria': 'Режим вычислений',
    'models.searchPlaceholder': 'Фильтр моделей (Claude, GPT, Gemini, Sonar…)',
    'models.searchAria': 'Поиск моделей',
    'models.refreshBtn': 'Обновить',
    'models.refreshTitle': 'Обновить каталог моделей (проверка SHA-256)',
    'models.listAria': 'Список моделей каталога',
    'models.routingToggle': 'Маршрутизация моделей по ролям',
    'models.presetBalanced': 'Баланс',
    'models.presetFlagship': 'Флагман',
    'models.presetSpeed': 'Скорость',
    'models.resetRouting': 'Сбросить',
    'models.resetRoutingTitle': 'Очистить назначения ролей, не выключая маршрутизацию',
    'models.inheritPicker': 'Основная модель',
    'models.roleSelectAria': 'Модель для роли {role}',
    'models.availAvailable': 'Доступна',
    'models.availUnverified': 'Не проверено',
    'models.availUnavailable': 'Недоступна',
    'models.quickMenuHeader': 'Модель запроса',
    'models.openAdvanced': 'Параметры и роутинг →',
    'models.defaultLabel': 'Авто (Sonar)',

    'policy.menuHeader': 'Локальные разрешения',
    'policy.fromSettings': 'Из настроек',
    'policy.btnTitle': 'Локальные разрешения и политика выполнения',

    'settings.tabGeneral': 'Общие и политика',
    'settings.tabModels': 'Модели и роутинг',

    'rail.aria': 'Навигация воркбенча',
    'rail.brandTitle': 'PerKilo — Изолированный ИИ-воркбенч для macOS',
    'rail.sectionsAria': 'Основные разделы',
    'rail.chatTitle': 'Чат и агентный поток',
    'rail.editorTitle': 'Редактор кода и Diff (</>)',
    'rail.gitTitle': 'Изолированные ветки Git Worktree и хуки',
    'rail.terminalTitle': 'Терминал и диагностика LSP (⌘J)',
    'rail.historyTitle': 'Поиск и история сессий',
    'rail.settingsTitle': 'Настройки и политика безопасности',

    'crash.title': 'Сбой изолированного процесса агента',
    'crash.message': 'Процесс worker завершился аварийно. Незавершённые действия не повторяются автоматически.',
    'crash.restart': 'Перезапустить',
    'retry.message': 'Выполнение остановлено. Автоматический повтор команд отключён.',
    'retry.btn': 'Повторить вручную',

    'hero.aria': 'Быстрый старт PerKilo',
    'hero.title': 'Что построим или проверим сегодня?',
    'hero.subtitle': 'Выберите рабочий сценарий в один клик или опишите задачу — все правки и команды проходят через Policy Broker.',
    'hero.card.architect.title': 'Разобрать архитектуру',
    'hero.card.architect.badge': 'Архитектор',
    'hero.card.architect.desc': 'Изучить структуру модулей, связи и составить пошаговый план в Markdown',
    'hero.card.review.title': 'Ревью изменений',
    'hero.card.review.badge': 'Ревью',
    'hero.card.review.desc': 'Проверить локальный git diff на баги, регрессии и безопасность без правок',
    'hero.card.debug.title': 'Найти и исправить баг',
    'hero.card.debug.badge': 'Отладка',
    'hero.card.debug.desc': 'Локализовать первопричину сбоя по логам или тестам и подготовить фикс',
    'hero.card.worktree.title': 'Изолированный Worktree',
    'hero.card.worktree.badge': 'Код · Git',
    'hero.card.worktree.desc': 'Выполнить задачу в отдельной ветке с проверкой конфликтов, применением или откатом',
    'hero.hint.contextKey': '@файл',
    'hero.hint.context': 'контекст',
    'hero.hint.enhance': 'улучшение запроса',
    'hero.hint.quickEdit': 'быстрая правка',
    'hero.hint.editor': 'редактор кода',

    'todo.aria': 'Прогресс задач и подзадач',
    'todo.title': 'План и подзадачи',
    'todo.cancelTree': 'Отменить подзадачи',
    'todo.summaryFormat': 'Задачи {done}/{total} · Подзадачи: {sub}',

    'composer.regionAria': 'Отправка запроса агенту',
    'composer.controlsAria': 'Политика разрешений и авто-режим',
    'composer.submit': 'Отправить',
    'composer.stop': 'Стоп ■',
    'composer.placeholder': 'Опишите задачу, упомяните @файл или выберите сценарий выше…',
    'composer.promptAria': 'Текст запроса для агента',
    'composer.mode': 'Режим',
    'composer.modeBtnTitle': 'Выбрать режим агента (серверные ограничения инструментов)',
    'composer.modeMenuAria': 'Выбор режима агента',
    'composer.modelBtnTitle': 'Быстрый выбор модели запроса',
    'composer.modelMenuAria': 'Быстрый выбор модели',
    'composer.policy': 'Политика',
    'composer.policyAria': 'Режим разрешений',
    'composer.fullAuto': 'Авто-режим',
    'composer.fullAutoTitle': 'Без ожидания подтверждений; секреты и защищённые конфиги отклоняются автоматически',
    'composer.demoDiff': 'Тест подтверждения Diff',
    'composer.attachTitle': 'Добавить @-упоминание файла в контекст',
    'composer.enhanceTitle': 'Улучшить формулировку запроса',
    'composer.enhanceCancel': 'Отмена ✨',
    'composer.enhanceCancelTitle': 'Отменить улучшение запроса',
    'composer.controlsTitle': 'Политика разрешений и авто-режим',
    'composer.voiceTitle': 'Голосовой ввод macOS (дважды нажмите Fn)',

    'approval.regionAria': 'Запросы подтверждения операций',
    'approval.feedAria': 'Лента сообщений чата',
    'approval.cardAria': 'Требуется подтверждение: {op}',
    'approval.title': 'Запрос подтверждения: {op}',
    'approval.path': 'Файл',
    'approval.command': 'Команда',
    'approval.cwd': 'Рабочая папка',
    'approval.policy': 'Политика',
    'approval.policyFormat': '{source} (режим: {mode}, права: {perm}, авто: {auto})',
    'approval.yes': 'да',
    'approval.no': 'нет',
    'approval.sandboxWarn': 'Внимание: shell-команда выполняется с правами пользователя macOS без системной песочницы (OS sandbox) и не ограничена рабочей папкой на уровне ядра.',
    'approval.allow': 'Разрешить',
    'approval.deny': 'Отклонить',
    'approval.op.write_to_file': 'запись файла (write_to_file)',
    'approval.op.apply_diff': 'применение патча (apply_diff)',
    'approval.op.replace_in_file': 'замена в файле (replace_in_file)',
    'approval.op.read_file': 'чтение файла (read_file)',
    'approval.op.execute_command': 'выполнение команды (execute_command)',

    'chat.role.reasoning': 'Размышления',
    'chat.role.system': 'Система',
    'chat.role.error': 'Ошибка',
    'chat.role.user': 'Вы',
    'chat.optimizeSnippet': 'Проверь и оптимизируй фрагмент ({meta})',
    'md.copy': '⧉ Копировать',
    'md.copyAria': 'Копировать блок кода ({meta})',
    'md.run': '▶ В задачу',
    'md.runAria': 'Отправить блок в задачу агента ({meta})',
    'md.blockedLinkTitle': 'Небезопасная ссылка заблокирована политикой безопасности',
    'md.blockedLinkText': '[заблокированная ссылка: {label}]',
    'diff.regionAria': 'Предпросмотр изменений (diff)',
    'diff.empty': 'Изменения отсутствуют.',

    'editor.stageAria': 'Встроенный редактор документов',
    'editor.tabsAria': 'Открытые файлы',
    'editor.openFilePlaceholder': 'Открыть файл…',
    'editor.openFileAria': 'Открыть файл проекта',
    'editor.closeTitle': 'Скрыть редактор',
    'editor.save': 'Сохранить',
    'editor.saveTitle': 'Сохранить файл (⌘S)',
    'editor.undo': 'Отменить',
    'editor.undoTitle': 'Отменить действие',
    'editor.redo': 'Повторить',
    'editor.redoTitle': 'Повторить действие',
    'editor.quickEdit': 'Правка ⌘I',
    'editor.quickEditTitle': 'Потоковая быстрая правка выделения (⌘I)',
    'editor.explain': 'Объяснить',
    'editor.fix': 'Исправить',
    'editor.improve': 'Улучшить',
    'editor.addContext': '@ В контекст',
    'editor.commitMsg': 'Коммит',
    'editor.commitMsgTitle': 'Сгенерировать сообщение коммита из git diff (без авто-коммита)',
    'editor.qeAria': 'Быстрая правка в коде',
    'editor.qeTitle': 'Быстрая правка в коде (⌘I)',
    'editor.qeCloseAria': 'Закрыть быструю правку',
    'editor.qePlaceholder': 'Что изменить в выделенном фрагменте?',
    'editor.qeRun': 'Запустить',
    'editor.qeGenerating': 'Генерация правки…',
    'editor.qeAccept': 'Применить',
    'editor.qeCancel': 'Отмена',
    'editor.empty': 'Выберите файл проекта в списке сверху или кликните по диагностике, чтобы открыть CodeMirror 6.',
    'editor.cursorFormat': 'Стр {line}, Стлб {col}',
    'editor.dirtyTag': 'изменён',
    'editor.unsavedDotTitle': 'Несохранённые изменения',
    'editor.closeTabTitle': 'Закрыть вкладку',
    'editor.confirmCloseDirty': 'Файл «{name}» содержит несохранённые изменения. Закрыть без сохранения?',

    'drawer.aria': 'Терминал и диагностика LSP',
    'drawer.tabsAria': 'Вкладки нижней панели',
    'drawer.problemsTab': 'Проблемы',
    'drawer.terminalTab': 'Терминал (>_)',
    'drawer.trustLsp': 'Доверять .lsp.json',
    'drawer.trustLspTitle': 'Разрешить запуск проектных LSP-серверов из .lsp.json для текущего репозитория',
    'drawer.closeAria': 'Скрыть нижнюю панель',
    'drawer.problemsListAria': 'Список диагностик LSP',
    'drawer.noProblems': 'Проблем LSP в открытых документах не обнаружено.',
    'drawer.lspNotInstalled': 'не установлен',
    'drawer.cmdPlaceholder': 'Команда в папке проекта (например, npm test)…',
    'drawer.cmdAria': 'Команда терминала',
    'drawer.runBtn': 'Запустить',
    'drawer.stopBtn': 'Стоп',
    'drawer.readyOutput': 'Готов к выполнению команд по явному запуску пользователя.',
    'drawer.exitCode': 'код выхода',

    'history.badge': 'Журнал сессий',
    'history.title': 'История сессий',
    'history.subtitle': 'Локальный журнал событий без секретов (Application Support / PerKilo)',
    'history.searchPlaceholder': 'Поиск по истории…',
    'history.export': 'Экспорт задачи',
    'history.diagnostics': 'Копировать диагностику',
    'history.refresh': 'Обновить',
    'history.clear': 'Очистить',
    'history.listAria': 'Список сохранённых сессий',
    'history.detailAria': 'Детали выбранной сессии',
    'history.selectPrompt': 'Выберите сессию из списка.',
    'history.empty': 'Сохранённых сессий пока нет.',
    'history.deleteTitle': 'Удалить задачу из истории',
    'checkpoints.title': 'Контрольные точки и откат',
    'checkpoints.empty': 'Для выбранной сессии нет сохранённых контрольных точек.',
    'checkpoints.filesShort': 'ф.',
    'checkpoints.rewindBtn': 'Откатить',

    'worktrees.aria': 'Изолированные ветки Git Worktree и хуки',
    'worktrees.title': 'Ветки Worktree и хуки',
    'worktrees.trusted': 'Доверенный',
    'worktrees.untrusted': 'Недоверенный',
    'worktrees.create': '+ Новая ветка',
    'worktrees.closeAria': 'Закрыть панель веток Worktree',
    'worktrees.journal': 'Журнал хуков',
    'worktrees.empty': 'Нет активных изолированных веток Git worktree.',
    'worktrees.applyBtn': 'Применить',
    'worktrees.discardBtn': 'Отбросить',

    'settings.badge': 'Политика и Keychain',
    'settings.title': 'Настройки и политика',
    'settings.subtitle': 'Секреты хранятся исключительно в macOS Keychain и недоступны процессу renderer.',
    'settings.languageLabel': 'Язык интерфейса',
    'settings.modeLabel': 'Режим агента по умолчанию',
    'settings.permissionLabel': 'Режим разрешений по умолчанию',
    'settings.maxReadLabel': 'Макс. строк чтения файла',
    'settings.timeoutLabel': 'Таймаут команды (сек)',
    'settings.aaLegend': 'Автоподтверждение операций (действует только без запрета политики)',
    'settings.aaEnabled': 'Включить автоподтверждение',
    'settings.aaRead': 'Чтение файлов проекта',
    'settings.aaWrite': 'Запись файлов проекта',
    'settings.aaExecute': 'Команды (без OS sandbox)',
    'settings.aaMcp': 'Вызовы MCP-инструментов',
    'settings.save': 'Сохранить',
    'settings.savedStatus': 'Сохранено',
    'settings.saveError': 'Ошибка сохранения',

    'accounts.title': 'Подписочные аккаунты и ротация',
    'accounts.subtitleDefault': 'macOS Keychain: активен · Проверка сессии: не выполнялась',
    'accounts.statusFormat': 'macOS Keychain: {kc} · Сессия: {live}',
    'accounts.kc.ok': 'активен',
    'accounts.kc.locked': 'заблокирован',
    'accounts.kc.unavailable': 'недоступен',
    'accounts.live.not_checked': 'не проверялась',
    'accounts.live.ok': 'проверена',
    'accounts.closeAria': 'Закрыть управление аккаунтами',
    'accounts.strategyLabel': 'Стратегия ротации',
    'accounts.strategy.roundRobin': 'По кругу (Round-robin)',
    'accounts.strategy.leastUsed': 'Наименее нагруженный',
    'accounts.strategy.failoverOnly': 'Только резерв (Failover)',
    'accounts.rpmLabel': 'Запр./мин на акк.',
    'accounts.empty': 'Нет подключённых аккаунтов. Добавьте сессию вручную или через изолированное окно входа.',
    'accounts.queriesPerDay': 'запр./день',
    'accounts.unpin': 'Снять выбор',
    'accounts.pin': 'Выбрать',
    'accounts.enable': 'Включить',
    'accounts.disable': 'Отключить',
    'accounts.confirmDelete': 'Подтвердить?',
    'accounts.delete': 'Удалить',
    'accounts.addTitle': 'Добавить аккаунт',
    'accounts.isolatedLogin': 'Изолированное окно входа…',
    'accounts.aliasPlaceholder': 'Псевдоним (например, Рабочий Max)',
    'accounts.tokenPlaceholder': 'Токен сессии (сохраняется только в Keychain)',
    'accounts.csrfPlaceholder': 'CSRF-токен (необязательно)',
    'accounts.addBtn': 'Добавить',
    'accounts.importTitle': 'Миграция из экспорта',
    'accounts.pickImport': 'Выбрать файл экспорта…',
    'accounts.confirmImport': 'Подтвердить импорт',
    'accounts.importSummary': 'Найдено: {total} (новых: {newCount}, дубликатов: {dupCount}, невалидных: {invCount})',

    'toast.urlBlocked': 'Ссылка заблокирована политикой безопасности',
    'toast.codeCopied': 'Код скопирован в буфер обмена',
    'toast.clipboardUnavailable': 'Буфер обмена недоступен',
    'toast.modelUpdateFailed': 'Не удалось обновить выбор модели',
    'toast.routingUpdateFailed': 'Не удалось обновить маршрутизацию',
    'toast.accountSelectFailed': 'Не удалось выбрать аккаунт',
    'toast.accountToggleFailed': 'Не удалось переключить аккаунт',
    'toast.accountRemoved': 'Аккаунт удалён из Keychain и метаданных',
    'toast.accountRemoveFailed': 'Не удалось удалить аккаунт',
    'toast.approvalSendFailed': 'Не удалось отправить решение',
    'toast.runStartFailed': 'Не удалось запустить задачу',
    'toast.preloadMissing': 'Ошибка: preload API недоступен',
    'toast.roadmapPending': 'Модуль подключается на следующем этапе',
    'toast.catalogUpdated': 'Каталог обновлён ({count} моделей)',
    'toast.catalogActive': 'Активен каталог: {source} ({reason})',
    'toast.catalogUpdateFailed': 'Не удалось обновить каталог',
    'toast.isolatedAdded': 'Аккаунт добавлен через изолированное окно входа',
    'toast.isolatedCancelled': 'Окно входа закрыто (сессия не найдена)',
    'toast.isolatedFailed': 'Изолированный вход не завершён',
    'toast.sessionSaved': 'Сессия сохранена в macOS Keychain',
    'toast.accountAddFailed': 'Не удалось добавить аккаунт',
    'toast.importReadFailed': 'Ошибка чтения файла экспорта',
    'toast.importedCount': 'Импортировано аккаунтов: {count}',
    'toast.importFailed': 'Ошибка импорта',
    'toast.contextMentionHint': 'Введите путь к файлу после символа @',
    'toast.voiceHint': 'Голосовой ввод: нажмите дважды Fn (системная диктовка macOS)',
    'toast.workerRestarted': 'Процесс worker перезапущен (незавершённые задачи не повторяются)',
    'toast.workerRestartFailed': 'Ошибка перезапуска worker',
    'toast.projectSwitchedReset': 'Проект переключён; прежние запросы подтверждения сброшены',
    'toast.projectSwitchFailed': 'Не удалось сменить проект',
    'toast.projectSwitched': 'Проект переключён',
    'toast.pickFolderFailed': 'Не удалось выбрать папку',
    'toast.historyCleared': 'История сессий очищена',
    'toast.langSwitched': 'Язык интерфейса: Русский',
    'toast.settingsSaved': 'Настройки сохранены',
    'toast.enterPromptToEnhance': 'Введите текст запроса для улучшения',
    'toast.promptEnhanced': 'Формулировка запроса улучшена',
    'toast.enhanceCancelled': 'Улучшение запроса отменено',
    'toast.enhanceFailed': 'Не удалось улучшить запрос; исходный текст сохранён',
    'toast.historyDeleted': 'Задача удалена из истории',
    'toast.selectTaskToExport': 'Выберите сохранённую задачу для экспорта',
    'toast.taskExported': 'Задача экспортирована в буфер ({file})',
    'toast.diagnosticsCopied': 'Диагностический пакет скопирован (без секретов и кода)',
    'toast.rewindPreviewFailed': 'Не удалось подготовить откат',
    'toast.rewindDone': 'Откат выполнен (восстановлено файлов: {count})',
    'toast.rewindConflict': 'Конфликт при откате контрольной точки',
    'toast.taskTreeCancelled': 'Дерево подзадач отменено',
    'toast.worktreeApplied': 'Ветка {name} применена (без авто-коммита)',
    'toast.worktreeApplyConflict': 'Конфликт при применении ветки worktree',
    'toast.worktreeDiscarded': 'Ветка {name} удалена',
    'toast.worktreeDiscardFailed': 'Ошибка удаления ветки worktree',
    'toast.worktreeCreated': 'Создана изолированная ветка {name}',
    'toast.worktreeCreateFailed': 'Не удалось создать ветку worktree',
    'toast.openFileFailed': 'Не удалось открыть {path}',
    'toast.fileSaved': 'Сохранено: {name}',
    'toast.fileSaveFailed': 'Ошибка сохранения файла',
    'toast.openFileFirst': 'Сначала откройте файл в редакторе',
    'toast.lspTrustOn': 'Доверие .lsp.json включено',
    'toast.lspTrustOff': 'Доверие .lsp.json отключено',
    'toast.quickEditFailed': 'Ошибка быстрой правки',
    'toast.quickEditApplied': 'Быстрая правка применена',
    'toast.quickEditApplyFailed': 'Не удалось применить быструю правку',
    'toast.addedToContext': 'Фрагмент добавлен в контекст запроса',
    'toast.commitMsgGenerated': 'Сообщение коммита ({scope}) добавлено в поле ввода без авто-коммита',
    'toast.commitMsgFailed': 'Не удалось сгенерировать сообщение коммита',
    'toast.modeSwitched': 'Режим агента: {mode}',
  },
  en: {
    'chrome.aria': 'Workspace status',
    'island.projectTitle': 'Select or switch workspace project',
    'island.policyTitle': 'Configure model, thinking, web search, and routing',
    'island.contextTitle': 'Context inspector and token budget',
    'island.tokensUnit': 'tokens',
    'island.routedTag': ' [routed]',
    'island.autoTag': ' · Auto',

    'project.title': 'Workspace Repository',
    'project.closeAria': 'Close project panel',
    'project.rootTitle': 'Current canonical project root',
    'project.pickBtn': 'Open Folder in Finder…',
    'project.pathPlaceholder': '/path/to/project',
    'project.pathAria': 'Path to project root folder',
    'project.switchBtn': 'Switch',

    'context.title': 'Context Inspector',
    'context.refresh': 'Refresh',
    'context.closeAria': 'Close context inspector',
    'context.listAria': 'Context items',
    'context.include': 'Include',
    'context.exclude': 'Exclude',
    'context.charsUnit': 'ch',

    'models.popoverAria': 'Models, parameters, and routing',
    'models.title': 'Model & Routing',
    'models.catalogBundled': 'Bundled',
    'models.catalogRemote': 'Remote',
    'models.accountsBtnPrefix': 'Accounts',
    'models.closeAria': 'Close models panel',
    'models.thinking': 'Thinking',
    'models.webSearch': 'Web Search',
    'models.wsAuto': 'Auto',
    'models.wsOn': 'On',
    'models.wsOff': 'Off',
    'models.computeMode': 'Compute Mode',
    'models.computeModeAria': 'Compute Mode',
    'models.searchPlaceholder': 'Filter models (Claude, GPT, Gemini, Sonar…)',
    'models.searchAria': 'Search models',
    'models.refreshBtn': 'Refresh',
    'models.refreshTitle': 'Refresh model catalog (SHA-256 verified)',
    'models.listAria': 'Model catalog list',
    'models.routingToggle': 'Role-Based Multi-Model Routing',
    'models.presetBalanced': 'Balanced',
    'models.presetFlagship': 'Flagship',
    'models.presetSpeed': 'Speed',
    'models.resetRouting': 'Reset',
    'models.resetRoutingTitle': 'Clear role assignments without disabling routing',
    'models.inheritPicker': 'Main picker model',
    'models.roleSelectAria': 'Model for {role} role',
    'models.availAvailable': 'Available',
    'models.availUnverified': 'Unverified',
    'models.availUnavailable': 'Unavailable',
    'models.quickMenuHeader': 'Request Model',
    'models.openAdvanced': 'Parameters & Routing →',
    'models.defaultLabel': 'Auto (Sonar)',

    'policy.menuHeader': 'Local Permissions',
    'policy.fromSettings': 'From settings',
    'policy.btnTitle': 'Local permissions and execution policy',

    'settings.tabGeneral': 'General & Policy',
    'settings.tabModels': 'Models & Routing',

    'rail.aria': 'Workbench navigation',
    'rail.brandTitle': 'PerKilo — Standalone macOS AI Workbench',
    'rail.sectionsAria': 'Primary sections',
    'rail.chatTitle': 'Chat & Agent Stream',
    'rail.editorTitle': 'Code Editor & Diff (</>)',
    'rail.gitTitle': 'Isolated Git Worktrees & Hooks',
    'rail.terminalTitle': 'Terminal & LSP Diagnostics (⌘J)',
    'rail.historyTitle': 'Session Search & History',
    'rail.settingsTitle': 'Settings & Security Policy',

    'crash.title': 'Isolated agent worker crashed',
    'crash.message': 'The worker process exited unexpectedly. In-flight actions are never replayed automatically.',
    'crash.restart': 'Restart',
    'retry.message': 'Execution stopped. Automatic command replay is disabled.',
    'retry.btn': 'Retry Manually',

    'hero.aria': 'PerKilo Quick Start',
    'hero.title': 'What shall we build or review today?',
    'hero.subtitle': 'Pick a one-click workflow or describe your task — every file edit and command is verified by Policy Broker.',
    'hero.card.architect.title': 'Explore Architecture',
    'hero.card.architect.badge': 'Architect',
    'hero.card.architect.desc': 'Analyze module boundaries, data flows, and draft a Markdown implementation plan',
    'hero.card.review.title': 'Review Changes',
    'hero.card.review.badge': 'Review',
    'hero.card.review.desc': 'Audit uncommitted git diff for bugs, edge cases, and security without modifying files',
    'hero.card.debug.title': 'Diagnose & Fix Bug',
    'hero.card.debug.badge': 'Debug',
    'hero.card.debug.desc': 'Trace root causes across logs or failing tests and prepare a targeted fix',
    'hero.card.worktree.title': 'Isolated Worktree',
    'hero.card.worktree.badge': 'Code · Git',
    'hero.card.worktree.desc': 'Run experimental edits in a dedicated branch with conflict checks and Apply / Discard',
    'hero.hint.contextKey': '@file',
    'hero.hint.context': 'context',
    'hero.hint.enhance': 'enhance prompt',
    'hero.hint.quickEdit': 'quick edit',
    'hero.hint.editor': 'code editor',

    'todo.aria': 'Tasks and subtasks progress',
    'todo.title': 'Todos & Subtasks',
    'todo.cancelTree': 'Cancel Subtasks',
    'todo.summaryFormat': 'Todos {done}/{total} · Subtasks: {sub}',

    'composer.regionAria': 'Send prompt to agent',
    'composer.controlsAria': 'Permission policy and full auto',
    'composer.submit': 'Submit',
    'composer.stop': 'Stop ■',
    'composer.placeholder': 'Describe a task, mention @file, or pick a workflow above…',
    'composer.promptAria': 'Agent prompt input',
    'composer.mode': 'Mode',
    'composer.modeBtnTitle': 'Select agent mode (server-enforced tool boundaries)',
    'composer.modeMenuAria': 'Select agent mode',
    'composer.modelBtnTitle': 'Quick model selector',
    'composer.modelMenuAria': 'Quick model selector',
    'composer.policy': 'Policy',
    'composer.policyAria': 'Permission mode',
    'composer.fullAuto': 'Full Auto',
    'composer.fullAutoTitle': 'Runs without waiting for prompts; secrets and protected configs are refused automatically',
    'composer.demoDiff': 'Test Diff Approval',
    'composer.attachTitle': 'Insert @file context mention',
    'composer.enhanceTitle': 'Enhance prompt phrasing',
    'composer.enhanceCancel': 'Cancel ✨',
    'composer.enhanceCancelTitle': 'Cancel prompt enhancement',
    'composer.controlsTitle': 'Permission policy and Full Auto',
    'composer.voiceTitle': 'macOS Voice Dictation (press Fn twice)',

    'approval.regionAria': 'Operation approval requests',
    'approval.feedAria': 'Chat message stream',
    'approval.cardAria': 'Approval required: {op}',
    'approval.title': 'Approval Request: {op}',
    'approval.path': 'File',
    'approval.command': 'Command',
    'approval.cwd': 'Working Dir',
    'approval.policy': 'Policy',
    'approval.policyFormat': '{source} (mode: {mode}, policy: {perm}, auto: {auto})',
    'approval.yes': 'yes',
    'approval.no': 'no',
    'approval.sandboxWarn': 'Warning: shell command runs with macOS user privileges without an OS sandbox and is not kernel-restricted to the working directory.',
    'approval.allow': 'Allow',
    'approval.deny': 'Deny',
    'approval.op.write_to_file': 'write file (write_to_file)',
    'approval.op.apply_diff': 'apply patch (apply_diff)',
    'approval.op.replace_in_file': 'replace in file (replace_in_file)',
    'approval.op.read_file': 'read file (read_file)',
    'approval.op.execute_command': 'execute command (execute_command)',

    'chat.role.reasoning': 'Reasoning',
    'chat.role.system': 'System',
    'chat.role.error': 'Error',
    'chat.role.user': 'You',
    'chat.optimizeSnippet': 'Inspect and optimize snippet ({meta})',
    'md.copy': '⧉ Copy',
    'md.copyAria': 'Copy code block ({meta})',
    'md.run': '▶ Run',
    'md.runAria': 'Send code block to agent task ({meta})',
    'md.blockedLinkTitle': 'Unsafe link blocked by security policy',
    'md.blockedLinkText': '[blocked link: {label}]',
    'diff.regionAria': 'Diff changes preview',
    'diff.empty': 'No diff lines.',

    'editor.stageAria': 'Built-in document editor',
    'editor.tabsAria': 'Open files',
    'editor.openFilePlaceholder': 'Open file…',
    'editor.openFileAria': 'Open workspace file',
    'editor.closeTitle': 'Hide editor',
    'editor.save': 'Save',
    'editor.saveTitle': 'Save file (⌘S)',
    'editor.undo': 'Undo',
    'editor.undoTitle': 'Undo change',
    'editor.redo': 'Redo',
    'editor.redoTitle': 'Redo change',
    'editor.quickEdit': 'Quick Edit ⌘I',
    'editor.quickEditTitle': 'Streaming Inline Quick Edit (⌘I)',
    'editor.explain': 'Explain',
    'editor.fix': 'Fix',
    'editor.improve': 'Improve',
    'editor.addContext': '@ Context',
    'editor.commitMsg': 'Commit Msg',
    'editor.commitMsgTitle': 'Generate commit message from git diff (no auto-commit)',
    'editor.qeAria': 'Inline Quick Edit',
    'editor.qeTitle': 'Inline Quick Edit (⌘I)',
    'editor.qeCloseAria': 'Close Quick Edit',
    'editor.qePlaceholder': 'What should change in the selection?',
    'editor.qeRun': 'Run',
    'editor.qeGenerating': 'Generating edit…',
    'editor.qeAccept': 'Apply',
    'editor.qeCancel': 'Cancel',
    'editor.empty': 'Pick a workspace file above or click a diagnostic entry to open CodeMirror 6.',
    'editor.cursorFormat': 'Ln {line}, Col {col}',
    'editor.dirtyTag': 'modified',
    'editor.unsavedDotTitle': 'Unsaved changes',
    'editor.closeTabTitle': 'Close tab',
    'editor.confirmCloseDirty': 'File "{name}" has unsaved changes. Close without saving?',

    'drawer.aria': 'Terminal and LSP diagnostics',
    'drawer.tabsAria': 'Bottom drawer tabs',
    'drawer.problemsTab': 'Problems',
    'drawer.terminalTab': 'Terminal (>_)',
    'drawer.trustLsp': 'Trust .lsp.json',
    'drawer.trustLspTitle': 'Allow launching workspace LSP servers from .lsp.json for this repository',
    'drawer.closeAria': 'Hide bottom drawer',
    'drawer.problemsListAria': 'LSP diagnostics list',
    'drawer.noProblems': 'No LSP problems detected in open documents.',
    'drawer.lspNotInstalled': 'not installed',
    'drawer.cmdPlaceholder': 'Command in project root (e.g. npm test)…',
    'drawer.cmdAria': 'Terminal command',
    'drawer.runBtn': 'Run',
    'drawer.stopBtn': 'Stop',
    'drawer.readyOutput': 'Ready to run commands on explicit user gesture.',
    'drawer.exitCode': 'exit',

    'history.badge': 'Session Journal',
    'history.title': 'Session History',
    'history.subtitle': 'Secret-free local event journal (Application Support / PerKilo)',
    'history.searchPlaceholder': 'Search history…',
    'history.export': 'Export Task',
    'history.diagnostics': 'Copy Diagnostics',
    'history.refresh': 'Refresh',
    'history.clear': 'Clear',
    'history.listAria': 'Saved sessions list',
    'history.detailAria': 'Selected session details',
    'history.selectPrompt': 'Select a session from the list.',
    'history.empty': 'No saved sessions yet.',
    'history.deleteTitle': 'Delete task from history',
    'checkpoints.title': 'Checkpoints & Rewind',
    'checkpoints.empty': 'No checkpoints saved for the selected session.',
    'checkpoints.filesShort': 'files',
    'checkpoints.rewindBtn': 'Rewind',

    'worktrees.aria': 'Isolated Git Worktrees and Hooks',
    'worktrees.title': 'Git Worktrees & Hooks',
    'worktrees.trusted': 'Trusted',
    'worktrees.untrusted': 'Untrusted',
    'worktrees.create': '+ New Worktree',
    'worktrees.closeAria': 'Close Worktrees drawer',
    'worktrees.journal': 'Hook Audit Journal',
    'worktrees.empty': 'No active isolated PerKilo Git worktrees.',
    'worktrees.applyBtn': 'Apply',
    'worktrees.discardBtn': 'Discard',

    'settings.badge': 'Policy & Keychain',
    'settings.title': 'Settings & Policy',
    'settings.subtitle': 'Secrets are stored exclusively in macOS Keychain and never enter the renderer process.',
    'settings.languageLabel': 'Interface Language',
    'settings.modeLabel': 'Default Agent Mode',
    'settings.permissionLabel': 'Default Permission Mode',
    'settings.maxReadLabel': 'Max File Read Lines',
    'settings.timeoutLabel': 'Command Timeout (sec)',
    'settings.aaLegend': 'Auto-approve operations (applies only when policy has no opinion)',
    'settings.aaEnabled': 'Enable auto-approve',
    'settings.aaRead': 'Read workspace files',
    'settings.aaWrite': 'Write workspace files',
    'settings.aaExecute': 'Commands (no OS sandbox)',
    'settings.aaMcp': 'MCP tool calls',
    'settings.save': 'Save',
    'settings.savedStatus': 'Saved',
    'settings.saveError': 'Save failed',

    'accounts.title': 'Subscription Accounts & Rotation',
    'accounts.subtitleDefault': 'macOS Keychain: active · Live-gate: not checked',
    'accounts.statusFormat': 'macOS Keychain: {kc} · Live-gate: {live}',
    'accounts.kc.ok': 'active',
    'accounts.kc.locked': 'locked',
    'accounts.kc.unavailable': 'unavailable',
    'accounts.live.not_checked': 'not checked',
    'accounts.live.ok': 'verified',
    'accounts.closeAria': 'Close account management',
    'accounts.strategyLabel': 'Rotation strategy',
    'accounts.strategy.roundRobin': 'Round-robin',
    'accounts.strategy.leastUsed': 'Least-used',
    'accounts.strategy.failoverOnly': 'Failover-only',
    'accounts.rpmLabel': 'RPM / acct',
    'accounts.empty': 'No connected accounts. Add a session manually or via the isolated sign-in window.',
    'accounts.queriesPerDay': 'req/day',
    'accounts.unpin': 'Unpin',
    'accounts.pin': 'Prefer',
    'accounts.enable': 'Enable',
    'accounts.disable': 'Disable',
    'accounts.confirmDelete': 'Confirm?',
    'accounts.delete': 'Remove',
    'accounts.addTitle': 'Add Account',
    'accounts.isolatedLogin': 'Isolated Sign-In Window…',
    'accounts.aliasPlaceholder': 'Alias (e.g. Work Max)',
    'accounts.tokenPlaceholder': 'Session Token (stored in Keychain only)',
    'accounts.csrfPlaceholder': 'CSRF Token (optional)',
    'accounts.addBtn': 'Add',
    'accounts.importTitle': 'Import from Export',
    'accounts.pickImport': 'Choose Export File…',
    'accounts.confirmImport': 'Confirm Import',
    'accounts.importSummary': 'Found: {total} (new: {newCount}, duplicates: {dupCount}, invalid: {invCount})',

    'toast.urlBlocked': 'Link blocked by security policy',
    'toast.codeCopied': 'Code copied to clipboard',
    'toast.clipboardUnavailable': 'Clipboard unavailable',
    'toast.modelUpdateFailed': 'Failed to update model selection',
    'toast.routingUpdateFailed': 'Failed to update model routing',
    'toast.accountSelectFailed': 'Failed to select account',
    'toast.accountToggleFailed': 'Failed to toggle account',
    'toast.accountRemoved': 'Account removed from Keychain and metadata',
    'toast.accountRemoveFailed': 'Failed to remove account',
    'toast.approvalSendFailed': 'Failed to send approval decision',
    'toast.runStartFailed': 'Failed to start task',
    'toast.preloadMissing': 'Error: preload API is unavailable',
    'toast.roadmapPending': 'Module will be connected in the next milestone',
    'toast.catalogUpdated': 'Catalog updated ({count} models)',
    'toast.catalogActive': 'Active catalog: {source} ({reason})',
    'toast.catalogUpdateFailed': 'Failed to refresh catalog',
    'toast.isolatedAdded': 'Account added via isolated sign-in window',
    'toast.isolatedCancelled': 'Sign-in window closed (no session found)',
    'toast.isolatedFailed': 'Isolated sign-in did not complete',
    'toast.sessionSaved': 'Session saved in macOS Keychain',
    'toast.accountAddFailed': 'Failed to add account',
    'toast.importReadFailed': 'Failed to read export file',
    'toast.importedCount': 'Imported accounts: {count}',
    'toast.importFailed': 'Import failed',
    'toast.contextMentionHint': 'Type a workspace file path after @',
    'toast.voiceHint': 'Voice input: press Fn twice (macOS system dictation)',
    'toast.workerRestarted': 'Worker restarted (unfinished tasks are not replayed)',
    'toast.workerRestartFailed': 'Failed to restart worker',
    'toast.projectSwitchedReset': 'Project switched; pending approvals invalidated',
    'toast.projectSwitchFailed': 'Failed to switch project',
    'toast.projectSwitched': 'Project switched',
    'toast.pickFolderFailed': 'Failed to pick folder',
    'toast.historyCleared': 'Session history cleared',
    'toast.langSwitched': 'Interface language: English',
    'toast.settingsSaved': 'Settings saved',
    'toast.enterPromptToEnhance': 'Enter prompt text to enhance',
    'toast.promptEnhanced': 'Prompt enhanced',
    'toast.enhanceCancelled': 'Prompt enhancement cancelled',
    'toast.enhanceFailed': 'Could not enhance prompt; original text preserved',
    'toast.historyDeleted': 'Task deleted from history',
    'toast.selectTaskToExport': 'Select a saved task to export',
    'toast.taskExported': 'Task exported to clipboard ({file})',
    'toast.diagnosticsCopied': 'Minimized diagnostic bundle copied (no secrets or code)',
    'toast.rewindPreviewFailed': 'Failed to preview checkpoint rewind',
    'toast.rewindDone': 'Rewind completed ({count} files restored)',
    'toast.rewindConflict': 'Conflict during checkpoint rewind',
    'toast.taskTreeCancelled': 'Subtask tree cancelled',
    'toast.worktreeApplied': 'Worktree {name} applied (no auto-commit)',
    'toast.worktreeApplyConflict': 'Conflict while applying worktree',
    'toast.worktreeDiscarded': 'Worktree {name} discarded',
    'toast.worktreeDiscardFailed': 'Failed to discard worktree',
    'toast.worktreeCreated': 'Created isolated worktree {name}',
    'toast.worktreeCreateFailed': 'Failed to create worktree',
    'toast.openFileFailed': 'Could not open {path}',
    'toast.fileSaved': 'Saved: {name}',
    'toast.fileSaveFailed': 'Failed to save file',
    'toast.openFileFirst': 'Open a file in the editor first',
    'toast.lspTrustOn': 'Workspace .lsp.json trust enabled',
    'toast.lspTrustOff': 'Workspace .lsp.json trust disabled',
    'toast.quickEditFailed': 'Quick Edit failed',
    'toast.quickEditApplied': 'Quick Edit applied',
    'toast.quickEditApplyFailed': 'Could not apply Quick Edit',
    'toast.addedToContext': 'Added selection to prompt context',
    'toast.commitMsgGenerated': 'Commit message ({scope}) placed in prompt input without auto-commit',
    'toast.commitMsgFailed': 'Could not generate commit message',
    'toast.modeSwitched': 'Agent mode: {mode}',
  },
};

export const AGENT_MODE_ORDER = Object.freeze([
  'code',
  'architect',
  'ask',
  'debug',
  'orchestrator',
  'review',
]);

/** @type {'ru' | 'en'} */
let currentLanguage = 'ru';

/** @type {Set<(lang: 'ru' | 'en') => void>} */
const languageListeners = new Set();

/**
 * @returns {'ru' | 'en'}
 */
export function getUiLanguage() {
  return currentLanguage;
}

/**
 * Translates a UI key with optional `{param}` interpolation.
 * @param {string} key
 * @param {Record<string, string | number>} [params]
 * @returns {string}
 */
export function t(key, params) {
  const dict = currentLanguage === 'en' ? TRANSLATIONS.en : TRANSLATIONS.ru;
  const fallback = TRANSLATIONS.ru;
  let template = (key in dict ? dict[/** @type {keyof typeof dict} */ (key)] : undefined)
    ?? (key in fallback ? fallback[/** @type {keyof typeof fallback} */ (key)] : key);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      template = template.replaceAll(`{${k}}`, String(v));
    }
  }
  return template;
}

/**
 * @param {string | undefined} slug
 * @returns {{ label: string, tag: string, desc: string }}
 */
export function getModeMeta(slug) {
  const table = currentLanguage === 'en' ? MODE_METADATA.en : MODE_METADATA.ru;
  const key = slug && slug in table ? /** @type {keyof typeof table} */ (slug) : 'code';
  return table[key];
}

/**
 * @param {string | undefined} slug
 * @returns {string}
 */
export function getModeLabel(slug) {
  return getModeMeta(slug).label;
}

/**
 * @param {'review' | 'auto' | 'turbo' | 'plan' | string} presetId
 * @returns {{ shortLabel: string, title: string, desc: string }}
 */
export function getPolicyPresetMeta(presetId) {
  const table = currentLanguage === 'en' ? POLICY_PRESETS.en : POLICY_PRESETS.ru;
  const key = presetId in table ? /** @type {keyof typeof table} */ (presetId) : 'review';
  return table[key];
}

/**
 * @param {string | undefined} perm
 * @returns {string}
 */
export function getPermissionLabel(perm) {
  const table = currentLanguage === 'en' ? PERMISSION_LABELS.en : PERMISSION_LABELS.ru;
  return (perm && perm in table ? table[/** @type {keyof typeof table} */ (perm)] : perm) || table.default;
}

/**
 * @param {string | undefined} roleId
 * @param {string} [fallback]
 * @returns {string}
 */
export function getRoleLabel(roleId, fallback = '') {
  const table = currentLanguage === 'en' ? ROLE_LABELS.en : ROLE_LABELS.ru;
  if (roleId && roleId in table) {
    return table[/** @type {keyof typeof table} */ (roleId)];
  }
  return fallback || String(roleId ?? '');
}

/**
 * @param {string | undefined} computeId
 * @param {string} [fallback]
 * @returns {string}
 */
export function getComputeModeLabel(computeId, fallback = '') {
  const table = currentLanguage === 'en' ? COMPUTE_MODE_LABELS.en : COMPUTE_MODE_LABELS.ru;
  if (computeId && computeId in table) {
    return table[/** @type {keyof typeof table} */ (computeId)];
  }
  return fallback || String(computeId ?? '');
}

/**
 * @param {string | undefined} reasonKey
 * @param {string} [fallback]
 * @returns {string}
 */
export function getAvailabilityReasonLabel(reasonKey, fallback = '') {
  const table = currentLanguage === 'en' ? AVAILABILITY_REASONS.en : AVAILABILITY_REASONS.ru;
  if (reasonKey && reasonKey in table) {
    return table[/** @type {keyof typeof table} */ (reasonKey)];
  }
  return fallback || String(reasonKey ?? '');
}

/**
 * @param {'architect' | 'review' | 'debug' | 'worktree' | string} cardId
 * @returns {string}
 */
export function getHeroPromptTemplate(cardId) {
  const table = currentLanguage === 'en' ? HERO_TEMPLATES.en : HERO_TEMPLATES.ru;
  return (cardId in table ? table[/** @type {keyof typeof table} */ (cardId)] : '') || '';
}

/**
 *Formats numbers according to active UI locale (`128 000` in ru, `128,000` in en).
 * @param {number} num
 * @returns {string}
 */
export function formatUiNumber(num) {
  return Number(num || 0).toLocaleString(currentLanguage === 'en' ? 'en-US' : 'ru-RU');
}

/**
 * Subscribes a callback to UI language changes.
 * @param {(lang: 'ru' | 'en') => void} listener
 * @returns {() => void}
 */
export function onLanguageChange(listener) {
  languageListeners.add(listener);
  return () => languageListeners.delete(listener);
}

/**
 * Applies language translations to all `[data-i18n*]`, select options, and registered listeners.
 * @param {'ru' | 'en' | string} lang
 */
export function applyUiLanguage(lang) {
  currentLanguage = lang === 'en' ? 'en' : 'ru';
  if (typeof document === 'undefined') return;

  document.documentElement.lang = currentLanguage;

  for (const el of document.querySelectorAll('[data-i18n]')) {
    const key = el.getAttribute('data-i18n');
    if (key) {
      el.textContent = t(key);
    }
  }
  for (const el of document.querySelectorAll('[data-i18n-placeholder]')) {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key && 'placeholder' in el) {
      el.placeholder = t(key);
    }
  }
  for (const el of document.querySelectorAll('[data-i18n-title]')) {
    const key = el.getAttribute('data-i18n-title');
    if (key && 'title' in el) {
      el.title = t(key);
    }
  }
  for (const el of document.querySelectorAll('[data-i18n-aria-label]')) {
    const key = el.getAttribute('data-i18n-aria-label');
    if (key) {
      el.setAttribute('aria-label', t(key));
    }
  }

  for (const listener of languageListeners) {
    listener(currentLanguage);
  }
}
