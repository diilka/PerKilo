# Отчёт по STEP-024: Hooks и Git Worktrees (`Apply` / `Discard`)

- **Статус:** PASS
- **Пакеты:** `app/packages/hooks/` (`@perkilo/hooks`), `app/packages/worktrees/` (`@perkilo/worktrees`)
- **Сценарии baseline:** `P-016.1`, `P-016.2`

## Реализовано
- `HookEngine`: выполнение hooks (`PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `SessionStart`, `Stop`, `WorktreeCreate`, `WorktreeRemove`) с проверкой `WorkspaceTrust` (недоверенные репозитории не запускают команды), таймаутами, `AbortSignal`, ограничением вывода и журналом с редактированием секретов.
- Интеграция с `CoreGate` (`applyCoreGateHook`): обязательные `ask` (`protected-config:*`, `shell.unparseable`) не могут быть превращены hook-ом в `allow`.
- `WorktreeManager`: создание изолированных Git worktrees с маркером владения `.perkilo-worktree-owner.json`, строгая проверка границ (`enforceToolBoundary` включая `git -C`), проверка конфликтов main tree и `dirty`-буферов `DocumentService`, `applyWorktree` через `FileBroker` (без auto-commit и auto-push), `discardWorktree` с подтверждением и защитой от удаления чужих worktrees.
- UI: панель **Git Worktrees & Hooks** (`#worktrees-drawer`) по клику на иконку Git в левой рейке.

## Проверки
- `npm run test:hooks` (`app/tests/hooks/hooks.test.mjs`): **3/3 PASS**.
- `npm run test:worktrees` (`app/tests/worktrees/worktrees.test.mjs`): **2/2 PASS**.
- Визуальная проверка Electron `capturePage()`: пройдена (`scratch/wave3-preview.png`).
- `npm run lint` и `npm run typecheck`: **0 errors**.
