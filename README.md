# PerKilo — Isolated macOS AI Coding Workbench

<p align="center">
  <img src="./docs/assets/perkilo-logo.svg" alt="PerKilo Logo" width="148" height="148" />
</p>

<p align="center">
  <strong>Standalone Electron + Node.js Desktop Workbench (Fork Evolution of <a href="https://github.com/MRX7999/PerplexiCode-Kilo">PerplexiCode-Kilo</a>)</strong><br/>
  <em>Obsidian &amp; Opal Liquid Glass UI · 3-Process Isolation · Keychain SessionLease · Policy-Enforced Brokers</em>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/status-WIP%20%2F%20Experimental%20Build-amber?style=for-the-badge" alt="WIP Status" />
  <img src="https://img.shields.io/badge/platform-macOS%20(Electron%2034)-0d1017?style=for-the-badge&logo=apple" alt="macOS Electron" />
  <img src="https://img.shields.io/badge/tests-23%20suites%20passing-10b981?style=for-the-badge" alt="Tests Passing" />
  <img src="https://img.shields.io/badge/license-MIT-6366f1?style=for-the-badge" alt="MIT License" />
</p>

---

> **⚠️ Важно / Status Notice:** Этот репозиторий находится в активной стадии разработки (не финальный production-билд). Основное ядро, брокеры безопасности, система политик, мульти-аккаунт ротация, редактор CodeMirror 6, LSP, MCP, Remote Core и экспериментальный Project/Space mode реализованы и покрыты 23 модульными и интеграционными наборами тестов, а финальная сквозная сборка UI-связок и live-проверки продолжаются.

---

## ✨ Визуальная система: Obsidian & Opal Liquid Glass

Интерфейс построен как **macOS Zen Workbench** в стиле macOS Tahoe / iOS 26 *Liquid Glass* с разделением на три оптических слоя (`Obsidian Canvas` → `Liquid Glass` капсулы → матовые карточки кода и Diff) при **100% соблюдении `sandbox: true`, `contextIsolation: true` и строгого CSP без `unsafe-eval`**:

<p align="center">
  <img src="./docs/assets/screenshot-workbench.png" alt="PerKilo Main Workbench — Obsidian & Opal Liquid Glass" width="90%" />
</p>

### Встроенный Split Editor & Diff Stage (CodeMirror 6 в ShadowRoot)
<p align="center">
  <img src="./docs/assets/screenshot-editor-stage.png" alt="PerKilo Split Editor Stage" width="90%" />
</p>

### Настройки, аккаунты и политика безопасности
<p align="center">
  <img src="./docs/assets/screenshot-settings.png" alt="PerKilo Settings & Security Policy" width="90%" />
</p>

---

## 🛡 Архитектура безопасности (Zero-Trust Workbench)

В отличие от классических расширений, имеющих прямой доступ к Node.js и файловой системе из Webview, **PerKilo** разделён на **три изолированных процесса**:

1. **Renderer (`apps/desktop/src/renderer/`)** — `sandbox: true`, `nodeIntegration: false`, строгий `Content-Security-Policy`, только типизированный preload-мост.
2. **Main Process (`apps/desktop/src/main/`)** — владеет окном, Keychain (`@perkilo/secrets` + одноразовый `SessionLease`), политикой навигации и управлением `utilityProcess`.
3. **Worker (`apps/desktop/src/worker/`)** — запускает агентный цикл (`@perkilo/agent`), не имея прямого доступа к сырым секретам; все файловые и shell-операции проходят через **FileBroker** (`@perkilo/host-files`), **ShellRunner** (`@perkilo/host-processes`) и **Policy Evaluator** (`@perkilo/policy`).

### Ключевые подсистемы (`packages/`)
- **`@perkilo/protocol`** — строгие схемы сообщений, `ApprovalRegistry` с привязкой `argsHash` и `redactSecrets` / `containsSecretLeak`.
- **`@perkilo/policy`** — правила `allow`/`ask`/`deny`, парсер shell-команд, защита от `symlink`-побега и `Full Auto` без обхода запретов.
- **`@perkilo/secrets` & `@perkilo/accounts`** — хранение токенов в macOS Keychain, одноразовая аренда `SessionLease`, изолированный логин, ротация аккаунтов с RPM-окнами и jitter-backoff.
- **`@perkilo/models/*`** — каталог моделей с SHA-256 проверкой и bundled fallback, 9 режимов вычислений, ролевой `Model Routing` и кросс-ревью.
- **`@perkilo/documents`, `@perkilo/editor-actions`, `@perkilo/language-services`** — единый источник `dirty`-буферов (`DocumentService`), CodeMirror 6 Split Stage, `Cmd+I` Quick Edit и stdio LSP (`LspManager`).
- **`@perkilo/context`, `@perkilo/history`, `@perkilo/recovery`, `@perkilo/orchestration`** — `@mentions`, `repoMap`, `compaction`, `SessionJournal` с карантином битых записей и восстановлением без авто-повтора побочных эффектов.
- **`@perkilo/mcp` & `@perkilo/remote`** — каталог и OAuth PKCE для MCP-серверов, а также двунаправленный Remote Core (`unix://` / `wss://`) при строгой локальности Perplexity-сессии.
- **`@perkilo/project-space`** *(Experimental)* — синхронизация workspace с Perplexity Space по явному согласию (`consent`), с фильтрацией секретов по пути и содержимому, поддержкой `dirty`-буферов и чётким разделением локального `reset` от удалённого удаления.

---

## 🧪 Проверка и тесты

Все модули покрыты тестами `node --test`, статическим анализом ESLint и проверкой типов `tsc --checkJs`:

```bash
npm install --ignore-scripts
npm run lint
npm run typecheck
npm run test:desktop
npm run test:files
npm run test:project-space
```

---

## 📜 Лицензия и атрибуция

Распространяется под лицензией **MIT**.  
Проект является форк-развитием и архитектурным переосмыслением [MRX7999/PerplexiCode-Kilo](https://github.com/MRX7999/PerplexiCode-Kilo) (оригинальный код: Copyright © 2026 yuki-20, Copyright © 2026 MRX7999). Подробная карта происхождения и атрибуции модулей зафиксирована в [`docs/provenance.md`](./docs/provenance.md).
