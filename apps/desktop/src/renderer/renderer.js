/* global HTMLSelectElement, HTMLTextAreaElement, Event, Node */
import { renderDiffPreview } from './diff-view.js';
import { initEditorWorkspace } from './editor-workspace.js';
import {
  AGENT_MODE_ORDER,
  applyUiLanguage,
  formatUiNumber,
  getAvailabilityReasonLabel,
  getComputeModeLabel,
  getHeroPromptTemplate,
  getModeLabel,
  getModeMeta,
  getPermissionLabel,
  getPolicyPresetMeta,
  getRoleLabel,
  onLanguageChange,
  t,
} from './i18n.js';
import { initWave3Ui } from './wave3-ui.js';
import { renderSafeMarkdown } from './markdown.js';
import { createUiStore } from './state-store.js';

const store = createUiStore();

const statusBadge = document.getElementById('status-badge');
const policySummaryEl = document.getElementById('policy-summary');
const workerPidEl = document.getElementById('worker-pid');
const protocolVersionEl = document.getElementById('protocol-version');
const tokenCounterText = document.getElementById('token-counter-text');
const projectRootEl = document.getElementById('project-root');
const projectShortNameEl = document.getElementById('project-short-name');
const projectPopover = document.getElementById('project-popover');
const toggleProjectPopoverBtn = document.getElementById('toggle-project-popover-btn');
const closeProjectPopoverBtn = document.getElementById('close-project-popover-btn');
const togglePolicyPillBtn = document.getElementById('toggle-policy-pill-btn');
const projectPathInput = document.getElementById('project-path-input');
const switchProjectBtn = document.getElementById('switch-project-btn');
const pickProjectBtn = document.getElementById('pick-project-btn');

const crashBanner = document.getElementById('crash-banner');
const crashMessageEl = document.getElementById('crash-message');
const restartBtn = document.getElementById('restart-btn');

const tabButtons = /** @type {HTMLButtonElement[]} */ ([...document.querySelectorAll('.rail-nav [role="tab"]')]);
const roadmapButtons = /** @type {HTMLButtonElement[]} */ ([...document.querySelectorAll('.rail-btn-roadmap')]);
const tabPanels = {
  chat: document.getElementById('panel-chat'),
  history: document.getElementById('panel-history'),
  settings: document.getElementById('panel-settings'),
};

const chatScroll = document.getElementById('chat-scroll');
const emptyHero = document.getElementById('empty-hero');
const approvalRegion = document.getElementById('approval-region');
const chatFeed = document.getElementById('chat-feed');
const retryBar = document.getElementById('retry-bar');
const manualRetryBtn = document.getElementById('manual-retry-btn');

const composerCapsule = document.querySelector('.composer-capsule');
const attachContextBtn = document.getElementById('attach-context-btn');
const enhancePromptBtn = document.getElementById('enhance-prompt-btn');
const quickVoiceHintBtn = document.getElementById('quick-voice-hint-btn');
const triggerDemoDiffBtn = document.getElementById('trigger-demo-diff-btn');

const modeSelect = document.getElementById('mode-select');
const composerModeBtn = document.getElementById('composer-mode-btn');
const composerModeLabel = document.getElementById('composer-mode-label');
const composerModeMenu = document.getElementById('composer-mode-menu');

const composerModelBtn = document.getElementById('composer-model-btn');
const composerModelLabel = document.getElementById('composer-model-label');
const composerThinkingDot = document.getElementById('composer-thinking-dot');
const composerModelMenu = document.getElementById('composer-model-menu');
const composerModelOptions = document.getElementById('composer-model-options');
const composerOpenFullModelsBtn = document.getElementById('composer-open-full-models-btn');

const composerPolicyBtn = document.getElementById('composer-policy-btn');
const composerPolicyIcon = document.getElementById('composer-policy-icon');
const composerPolicyLabel = document.getElementById('composer-policy-label');
const composerPolicyMenu = document.getElementById('composer-policy-menu');
const composerPolicyOptions = document.getElementById('composer-policy-options');

const permissionModeSelect = document.getElementById('permission-mode-select');
const fullAutoCheckbox = document.getElementById('full-auto-checkbox');

const runForm = document.getElementById('run-form');
const promptInput = document.getElementById('prompt-input');
const runBtn = document.getElementById('run-btn');
const cancelBtn = document.getElementById('cancel-btn');

const refreshHistoryBtn = document.getElementById('refresh-history-btn');
const clearHistoryBtn = document.getElementById('clear-history-btn');
const historyList = document.getElementById('history-list');
const historyDetail = document.getElementById('history-detail');

const settingsForm = document.getElementById('settings-form');
const settingLanguage = document.getElementById('setting-language');
const settingMode = document.getElementById('setting-mode');
const settingPermissionMode = document.getElementById('setting-permission-mode');
const settingMaxReadLines = document.getElementById('setting-max-read-lines');
const settingCommandTimeout = document.getElementById('setting-command-timeout');
const aaEnabled = document.getElementById('aa-enabled');
const aaRead = document.getElementById('aa-read');
const aaWrite = document.getElementById('aa-write');
const aaExecute = document.getElementById('aa-execute');
const aaMcp = document.getElementById('aa-mcp');
const settingsStatus = document.getElementById('settings-status');
const toastEl = document.getElementById('toast');

// Разделы настроек и управление моделями/параметрами/routing
const settingsTabGeneral = document.getElementById('settings-tab-general');
const settingsTabModels = document.getElementById('settings-tab-models');
const settingsSectionGeneral = document.getElementById('settings-section-general');
const settingsSectionModels = document.getElementById('settings-section-models');
const catalogBadgeEl = document.getElementById('catalog-badge');
const openAccountsSheetBtn = document.getElementById('open-accounts-sheet-btn');
const accountsCountBadgeEl = document.getElementById('accounts-count-badge');
const modelThinkingToggle = document.getElementById('model-thinking-toggle');
const webSearchSegment = document.getElementById('web-search-segment');
const computeModeSelect = document.getElementById('compute-mode-select');
const modelSearchInput = document.getElementById('model-search-input');
const refreshCatalogBtn = document.getElementById('refresh-catalog-btn');
const modelListEl = document.getElementById('model-list');
const routingEnabledToggle = document.getElementById('routing-enabled-toggle');
const resetRoutingBtn = document.getElementById('reset-routing-btn');
const routingRolesListEl = document.getElementById('routing-roles-list');

const accountsSheetBackdrop = document.getElementById('accounts-sheet-backdrop');
const closeAccountsSheetBtn = document.getElementById('close-accounts-sheet-btn');
const accountsKeychainStatusEl = document.getElementById('accounts-keychain-status');
const rotationStrategySelect = document.getElementById('rotation-strategy-select');
const rotationRpmInput = document.getElementById('rotation-rpm-input');
const accountsListEl = document.getElementById('accounts-list');
const isolatedLoginBtn = document.getElementById('isolated-login-btn');
const addAccountForm = document.getElementById('add-account-form');
const addAccountAliasInput = document.getElementById('add-account-alias');
const addAccountTokenInput = document.getElementById('add-account-token');
const addAccountCsrfInput = document.getElementById('add-account-csrf');
const pickImportFileBtn = document.getElementById('pick-import-file-btn');
const importPreviewPanel = document.getElementById('import-preview-panel');
const importPreviewSummaryEl = document.getElementById('import-preview-summary');
const confirmImportBtn = document.getElementById('confirm-import-btn');

/** @type {{ sourcePath: string, sha256: string, preview?: any } | null} */
let pendingImportSource = null;
/** @type {string | null} */
let pendingDeleteAccountId = null;

/** @type {ReturnType<typeof setTimeout> | null} */
let toastTimer = null;

/**
 * @param {HTMLElement | null} el
 */
function clearChildren(el) {
  if (!el) return;
  while (el.firstChild) el.removeChild(el.firstChild);
}

/**
 * @param {string} message
 */
function showToast(message) {
  if (!toastEl) return;
  toastEl.textContent = message;
  toastEl.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl.classList.add('hidden');
  }, 3200);
}

/**
 * @param {string | null | undefined} fullPath
 * @returns {string}
 */
function extractProjectName(fullPath) {
  if (!fullPath || fullPath === '—') return 'perkilo-app';
  const normalized = String(fullPath).replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  const base = idx >= 0 ? normalized.slice(idx + 1) || normalized : normalized;
  return base === 'app' ? 'perkilo-app' : base;
}

/**
 * @returns {string}
 */
function getCurrentModeSlug() {
  if (modeSelect instanceof HTMLSelectElement && AGENT_MODE_ORDER.includes(modeSelect.value)) {
    return modeSelect.value;
  }
  return 'code';
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const POLICY_PRESET_ORDER = /** @type {const} */ (['review', 'auto', 'turbo', 'plan']);

/**
 * Builds a clean outline SVG icon for each local permission preset without raw HTML strings.
 * @param {'review' | 'auto' | 'turbo' | 'plan' | string} presetId
 * @returns {SVGSVGElement}
 */
function createPolicySvgIcon(presetId) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 18 18');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');

  if (presetId === 'review') {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '4.2');
    rect.setAttribute('y', '8');
    rect.setAttribute('width', '9.6');
    rect.setAttribute('height', '7.2');
    rect.setAttribute('rx', '2');
    rect.setAttribute('stroke', 'currentColor');
    rect.setAttribute('stroke-width', '1.35');

    const shackle = document.createElementNS(SVG_NS, 'path');
    shackle.setAttribute('d', 'M6.2 8V5.8a2.8 2.8 0 0 1 5.6 0V8');
    shackle.setAttribute('stroke', 'currentColor');
    shackle.setAttribute('stroke-width', '1.35');
    shackle.setAttribute('stroke-linecap', 'round');

    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', '9');
    dot.setAttribute('cy', '11.6');
    dot.setAttribute('r', '1');
    dot.setAttribute('fill', 'currentColor');

    svg.append(rect, shackle, dot);
    return svg;
  }

  if (presetId === 'plan') {
    const docRect = document.createElementNS(SVG_NS, 'rect');
    docRect.setAttribute('x', '4.2');
    docRect.setAttribute('y', '2.8');
    docRect.setAttribute('width', '9.6');
    docRect.setAttribute('height', '12.4');
    docRect.setAttribute('rx', '2');
    docRect.setAttribute('stroke', 'currentColor');
    docRect.setAttribute('stroke-width', '1.35');

    const lines = document.createElementNS(SVG_NS, 'path');
    lines.setAttribute('d', 'M6.8 6.6h4.4M6.8 9.2h4.4M6.8 11.8h2.6');
    lines.setAttribute('stroke', 'currentColor');
    lines.setAttribute('stroke-width', '1.3');
    lines.setAttribute('stroke-linecap', 'round');

    svg.append(docRect, lines);
    return svg;
  }

  // Shield outline for 'auto' and 'turbo'
  const shield = document.createElementNS(SVG_NS, 'path');
  shield.setAttribute('d', 'M9 2.3 14.3 4.4v4.3c0 3.4-2.2 5.8-5.3 6.9-3.1-1.1-5.3-3.5-5.3-6.9V4.4L9 2.3Z');
  shield.setAttribute('stroke', 'currentColor');
  shield.setAttribute('stroke-width', '1.35');
  shield.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(shield);

  if (presetId === 'turbo') {
    const bang = document.createElementNS(SVG_NS, 'path');
    bang.setAttribute('d', 'M9 6v3.4');
    bang.setAttribute('stroke', 'currentColor');
    bang.setAttribute('stroke-width', '1.4');
    bang.setAttribute('stroke-linecap', 'round');

    const dot = document.createElementNS(SVG_NS, 'circle');
    dot.setAttribute('cx', '9');
    dot.setAttribute('cy', '11.9');
    dot.setAttribute('r', '0.85');
    dot.setAttribute('fill', 'currentColor');
    svg.append(bang, dot);
  }

  return svg;
}

/**
 * @returns {SVGSVGElement}
 */
function createCheckmarkSvg() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const p = document.createElementNS(SVG_NS, 'path');
  p.setAttribute('d', 'm3.5 8.3 3 3 6-6.2');
  p.setAttribute('stroke', 'currentColor');
  p.setAttribute('stroke-width', '1.5');
  p.setAttribute('stroke-linecap', 'round');
  p.setAttribute('stroke-linejoin', 'round');
  svg.appendChild(p);
  return svg;
}

/**
 * Maps `{ permissionMode, fullAuto }` to one of the 4 unified Local Permissions presets.
 * @param {string | undefined} perm
 * @param {boolean | undefined} fullAuto
 * @returns {'review' | 'auto' | 'turbo' | 'plan'}
 */
function mapPolicyToPreset(perm, fullAuto) {
  if (fullAuto || perm === 'bypassPermissions') return 'turbo';
  if (perm === 'acceptEdits') return 'auto';
  if (perm === 'plan') return 'plan';
  return 'review';
}

/**
 * @returns {'review' | 'auto' | 'turbo' | 'plan'}
 */
function getCurrentPolicyPreset() {
  const perm = permissionModeSelect instanceof HTMLSelectElement ? permissionModeSelect.value : 'default';
  const fa = fullAutoCheckbox instanceof HTMLInputElement ? fullAutoCheckbox.checked : false;
  return mapPolicyToPreset(perm, fa);
}

/**
 * Closes one or all inline Composer dropdown menus (`mode`, `model`, `policy`).
 * @param {'mode' | 'model' | 'policy' | 'all'} [which]
 */
function closeComposerMenus(which = 'all') {
  if ((which === 'all' || which === 'mode') && composerModeMenu && composerModeBtn) {
    composerModeMenu.classList.add('hidden');
    composerModeBtn.classList.remove('is-open');
    composerModeBtn.setAttribute('aria-expanded', 'false');
  }
  if ((which === 'all' || which === 'model') && composerModelMenu && composerModelBtn) {
    composerModelMenu.classList.add('hidden');
    composerModelBtn.classList.remove('is-open');
    composerModelBtn.setAttribute('aria-expanded', 'false');
  }
  if ((which === 'all' || which === 'policy') && composerPolicyMenu && composerPolicyBtn) {
    composerPolicyMenu.classList.add('hidden');
    composerPolicyBtn.classList.remove('is-open');
    composerPolicyBtn.setAttribute('aria-expanded', 'false');
  }
}

function closeContextPopoverSafe() {
  const ctxPop = document.getElementById('context-popover');
  const ctxBtn = document.getElementById('toggle-context-popover-btn');
  ctxPop?.classList.add('hidden');
  ctxBtn?.setAttribute('aria-expanded', 'false');
}

/**
 * @param {'mode' | 'model' | 'policy'} kind
 * @param {boolean} [forceState]
 */
function toggleComposerMenu(kind, forceState) {
  const menu = kind === 'mode'
    ? composerModeMenu
    : (kind === 'model' ? composerModelMenu : composerPolicyMenu);
  const btn = kind === 'mode'
    ? composerModeBtn
    : (kind === 'model' ? composerModelBtn : composerPolicyBtn);
  if (!menu || !btn) return;
  const shouldOpen = typeof forceState === 'boolean' ? forceState : menu.classList.contains('hidden');
  if (shouldOpen) {
    for (const other of /** @type {const} */ (['mode', 'model', 'policy'])) {
      if (other !== kind) closeComposerMenus(other);
    }
    toggleProjectPopover(false);
    closeContextPopoverSafe();
    if (kind === 'mode') renderComposerModePicker();
    else if (kind === 'model') renderComposerModelPicker();
    else renderComposerPolicyPicker();
  }
  menu.classList.toggle('hidden', !shouldOpen);
  btn.classList.toggle('is-open', shouldOpen);
  btn.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
}

/**
 * @param {boolean} [forceState]
 */
function toggleProjectPopover(forceState) {
  if (!projectPopover || !toggleProjectPopoverBtn) return;
  const shouldOpen = typeof forceState === 'boolean'
    ? forceState
    : projectPopover.classList.contains('hidden');
  if (shouldOpen) {
    closeComposerMenus('all');
    closeContextPopoverSafe();
  }
  projectPopover.classList.toggle('hidden', !shouldOpen);
  toggleProjectPopoverBtn.setAttribute('aria-expanded', shouldOpen ? 'true' : 'false');
}

/**
 * Switches between sub-sections inside `#panel-settings` (`general` vs `models`).
 * @param {'general' | 'models'} section
 */
function switchSettingsSection(section) {
  const isModels = section === 'models';
  settingsTabGeneral?.classList.toggle('is-active', !isModels);
  settingsTabModels?.classList.toggle('is-active', isModels);
  settingsSectionGeneral?.classList.toggle('hidden', isModels);
  settingsSectionModels?.classList.toggle('hidden', !isModels);
}

function openModelsSettingsSection() {
  closeComposerMenus('all');
  toggleProjectPopover(false);
  switchTab('settings');
  switchSettingsSection('models');
}

/**
 * @param {boolean} [forceState]
 */
function toggleAccountsSheet(forceState) {
  if (!accountsSheetBackdrop) return;
  const shouldOpen = typeof forceState === 'boolean'
    ? forceState
    : accountsSheetBackdrop.classList.contains('hidden');
  if (shouldOpen) {
    closeComposerMenus('all');
    pendingDeleteAccountId = null;
    void refreshAccountsState();
  }
  accountsSheetBackdrop.classList.toggle('hidden', !shouldOpen);
}

function autoResizePrompt() {
  if (!(promptInput instanceof HTMLTextAreaElement)) return;
  promptInput.rows = 1;
  const computedRows = Math.ceil((promptInput.scrollHeight - 2) / 22);
  const lineCount = Math.min(5, Math.max(1, computedRows || promptInput.value.split('\n').length));
  promptInput.rows = lineCount;
  composerCapsule?.classList.toggle('is-multiline', lineCount > 1);
}

/**
 * Translates static `<select>` option labels whenever language changes.
 */
function syncLocalizedSelectOptions() {
  for (const sel of [modeSelect, settingMode]) {
    if (!(sel instanceof HTMLSelectElement)) continue;
    for (const opt of sel.options) {
      opt.textContent = getModeLabel(opt.value);
    }
  }
  for (const sel of [permissionModeSelect, settingPermissionMode]) {
    if (!(sel instanceof HTMLSelectElement)) continue;
    for (const opt of sel.options) {
      opt.textContent = getPermissionLabel(opt.value);
    }
  }
}

/**
 * Updates the mode pill inside Composer and the Mode dropdown options.
 */
function renderComposerModePicker() {
  const activeMode = getCurrentModeSlug();
  if (composerModeLabel) {
    composerModeLabel.textContent = getModeLabel(activeMode);
  }
  if (!composerModeMenu) return;
  clearChildren(composerModeMenu);

  for (const slug of AGENT_MODE_ORDER) {
    const meta = getModeMeta(slug);
    const isSelected = slug === activeMode;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = isSelected ? 'composer-menu-item is-selected' : 'composer-menu-item';
    btn.setAttribute('role', 'option');
    btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    btn.dataset.modeOption = slug;

    const topRow = document.createElement('div');
    topRow.className = 'composer-menu-item-top';

    const title = document.createElement('span');
    title.className = 'composer-menu-item-title';
    title.textContent = meta.label;

    const tag = document.createElement('span');
    tag.className = 'composer-menu-item-tag';
    tag.textContent = meta.tag;

    const check = document.createElement('span');
    check.className = 'composer-menu-check';
    check.setAttribute('aria-hidden', 'true');
    check.textContent = isSelected ? '✓' : '';

    topRow.append(title, tag, check);

    const desc = document.createElement('span');
    desc.className = 'composer-menu-item-desc';
    desc.textContent = meta.desc;

    btn.append(topRow, desc);
    btn.addEventListener('click', () => {
      closeComposerMenus('mode');
      void setAgentMode(slug, { notifyBackend: true, showFeedback: true });
    });

    composerModeMenu.appendChild(btn);
  }
}

/**
 * Applies a unified Local Permissions preset (`review`, `auto`, `turbo`, `plan`)
 * and renders the single Composer policy button + dropdown.
 * @param {'review' | 'auto' | 'turbo' | 'plan'} presetId
 */
function applyPolicyPreset(presetId) {
  if (permissionModeSelect instanceof HTMLSelectElement && fullAutoCheckbox instanceof HTMLInputElement) {
    if (presetId === 'auto') {
      permissionModeSelect.value = 'acceptEdits';
      fullAutoCheckbox.checked = false;
    } else if (presetId === 'turbo') {
      permissionModeSelect.value = 'bypassPermissions';
      fullAutoCheckbox.checked = true;
    } else if (presetId === 'plan') {
      permissionModeSelect.value = 'plan';
      fullAutoCheckbox.checked = false;
    } else {
      permissionModeSelect.value = 'default';
      fullAutoCheckbox.checked = false;
    }
  }
  renderComposerPolicyPicker();
  updatePolicySummary();
}

function renderComposerPolicyPicker() {
  const activePreset = getCurrentPolicyPreset();
  const activeMeta = getPolicyPresetMeta(activePreset);
  const savedSettings = store.getState().settings;
  const defaultPreset = mapPolicyToPreset(savedSettings?.permissionMode, savedSettings?.fullAuto);

  if (composerPolicyLabel) {
    composerPolicyLabel.textContent = activeMeta.shortLabel;
  }
  if (composerPolicyIcon) {
    clearChildren(composerPolicyIcon);
    composerPolicyIcon.appendChild(createPolicySvgIcon(activePreset));
  }

  if (!composerPolicyOptions) return;
  clearChildren(composerPolicyOptions);

  for (const presetId of POLICY_PRESET_ORDER) {
    const meta = getPolicyPresetMeta(presetId);
    const isSelected = presetId === activePreset;
    const isFromSettings = presetId === defaultPreset;

    const row = document.createElement('button');
    row.type = 'button';
    row.className = isSelected ? 'policy-option-row is-selected' : 'policy-option-row';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    row.dataset.policyOption = presetId;

    const iconWrap = document.createElement('span');
    iconWrap.className = 'policy-option-icon';
    iconWrap.appendChild(createPolicySvgIcon(presetId));

    const body = document.createElement('div');
    body.className = 'policy-option-body';

    const header = document.createElement('div');
    header.className = 'policy-option-header';

    const title = document.createElement('span');
    title.className = 'policy-option-title';
    title.textContent = meta.title;
    header.appendChild(title);

    if (isFromSettings) {
      const fromChip = document.createElement('span');
      fromChip.className = 'policy-from-settings-chip';
      fromChip.textContent = `${t('policy.fromSettings')} ⓘ`;
      header.appendChild(fromChip);
    }

    const desc = document.createElement('span');
    desc.className = 'policy-option-desc';
    desc.textContent = meta.desc;

    body.append(header, desc);

    const checkWrap = document.createElement('span');
    checkWrap.className = 'policy-option-check';
    if (isSelected) {
      checkWrap.appendChild(createCheckmarkSvg());
    }

    row.append(iconWrap, body, checkWrap);
    row.addEventListener('click', () => {
      closeComposerMenus('policy');
      applyPolicyPreset(presetId);
    });

    composerPolicyOptions.appendChild(row);
  }
}

/**
 * Updates the model pill inside Composer and its quick-picker list.
 */
function renderComposerModelPicker() {
  const ms = store.getState().modelsState;
  const sel = ms?.selection ?? { baseModelId: 'turbo', thinking: false };
  const eff = ms?.effectiveRoute;

  const selectedModelEntry = (ms?.models ?? []).find((/** @type {any} */ m) => m.id === sel.baseModelId);
  const pillText = eff?.label || selectedModelEntry?.label || t('models.defaultLabel');

  if (composerModelLabel) {
    composerModelLabel.textContent = pillText;
  }
  if (composerThinkingDot) {
    composerThinkingDot.classList.toggle('hidden', !sel.thinking);
  }

  if (!composerModelOptions) return;
  clearChildren(composerModelOptions);

  const models = (ms?.models ?? []).filter(
    (/** @type {any} */ m) => m.surfaced || m.id === sel.baseModelId
  );

  for (const m of models.slice(0, 14)) {
    const isSelected = m.id === sel.baseModelId;
    const row = document.createElement('button');
    row.type = 'button';
    row.className = isSelected
      ? 'composer-menu-item composer-model-item is-selected'
      : 'composer-menu-item composer-model-item';
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    row.dataset.modelOption = m.id;

    const topRow = document.createElement('div');
    topRow.className = 'composer-menu-item-top';

    const statusDot = document.createElement('span');
    const avState = m.availability?.state ?? 'unverified';
    statusDot.className = `model-avail-dot is-${avState}`;
    statusDot.setAttribute('aria-hidden', 'true');

    const title = document.createElement('span');
    title.className = 'composer-menu-item-title';
    title.textContent = m.label;

    const tier = document.createElement('span');
    tier.className = 'composer-menu-item-tag';
    tier.textContent = String(m.requiredPlan ?? 'free').toUpperCase();

    const check = document.createElement('span');
    check.className = 'composer-menu-check';
    check.setAttribute('aria-hidden', 'true');
    check.textContent = isSelected ? '✓' : '';

    topRow.append(statusDot, title, tier, check);
    row.appendChild(topRow);

    row.addEventListener('click', () => {
      closeComposerMenus('model');
      void updateModelSelectionSafe({ baseModelId: m.id });
    });

    composerModelOptions.appendChild(row);
  }
}

/**
 * Switches the active agent mode across Composer, Tahoe Status Island, Settings, and Orchestrator IPC.
 * @param {string} modeSlug
 * @param {{ notifyBackend?: boolean, showFeedback?: boolean }} [opts]
 */
async function setAgentMode(modeSlug, opts = {}) {
  const normalized = AGENT_MODE_ORDER.includes(modeSlug) ? modeSlug : 'code';
  if (modeSelect instanceof HTMLSelectElement) {
    modeSelect.value = normalized;
  }
  if (settingMode instanceof HTMLSelectElement) {
    settingMode.value = normalized;
  }

  renderComposerModePicker();
  updatePolicySummary();

  if (opts.notifyBackend && window.perkilo) {
    await Promise.all([
      window.perkilo.switchOrchestrationMode?.(normalized, true),
      window.perkilo.updateSettings?.({ mode: normalized }),
    ]);
    await refreshModelsState();
  }

  if (opts.showFeedback) {
    showToast(t('toast.modeSwitched', { mode: getModeLabel(normalized) }));
  }
}

/**
 * @param {string} url
 */
async function openExternalSafe(url) {
  if (!window.perkilo) return;
  const res = await window.perkilo.openExternal(url);
  if (!res?.ok) {
    showToast(res?.error?.message ?? t('toast.urlBlocked'));
  }
}

/**
 * @param {string} text
 */
async function copyCodeSafe(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(t('toast.codeCopied'));
  } catch {
    showToast(t('toast.clipboardUnavailable'));
  }
}

function updatePolicySummary() {
  if (!policySummaryEl) return;
  const modeSlug = getCurrentModeSlug();
  const modeLabel = getModeLabel(modeSlug);
  const perm = permissionModeSelect instanceof HTMLSelectElement ? permissionModeSelect.value : 'default';
  const isFullAuto = fullAutoCheckbox instanceof HTMLInputElement && fullAutoCheckbox.checked;
  const permSuffix = perm !== 'default' ? ` · ${getPermissionLabel(perm)}` : '';
  const autoSuffix = isFullAuto ? t('island.autoTag') : '';

  const modelsState = store.getState().modelsState;
  const eff = modelsState?.effectiveRoute;
  if (eff?.label) {
    const computeId = eff.route?.computeMode;
    const modeTag = computeId && computeId !== 'search'
      ? ` · ${getComputeModeLabel(computeId, computeId)}`
      : '';
    const routedTag = eff.routed ? t('island.routedTag') : '';
    policySummaryEl.textContent = `${eff.label}${modeTag}${routedTag} · ${modeLabel}${permSuffix}${autoSuffix}`;
    return;
  }
  policySummaryEl.textContent = `${t('models.defaultLabel')} · ${modeLabel}${permSuffix}${autoSuffix}`;
}

/**
 * @param {string} state
 * @returns {{ text: string, cls: string }}
 */
function availabilityBadgeInfo(state) {
  if (state === 'available') return { text: t('models.availAvailable'), cls: 'avail-badge is-available' };
  if (state === 'unverified') return { text: t('models.availUnverified'), cls: 'avail-badge is-unverified' };
  return { text: t('models.availUnavailable'), cls: 'avail-badge is-unavailable' };
}

function renderModelsUi() {
  renderComposerModelPicker();
  const ms = store.getState().modelsState;
  if (!ms) {
    updatePolicySummary();
    return;
  }
  updatePolicySummary();

  if (catalogBadgeEl && ms.catalogStatus) {
    const srcLabel = ms.catalogStatus.source === 'remote-verified'
      ? t('models.catalogRemote')
      : t('models.catalogBundled');
    catalogBadgeEl.textContent = `${srcLabel} · ${ms.catalogStatus.snapshotDate}`;
  }

  const sel = ms.selection ?? { baseModelId: 'turbo', thinking: false, webSearch: null };
  if (modelThinkingToggle instanceof HTMLInputElement) {
    modelThinkingToggle.checked = Boolean(sel.thinking);
  }

  if (webSearchSegment) {
    const wsToken = sel.webSearch === true ? 'true' : sel.webSearch === false ? 'false' : 'null';
    for (const btn of webSearchSegment.querySelectorAll('button[data-web-search]')) {
      if (btn instanceof HTMLElement) {
        btn.classList.toggle('is-active', btn.dataset.webSearch === wsToken);
      }
    }
  }

  if (computeModeSelect instanceof HTMLSelectElement) {
    clearChildren(computeModeSelect);
    for (const cm of ms.computeModes ?? []) {
      const opt = document.createElement('option');
      opt.value = cm.id;
      opt.textContent = getComputeModeLabel(cm.id, cm.label);
      computeModeSelect.appendChild(opt);
    }
    computeModeSelect.value = sel.computeMode || 'search';
  }

  if (modelListEl) {
    clearChildren(modelListEl);
    const query = modelSearchInput instanceof HTMLInputElement ? modelSearchInput.value.trim().toLowerCase() : '';
    const models = (ms.models ?? []).filter((/** @type {any} */ m) => {
      if (!query) return m.surfaced || m.id === sel.baseModelId;
      return `${m.label} ${m.id} ${m.category}`.toLowerCase().includes(query);
    });
    for (const m of models.slice(0, 60)) {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = m.id === sel.baseModelId ? 'model-row is-selected' : 'model-row';
      row.setAttribute('role', 'option');
      row.setAttribute('aria-selected', m.id === sel.baseModelId ? 'true' : 'false');

      const main = document.createElement('div');
      main.className = 'model-row-main';
      const title = document.createElement('span');
      title.className = 'model-row-title';
      title.textContent = m.label;
      const meta = document.createElement('span');
      meta.className = 'model-row-meta';

      const localizedReasons = Array.isArray(m.availability?.reasons) && m.availability.reasons.length > 0
        ? m.availability.reasons.map((/** @type {string} */ r, /** @type {number} */ idx) =>
            getAvailabilityReasonLabel(r, m.availability?.reasonLabels?.[idx] ?? r)
          )
        : (m.availability?.reasonLabels ?? []);
      const reasonsSuffix = localizedReasons.length ? ` · ${localizedReasons.join(', ')}` : '';
      const thinkingSuffix = m.supportsThinking ? ` · ${t('models.thinking')}` : '';
      meta.textContent = `${m.category} · ${String(m.requiredPlan ?? 'free').toUpperCase()}${thinkingSuffix}${reasonsSuffix}`;
      main.appendChild(title);
      main.appendChild(meta);

      const badges = document.createElement('div');
      badges.className = 'model-row-badges';
      const av = availabilityBadgeInfo(m.availability?.state ?? 'unavailable');
      const avBadge = document.createElement('span');
      avBadge.className = av.cls;
      avBadge.textContent = av.text;
      badges.appendChild(avBadge);

      row.appendChild(main);
      row.appendChild(badges);
      row.addEventListener('click', () => {
        void updateModelSelectionSafe({ baseModelId: m.id });
      });
      modelListEl.appendChild(row);
    }
  }

  const routing = ms.routing ?? { enabled: false, roles: {} };
  if (routingEnabledToggle instanceof HTMLInputElement) {
    routingEnabledToggle.checked = Boolean(routing.enabled);
  }
  if (routingRolesListEl) {
    clearChildren(routingRolesListEl);
    const surfacedModels = (ms.models ?? []).filter((/** @type {any} */ m) => m.surfaced);
    for (const roleMeta of ms.roles ?? []) {
      const row = document.createElement('div');
      row.className = 'routing-role-row';
      const label = document.createElement('span');
      label.className = 'routing-role-label';
      const localizedRole = getRoleLabel(roleMeta.id, roleMeta.shortLabel);
      label.textContent = localizedRole;
      const select = document.createElement('select');
      select.className = 'routing-role-select';
      select.setAttribute('aria-label', t('models.roleSelectAria', { role: localizedRole }));

      const inheritOpt = document.createElement('option');
      inheritOpt.value = '';
      inheritOpt.textContent = t('models.inheritPicker');
      select.appendChild(inheritOpt);
      for (const m of surfacedModels) {
        const opt = document.createElement('option');
        opt.value = m.id;
        opt.textContent = m.label;
        select.appendChild(opt);
      }
      const currentRule = routing.roles?.[roleMeta.id];
      select.value = currentRule?.modelId ?? '';
      select.addEventListener('change', () => {
        const nextModel = select.value;
        void updateModelRoutingSafe({
          action: 'setRole',
          role: roleMeta.id,
          rule: nextModel ? { modelId: nextModel } : null,
        });
      });

      row.appendChild(label);
      row.appendChild(select);
      routingRolesListEl.appendChild(row);
    }
  }
}

function renderAccountsUi() {
  const snap = store.getState().accountsSnapshot;
  const methods = store.getState().loginMethods;
  if (accountsCountBadgeEl && snap) {
    accountsCountBadgeEl.textContent = String(snap.accounts?.length ?? 0);
  }
  if (!snap) return;

  if (accountsKeychainStatusEl) {
    const rawKc = snap.keychain?.state ?? 'ok';
    const rawLive = methods?.liveGate?.status ?? 'not_checked';
    const kcKey = `accounts.kc.${rawKc}`;
    const liveKey = `accounts.live.${rawLive}`;
    const kcText = t(kcKey) !== kcKey ? t(kcKey) : rawKc;
    const liveText = t(liveKey) !== liveKey ? t(liveKey) : rawLive;
    accountsKeychainStatusEl.textContent = t('accounts.statusFormat', { kc: kcText, live: liveText });
  }
  if (rotationStrategySelect instanceof HTMLSelectElement && snap.rotation?.strategy) {
    rotationStrategySelect.value = snap.rotation.strategy;
  }
  if (rotationRpmInput instanceof HTMLInputElement && snap.rotation?.maxRequestsPerMinute) {
    rotationRpmInput.value = String(snap.rotation.maxRequestsPerMinute);
  }

  if (pendingImportSource?.preview && importPreviewSummaryEl) {
    const pr = pendingImportSource.preview;
    importPreviewSummaryEl.textContent = t('accounts.importSummary', {
      total: pr.total,
      newCount: pr.newCount,
      dupCount: pr.duplicateCount,
      invCount: pr.invalidCount,
    });
  }

  if (!accountsListEl) return;
  clearChildren(accountsListEl);
  const accounts = snap.accounts ?? [];
  if (accounts.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'account-card';
    empty.textContent = t('accounts.empty');
    accountsListEl.appendChild(empty);
    return;
  }

  for (const acc of accounts) {
    const card = document.createElement('div');
    card.className = 'account-card';

    const info = document.createElement('div');
    info.className = 'account-card-info';
    const title = document.createElement('div');
    title.className = 'account-card-title';
    title.textContent = `${acc.alias}${acc.isPreferred ? ' ★' : ''}`;
    const meta = document.createElement('div');
    meta.className = 'account-card-meta';
    meta.textContent = `${acc.status} · ${acc.plan} · ${acc.queriesToday ?? 0} ${t('accounts.queriesPerDay')} · Keychain: ${acc.credentialState}`;
    info.appendChild(title);
    info.appendChild(meta);

    const actions = document.createElement('div');
    actions.className = 'account-card-actions';

    const pinBtn = document.createElement('button');
    pinBtn.type = 'button';
    pinBtn.className = 'btn btn-glass btn-xs';
    pinBtn.textContent = acc.isPreferred ? t('accounts.unpin') : t('accounts.pin');
    pinBtn.addEventListener('click', () => {
      void handleSetPreferredAccount(acc.isPreferred ? null : acc.id);
    });

    const toggleBtn = document.createElement('button');
    toggleBtn.type = 'button';
    toggleBtn.className = 'btn btn-glass btn-xs';
    toggleBtn.textContent = acc.status === 'disabled' ? t('accounts.enable') : t('accounts.disable');
    toggleBtn.addEventListener('click', () => {
      void handleToggleAccount(acc.id);
    });

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    const isConfirming = pendingDeleteAccountId === acc.id;
    removeBtn.className = isConfirming ? 'btn btn-danger btn-xs' : 'btn btn-glass btn-xs';
    removeBtn.textContent = isConfirming ? t('accounts.confirmDelete') : t('accounts.delete');
    removeBtn.addEventListener('click', () => {
      if (pendingDeleteAccountId !== acc.id) {
        pendingDeleteAccountId = acc.id;
        renderAccountsUi();
        return;
      }
      pendingDeleteAccountId = null;
      void handleRemoveAccount(acc.id);
    });

    actions.appendChild(pinBtn);
    actions.appendChild(toggleBtn);
    actions.appendChild(removeBtn);
    card.appendChild(info);
    card.appendChild(actions);
    accountsListEl.appendChild(card);
  }
}

async function refreshModelsState() {
  if (!window.perkilo?.getModelsState) return;
  const res = await window.perkilo.getModelsState();
  if (res?.ok) {
    store.setModelsState(res);
    renderModelsUi();
  }
}

async function refreshAccountsState() {
  if (!window.perkilo?.getAccountsSnapshot) return;
  const res = await window.perkilo.getAccountsSnapshot();
  if (res?.ok) {
    store.setAccountsSnapshot(res.snapshot);
    store.setLoginMethods(res.loginMethods);
    renderAccountsUi();
  }
}

/** @param {Record<string, any>} patch */
async function updateModelSelectionSafe(patch) {
  const res = await window.perkilo.updateModelSelection(patch);
  if (res?.ok) {
    store.setModelsState(res);
    renderModelsUi();
  } else {
    showToast(res?.error?.message ?? t('toast.modelUpdateFailed'));
  }
}

/** @param {Record<string, any>} patch */
async function updateModelRoutingSafe(patch) {
  const res = await window.perkilo.updateModelRouting(patch);
  if (res?.ok) {
    store.setModelsState(res);
    renderModelsUi();
  } else {
    showToast(res?.error?.message ?? t('toast.routingUpdateFailed'));
  }
}

/** @param {string | null} id */
async function handleSetPreferredAccount(id) {
  const res = await window.perkilo.setPreferredAccount(id);
  if (res?.ok) {
    store.setAccountsSnapshot(res.snapshot);
    renderAccountsUi();
    void refreshModelsState();
  } else {
    showToast(res?.error?.message ?? t('toast.accountSelectFailed'));
  }
}

/** @param {string} id */
async function handleToggleAccount(id) {
  const res = await window.perkilo.toggleAccount(id);
  if (res?.ok) {
    store.setAccountsSnapshot(res.snapshot);
    renderAccountsUi();
    void refreshModelsState();
  } else {
    showToast(res?.error?.message ?? t('toast.accountToggleFailed'));
  }
}

/** @param {string} id */
async function handleRemoveAccount(id) {
  const res = await window.perkilo.removeAccount(id, true);
  if (res?.ok) {
    store.setAccountsSnapshot(res.snapshot);
    renderAccountsUi();
    void refreshModelsState();
    showToast(t('toast.accountRemoved'));
  } else {
    showToast(res?.error?.message ?? t('toast.accountRemoveFailed'));
  }
}

function updateTokenEstimate() {
  if (!tokenCounterText) return;
  const msgs = store.getState().messages;
  if (msgs.length === 0) return;
  const chars = msgs.reduce((acc, m) => acc + (m.text?.length ?? 0), 0);
  const estTokens = Math.max(128, Math.round(chars / 3.6) + 1420);
  clearChildren(tokenCounterText);
  const strong = document.createElement('strong');
  strong.textContent = formatUiNumber(estTokens);
  tokenCounterText.appendChild(strong);
  tokenCounterText.appendChild(document.createTextNode(` / ${formatUiNumber(128000)} ${t('island.tokensUnit')}`));
}

/**
 * @param {'chat' | 'history' | 'settings'} tab
 */
function switchTab(tab) {
  store.setActiveTab(tab);
  closeComposerMenus('all');
  for (const btn of tabButtons) {
    const isSelected = btn.dataset.tab === tab;
    btn.classList.toggle('is-active', isSelected);
    btn.setAttribute('aria-selected', isSelected ? 'true' : 'false');
    btn.setAttribute('tabindex', isSelected ? '0' : '-1');
  }
  for (const [key, panel] of Object.entries(tabPanels)) {
    if (!panel) continue;
    const active = key === tab;
    panel.classList.toggle('hidden', !active);
    panel.hidden = !active;
  }
  if (tab === 'history') {
    void refreshHistory();
  }
}

/**
 * @param {string} labelText
 * @returns {HTMLElement}
 */
function createAiBadge(labelText) {
  const pill = document.createElement('div');
  pill.className = 'ai-pill';
  const orb = document.createElement('span');
  orb.className = 'opal-orb';
  orb.setAttribute('aria-hidden', 'true');
  const text = document.createElement('span');
  text.textContent = labelText;
  pill.appendChild(orb);
  pill.appendChild(text);
  return pill;
}

/**
 * @param {string | undefined} rawOp
 * @returns {string}
 */
function formatOperationLabel(rawOp) {
  if (!rawOp) return '';
  const opKey = `approval.op.${rawOp}`;
  const translated = t(opKey);
  return translated !== opKey ? translated : rawOp;
}

function renderApprovals() {
  if (!approvalRegion) return;
  clearChildren(approvalRegion);

  const approvals = store.getState().pendingApprovals;
  approvalRegion.classList.toggle('hidden', approvals.length === 0);

  for (const item of approvals) {
    const opLabel = formatOperationLabel(item.operation);
    const card = document.createElement('article');
    card.className = 'approval-card';
    card.setAttribute('role', 'alertdialog');
    card.setAttribute('aria-label', t('approval.cardAria', { op: opLabel }));

    const title = document.createElement('strong');
    title.textContent = t('approval.title', { op: opLabel });
    card.appendChild(title);

    const meta = document.createElement('div');
    meta.className = 'approval-meta';

    const addMetaField = (/** @type {string} */ label, /** @type {string} */ value) => {
      const wrap = document.createElement('div');
      const lbl = document.createElement('span');
      lbl.textContent = `${label}: `;
      const code = document.createElement('code');
      code.textContent = value;
      wrap.appendChild(lbl);
      wrap.appendChild(code);
      meta.appendChild(wrap);
    };

    if (item.targetPath) addMetaField(t('approval.path'), String(item.targetPath));
    if (item.command) addMetaField(t('approval.command'), String(item.command));
    if (item.cwd) addMetaField(t('approval.cwd'), String(item.cwd));
    addMetaField(
      t('approval.policy'),
      t('approval.policyFormat', {
        source: item.policySource ?? 'default',
        mode: getModeLabel(item.mode ?? 'code'),
        perm: getPermissionLabel(item.permissionMode ?? 'default'),
        auto: item.fullAuto ? t('approval.yes') : t('approval.no'),
      })
    );
    card.appendChild(meta);

    if (item.operation === 'execute_command') {
      const warn = document.createElement('p');
      warn.className = 'sandbox-warning';
      warn.textContent = t('approval.sandboxWarn');
      card.appendChild(warn);
    }

    if (item.diff) {
      card.appendChild(renderDiffPreview(document, String(item.diff)));
    }

    const actions = document.createElement('div');
    actions.className = 'approval-actions';

    const approveBtn = document.createElement('button');
    approveBtn.type = 'button';
    approveBtn.className = 'btn btn-primary';
    approveBtn.textContent = t('approval.allow');
    approveBtn.addEventListener('click', () => void sendApprovalDecision(item, 'yes'));

    const rejectBtn = document.createElement('button');
    rejectBtn.type = 'button';
    rejectBtn.className = 'btn btn-danger';
    rejectBtn.textContent = t('approval.deny');
    rejectBtn.addEventListener('click', () => void sendApprovalDecision(item, 'no'));

    actions.appendChild(approveBtn);
    actions.appendChild(rejectBtn);
    card.appendChild(actions);
    approvalRegion.appendChild(card);
  }
}

/**
 * @param {Record<string, any>} item
 * @param {'yes' | 'no'} decision
 */
async function sendApprovalDecision(item, decision) {
  if (!window.perkilo) return;
  const res = await window.perkilo.respondApproval({
    approvalId: item.approvalId,
    sessionId: item.sessionId,
    canonicalProjectRoot: item.canonicalProjectRoot,
    operation: item.operation,
    argsHash: item.argsHash,
    decision,
  });
  if (res?.ok) {
    store.resolveApprovalLocally(item.approvalId);
    renderApprovals();
  } else {
    showToast(res?.error?.message ?? t('toast.approvalSendFailed'));
  }
}

function renderMessages() {
  if (!chatFeed) return;
  clearChildren(chatFeed);

  const state = store.getState();
  const hasContent = state.messages.length > 0 || state.pendingApprovals.length > 0;
  if (emptyHero) {
    emptyHero.classList.toggle('hidden', hasContent);
  }

  for (const msg of state.messages) {
    const card = document.createElement('article');
    card.className = `chat-msg chat-msg-${msg.role}`;

    const header = document.createElement('div');
    header.className = 'chat-msg-header';
    if (msg.role === 'assistant') {
      header.appendChild(createAiBadge('PerKilo AI'));
    } else if (msg.role === 'reasoning') {
      header.textContent = t('chat.role.reasoning');
    } else if (msg.role === 'system') {
      header.textContent = t('chat.role.system');
    } else if (msg.role === 'error') {
      header.textContent = t('chat.role.error');
    } else {
      header.textContent = t('chat.role.user');
    }
    card.appendChild(header);

    const body = document.createElement('div');
    body.className = 'chat-msg-body';
    if (msg.role === 'assistant' || msg.role === 'reasoning') {
      body.appendChild(
        renderSafeMarkdown(document, msg.text, {
          onOpenExternal: (url) => void openExternalSafe(url),
          onCopyCode: (code) => void copyCodeSafe(code),
          onRunCode: (_code, meta) => {
            if (promptInput instanceof HTMLTextAreaElement) {
              promptInput.value = t('chat.optimizeSnippet', { meta });
              autoResizePrompt();
              promptInput.focus();
            }
          },
        })
      );
    } else {
      body.textContent = msg.text;
    }
    card.appendChild(body);
    chatFeed.appendChild(card);
  }

  updateTokenEstimate();

  if (chatScroll) {
    chatScroll.scrollTop = hasContent ? chatScroll.scrollHeight : 0;
  }
  if (retryBar) {
    retryBar.classList.toggle('hidden', !state.canManualRetry || Boolean(state.workerState.activeRequestId));
  }
}

function renderWorkerState() {
  const ws = store.getState().workerState;
  if (statusBadge) {
    statusBadge.textContent = ws.status;
  }
  if (workerPidEl) workerPidEl.textContent = ws.workerPid ? String(ws.workerPid) : '—';
  if (protocolVersionEl) protocolVersionEl.textContent = ws.protocolVersion || '—';
  if (projectRootEl) projectRootEl.textContent = ws.canonicalProjectRoot || '—';
  if (projectShortNameEl) projectShortNameEl.textContent = extractProjectName(ws.canonicalProjectRoot);

  const isCrashed = ws.status === 'crashed';
  if (crashBanner) crashBanner.classList.toggle('hidden', !isCrashed);
  if (isCrashed && crashMessageEl && ws.lastError) {
    crashMessageEl.textContent = ws.lastError;
  }

  const isRunning = Boolean(ws.activeRequestId);
  if (runBtn instanceof HTMLButtonElement) {
    runBtn.disabled = ws.status !== 'ready';
    runBtn.classList.toggle('hidden', isRunning);
  }
  if (cancelBtn instanceof HTMLButtonElement) {
    cancelBtn.disabled = !isRunning;
    cancelBtn.classList.toggle('hidden', !isRunning);
  }
}

function renderHistory() {
  if (!historyList || !historyDetail) return;
  clearChildren(historyList);

  const { sessions, selectedSession } = store.getState();
  if (sessions.length === 0) {
    const empty = document.createElement('li');
    empty.textContent = t('history.empty');
    historyList.appendChild(empty);
  } else {
    for (const s of sessions) {
      const li = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'history-item-btn';
      btn.textContent = `${s.sessionId} (${s.lastOutcome ?? 'active'})`;
      btn.addEventListener('click', () => void loadSessionDetail(s.sessionId));
      li.appendChild(btn);
      historyList.appendChild(li);
    }
  }

  if (selectedSession) {
    historyDetail.textContent = JSON.stringify(selectedSession, null, 2);
  } else {
    historyDetail.textContent = t('history.selectPrompt');
  }
}

async function refreshHistory() {
  if (!window.perkilo) return;
  const res = await window.perkilo.listSessions();
  if (res?.ok) {
    store.setSessions(res.sessions);
    renderHistory();
  }
}

/**
 * @param {string} sessionId
 */
async function loadSessionDetail(sessionId) {
  if (!window.perkilo) return;
  const res = await window.perkilo.loadSession(sessionId);
  if (res?.ok) {
    store.setSelectedSession({
      sessionId: res.sessionId,
      snapshot: res.snapshot,
      events: res.events,
    });
    renderHistory();
  }
}

function applySettingsToForm() {
  const s = store.getState().settings;
  const lang = s.language === 'en' ? 'en' : 'ru';
  if (settingLanguage instanceof HTMLSelectElement) settingLanguage.value = lang;
  applyUiLanguage(lang);

  const targetMode = s.mode ?? 'code';
  if (settingMode instanceof HTMLSelectElement) settingMode.value = targetMode;
  if (modeSelect instanceof HTMLSelectElement) modeSelect.value = targetMode;
  if (settingPermissionMode instanceof HTMLSelectElement) settingPermissionMode.value = s.permissionMode ?? 'default';
  if (settingMaxReadLines instanceof HTMLInputElement) settingMaxReadLines.value = String(s.maxReadLines ?? 200);
  if (settingCommandTimeout instanceof HTMLInputElement) settingCommandTimeout.value = String(s.commandTimeoutSec ?? 30);
  if (permissionModeSelect instanceof HTMLSelectElement) permissionModeSelect.value = s.permissionMode ?? 'default';
  if (fullAutoCheckbox instanceof HTMLInputElement) fullAutoCheckbox.checked = Boolean(s.fullAuto);

  const aa = s.autoApprove ?? {};
  if (aaEnabled instanceof HTMLInputElement) aaEnabled.checked = Boolean(aa.enabled);
  if (aaRead instanceof HTMLInputElement) aaRead.checked = Boolean(aa.read);
  if (aaWrite instanceof HTMLInputElement) aaWrite.checked = Boolean(aa.write);
  if (aaExecute instanceof HTMLInputElement) aaExecute.checked = Boolean(aa.execute);
  if (aaMcp instanceof HTMLInputElement) aaMcp.checked = Boolean(aa.mcp);

  renderComposerModePicker();
  renderComposerModelPicker();
  renderComposerPolicyPicker();
  updatePolicySummary();
}

/**
 * @param {string} prompt
 */
async function startPromptRun(prompt) {
  if (!window.perkilo) return;
  const mode = getCurrentModeSlug();
  const permissionMode = permissionModeSelect instanceof HTMLSelectElement ? permissionModeSelect.value : 'default';
  const fullAuto = fullAutoCheckbox instanceof HTMLInputElement ? fullAutoCheckbox.checked : false;

  const res = await window.perkilo.startRun({
    prompt,
    mode,
    permissionMode,
    fullAuto,
    autoApprove: store.getState().settings.autoApprove,
  });

  if (res?.ok) {
    store.addUserRun(prompt, res.requestId);
    renderMessages();
    renderWorkerState();
  } else {
    showToast(res?.error?.message ?? t('toast.runStartFailed'));
  }
}

/**
 * Attaches keyboard navigation (ArrowUp/ArrowDown/Escape) inside a Composer listbox menu.
 * @param {HTMLElement | null} menuEl
 * @param {'mode' | 'model' | 'policy'} kind
 */
function wireMenuKeyboardNavigation(menuEl, kind) {
  menuEl?.addEventListener('keydown', (e) => {
    const items = /** @type {HTMLButtonElement[]} */ ([...menuEl.querySelectorAll('button[role="option"]')]);
    if (items.length === 0) return;
    const currentIdx = items.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(currentIdx + 1) % items.length]?.focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(currentIdx - 1 + items.length) % items.length]?.focus();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      closeComposerMenus(kind);
      const trigger = kind === 'mode'
        ? composerModeBtn
        : (kind === 'model' ? composerModelBtn : composerPolicyBtn);
      trigger?.focus();
    }
  });
}

async function init() {
  syncLocalizedSelectOptions();
  renderComposerModePicker();
  renderComposerModelPicker();
  renderComposerPolicyPicker();

  onLanguageChange(() => {
    syncLocalizedSelectOptions();
    renderComposerModePicker();
    renderComposerPolicyPicker();
    renderModelsUi();
    renderAccountsUi();
    renderApprovals();
    renderMessages();
    renderHistory();
    updatePolicySummary();
  });

  if (!window.perkilo) {
    showToast(t('toast.preloadMissing'));
    return;
  }
  initWave3Ui({ showToast });

  const editorWorkspace = initEditorWorkspace({
    api: window.perkilo,
    showToast,
    promptInput: promptInput instanceof HTMLTextAreaElement ? promptInput : null,
    modeSelect: modeSelect instanceof HTMLSelectElement ? modeSelect : null,
    onSelectMode: (mode) => setAgentMode(mode, { notifyBackend: true }),
    startPromptRun,
  });

  // Wire Hero Quick-Action Cards (2x2 grid)
  for (const card of document.querySelectorAll('[data-hero-card]')) {
    card.addEventListener('click', () => {
      if (!(card instanceof HTMLElement)) return;
      const cardId = card.dataset.heroCard ?? 'architect';
      const targetMode = card.dataset.targetMode ?? 'code';
      void setAgentMode(targetMode, { notifyBackend: true });

      if (promptInput instanceof HTMLTextAreaElement) {
        const template = getHeroPromptTemplate(cardId);
        promptInput.value = template;
        autoResizePrompt();
        promptInput.focus();
        promptInput.setSelectionRange(template.length, template.length);
      }
    });
  }

  // Wire Hero Hints Bar
  for (const chip of document.querySelectorAll('[data-hero-hint]')) {
    chip.addEventListener('click', () => {
      if (!(chip instanceof HTMLElement)) return;
      const hint = chip.dataset.heroHint;
      if (hint === 'context') {
        attachContextBtn?.click();
      } else if (hint === 'enhance') {
        if (promptInput instanceof HTMLTextAreaElement && promptInput.value.trim()) {
          enhancePromptBtn?.click();
        } else if (promptInput instanceof HTMLTextAreaElement) {
          promptInput.focus();
          showToast(t('toast.enterPromptToEnhance'));
        }
      } else if (hint === 'quick-edit') {
        void editorWorkspace.toggleEditorStage(true).then(() => {
          editorWorkspace.openQuickEditOverlay();
        });
      } else if (hint === 'editor') {
        void editorWorkspace.toggleEditorStage(true);
      }
    });
  }

  // Wire inline Composer Mode, Model & Policy pills
  composerModeBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleComposerMenu('mode');
  });
  composerModelBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleComposerMenu('model');
  });
  composerPolicyBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleComposerMenu('policy');
  });
  composerOpenFullModelsBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    openModelsSettingsSection();
  });
  wireMenuKeyboardNavigation(composerModeMenu, 'mode');
  wireMenuKeyboardNavigation(composerModelMenu, 'model');
  wireMenuKeyboardNavigation(composerPolicyMenu, 'policy');

  document.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof Node)) return;
    if (
      composerModeMenu
      && !composerModeMenu.classList.contains('hidden')
      && !composerModeMenu.contains(target)
      && !composerModeBtn?.contains(target)
    ) {
      closeComposerMenus('mode');
    }
    if (
      composerModelMenu
      && !composerModelMenu.classList.contains('hidden')
      && !composerModelMenu.contains(target)
      && !composerModelBtn?.contains(target)
    ) {
      closeComposerMenus('model');
    }
    if (
      composerPolicyMenu
      && !composerPolicyMenu.classList.contains('hidden')
      && !composerPolicyMenu.contains(target)
      && !composerPolicyBtn?.contains(target)
    ) {
      closeComposerMenus('policy');
    }
  });

  window.perkilo.onEvent((event) => {
    store.handleDesktopEvent(event);
    editorWorkspace.handleEvent(event);
    if (event?.kind === 'accounts-changed') {
      renderAccountsUi();
      void refreshModelsState();
    }
    renderWorkerState();
    renderApprovals();
    renderMessages();
  });

  const [stateRes, settingsRes] = await Promise.all([
    window.perkilo.getState(),
    window.perkilo.getSettings(),
  ]);

  if (stateRes?.ok) {
    store.applyWorkerState(stateRes.state);
  }
  if (settingsRes?.ok) {
    store.setSettings(settingsRes.settings);
    applySettingsToForm();
    if (settingsRes.settings?.mode) {
      void window.perkilo.switchOrchestrationMode?.(settingsRes.settings.mode, true);
    }
  }
  renderWorkerState();
  renderApprovals();
  renderMessages();
  void Promise.all([refreshAccountsState(), refreshModelsState()]);

  for (const btn of tabButtons) {
    btn.addEventListener('click', () => {
      const target = /** @type {'chat' | 'history' | 'settings'} */ (btn.dataset.tab ?? 'chat');
      switchTab(target);
    });
    btn.addEventListener('keydown', (e) => {
      const idx = tabButtons.indexOf(btn);
      let nextIdx = -1;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') nextIdx = (idx + 1) % tabButtons.length;
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') nextIdx = (idx - 1 + tabButtons.length) % tabButtons.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = tabButtons.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        const nextBtn = tabButtons[nextIdx];
        nextBtn.focus();
        switchTab(/** @type {'chat' | 'history' | 'settings'} */ (nextBtn.dataset.tab ?? 'chat'));
      }
    });
  }

  for (const btn of roadmapButtons) {
    btn.addEventListener('click', () => {
      showToast(btn.dataset.roadmap ?? t('toast.roadmapPending'));
    });
  }

  toggleProjectPopoverBtn?.addEventListener('click', () => toggleProjectPopover());
  closeProjectPopoverBtn?.addEventListener('click', () => toggleProjectPopover(false));
  togglePolicyPillBtn?.addEventListener('click', () => {
    openModelsSettingsSection();
  });
  settingsTabGeneral?.addEventListener('click', () => switchSettingsSection('general'));
  settingsTabModels?.addEventListener('click', () => switchSettingsSection('models'));
  openAccountsSheetBtn?.addEventListener('click', () => toggleAccountsSheet(true));
  closeAccountsSheetBtn?.addEventListener('click', () => toggleAccountsSheet(false));
  accountsSheetBackdrop?.addEventListener('click', (e) => {
    if (e.target === accountsSheetBackdrop) toggleAccountsSheet(false);
  });

  modelThinkingToggle?.addEventListener('change', () => {
    if (modelThinkingToggle instanceof HTMLInputElement) {
      void updateModelSelectionSafe({ thinking: modelThinkingToggle.checked });
    }
  });
  webSearchSegment?.addEventListener('click', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLElement)) return;
    const raw = target.dataset.webSearch;
    if (!raw) return;
    const value = raw === 'true' ? true : raw === 'false' ? false : null;
    void updateModelSelectionSafe({ webSearch: value });
  });
  computeModeSelect?.addEventListener('change', () => {
    if (computeModeSelect instanceof HTMLSelectElement) {
      void updateModelSelectionSafe({ computeMode: computeModeSelect.value });
    }
  });
  modelSearchInput?.addEventListener('input', () => renderModelsUi());
  refreshCatalogBtn?.addEventListener('click', async () => {
    const res = await window.perkilo.refreshModelCatalog();
    if (res?.ok) {
      store.setModelsState(res);
      renderModelsUi();
      const msg = res.result?.updated
        ? t('toast.catalogUpdated', { count: res.result.modelCount })
        : t('toast.catalogActive', {
            source: res.catalogStatus?.source === 'remote-verified'
              ? t('models.catalogRemote')
              : t('models.catalogBundled'),
            reason: res.result?.reason ?? 'ok',
          });
      showToast(msg);
    } else {
      showToast(res?.error?.message ?? t('toast.catalogUpdateFailed'));
    }
  });
  routingEnabledToggle?.addEventListener('change', () => {
    if (routingEnabledToggle instanceof HTMLInputElement) {
      void updateModelRoutingSafe({ action: 'setEnabled', enabled: routingEnabledToggle.checked });
    }
  });
  for (const btn of document.querySelectorAll('.routing-preset-btn')) {
    btn.addEventListener('click', () => {
      if (btn instanceof HTMLElement && btn.dataset.preset) {
        void updateModelRoutingSafe({ action: 'applyPreset', presetId: btn.dataset.preset });
      }
    });
  }
  resetRoutingBtn?.addEventListener('click', () => {
    void updateModelRoutingSafe({ action: 'resetRoles' });
  });

  rotationStrategySelect?.addEventListener('change', async () => {
    if (!(rotationStrategySelect instanceof HTMLSelectElement)) return;
    const res = await window.perkilo.setRotation({ strategy: rotationStrategySelect.value });
    if (res?.ok) store.setAccountsSnapshot(res.snapshot);
  });
  rotationRpmInput?.addEventListener('change', async () => {
    if (!(rotationRpmInput instanceof HTMLInputElement)) return;
    const rpm = Number(rotationRpmInput.value);
    if (!Number.isFinite(rpm) || rpm < 1) return;
    const res = await window.perkilo.setRotation({ maxRequestsPerMinute: rpm });
    if (res?.ok) store.setAccountsSnapshot(res.snapshot);
  });
  isolatedLoginBtn?.addEventListener('click', async () => {
    const res = await window.perkilo.addAccount({ method: 'isolated_session' });
    if (res?.ok) {
      store.setAccountsSnapshot(res.snapshot);
      renderAccountsUi();
      void refreshModelsState();
      showToast(t('toast.isolatedAdded'));
    } else if (res?.error?.code === 'ERR_CANCELLED') {
      showToast(t('toast.isolatedCancelled'));
    } else {
      showToast(t('toast.isolatedFailed'));
    }
  });
  addAccountForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!(addAccountTokenInput instanceof HTMLInputElement)) return;
    const sessionToken = addAccountTokenInput.value.trim();
    const alias = addAccountAliasInput instanceof HTMLInputElement ? addAccountAliasInput.value.trim() : '';
    const csrfToken = addAccountCsrfInput instanceof HTMLInputElement ? addAccountCsrfInput.value.trim() : '';
    if (!sessionToken) return;
    const res = await window.perkilo.addAccount({
      method: 'manual_entry',
      alias: alias || undefined,
      credentials: { sessionToken, csrfToken: csrfToken || undefined },
    });
    if (res?.ok) {
      addAccountTokenInput.value = '';
      if (addAccountCsrfInput instanceof HTMLInputElement) addAccountCsrfInput.value = '';
      if (addAccountAliasInput instanceof HTMLInputElement) addAccountAliasInput.value = '';
      store.setAccountsSnapshot(res.snapshot);
      renderAccountsUi();
      void refreshModelsState();
      showToast(t('toast.sessionSaved'));
    } else {
      showToast(res?.error?.message ?? t('toast.accountAddFailed'));
    }
  });
  pickImportFileBtn?.addEventListener('click', async () => {
    const res = await window.perkilo.previewLegacyImport({ pickFile: true });
    if (!res?.ok) {
      showToast(res?.error?.message ?? t('toast.importReadFailed'));
      return;
    }
    if (res.cancelled) return;
    pendingImportSource = {
      sourcePath: res.sourcePath,
      sha256: res.preview.sha256,
      preview: res.preview,
    };
    if (importPreviewSummaryEl) {
      importPreviewSummaryEl.textContent = t('accounts.importSummary', {
        total: res.preview.total,
        newCount: res.preview.newCount,
        dupCount: res.preview.duplicateCount,
        invCount: res.preview.invalidCount,
      });
    }
    importPreviewPanel?.classList.remove('hidden');
  });
  confirmImportBtn?.addEventListener('click', async () => {
    if (!pendingImportSource) return;
    const res = await window.perkilo.runLegacyImport({
      sourcePath: pendingImportSource.sourcePath,
      confirmed: true,
      expectedSha256: pendingImportSource.sha256,
    });
    if (res?.ok) {
      pendingImportSource = null;
      importPreviewPanel?.classList.add('hidden');
      store.setAccountsSnapshot(res.snapshot);
      renderAccountsUi();
      void refreshModelsState();
      showToast(t('toast.importedCount', { count: res.result.imported }));
    } else {
      showToast(res?.error?.message ?? t('toast.importFailed'));
    }
  });

  triggerDemoDiffBtn?.addEventListener('click', () => {
    switchTab('chat');
    void startPromptRun('__TEST_APPROVAL__');
  });

  attachContextBtn?.addEventListener('click', () => {
    if (!(promptInput instanceof HTMLTextAreaElement)) return;
    const prefix = promptInput.value && !promptInput.value.endsWith(' ') ? ' @' : '@';
    promptInput.value += prefix;
    autoResizePrompt();
    promptInput.focus();
    showToast(t('toast.contextMentionHint'));
  });

  quickVoiceHintBtn?.addEventListener('click', () => {
    if (promptInput instanceof HTMLTextAreaElement) {
      promptInput.focus();
    }
    showToast(t('toast.voiceHint'));
  });

  modeSelect?.addEventListener('change', () => {
    renderComposerModePicker();
    updatePolicySummary();
  });
  permissionModeSelect?.addEventListener('change', updatePolicySummary);
  fullAutoCheckbox?.addEventListener('change', updatePolicySummary);

  promptInput?.addEventListener('input', autoResizePrompt);

  runForm?.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!(promptInput instanceof HTMLTextAreaElement)) return;
    const prompt = promptInput.value.trim();
    if (!prompt) return;
    closeComposerMenus('all');
    promptInput.value = '';
    autoResizePrompt();
    void startPromptRun(prompt);
  });

  promptInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      runForm?.dispatchEvent(new Event('submit', { cancelable: true }));
    } else if (e.key === 'Escape') {
      closeComposerMenus('all');
      toggleProjectPopover(false);
      const activeId = store.getState().workerState.activeRequestId;
      if (activeId) {
        void window.perkilo.cancelRun(activeId, 'User pressed Escape');
      }
    }
  });

  cancelBtn?.addEventListener('click', () => {
    const activeId = store.getState().workerState.activeRequestId;
    if (!activeId) return;
    void window.perkilo.cancelRun(activeId, 'User clicked Stop');
  });

  manualRetryBtn?.addEventListener('click', () => {
    const last = store.getState().lastPrompt;
    if (!last) return;
    void startPromptRun(last);
  });

  restartBtn?.addEventListener('click', async () => {
    const res = await window.perkilo.restartWorker();
    if (res?.ok) {
      store.applyWorkerState(res.state);
      renderWorkerState();
      showToast(t('toast.workerRestarted'));
    } else {
      showToast(res?.error?.message ?? t('toast.workerRestartFailed'));
    }
  });

  switchProjectBtn?.addEventListener('click', async () => {
    if (!(projectPathInput instanceof HTMLInputElement)) return;
    const path = projectPathInput.value.trim();
    if (!path) return;
    const res = await window.perkilo.switchProject({ projectRoot: path });
    if (res?.ok) {
      store.applyWorkerState(res.state);
      toggleProjectPopover(false);
      renderWorkerState();
      renderApprovals();
      renderMessages();
      showToast(t('toast.projectSwitchedReset'));
    } else {
      showToast(res?.error?.message ?? t('toast.projectSwitchFailed'));
    }
  });

  pickProjectBtn?.addEventListener('click', async () => {
    const res = await window.perkilo.switchProject({ pickDirectory: true });
    if (res?.ok && !res.cancelled) {
      store.applyWorkerState(res.state);
      toggleProjectPopover(false);
      renderWorkerState();
      renderApprovals();
      renderMessages();
      showToast(t('toast.projectSwitched'));
    } else if (!res?.ok) {
      showToast(res?.error?.message ?? t('toast.pickFolderFailed'));
    }
  });

  refreshHistoryBtn?.addEventListener('click', () => void refreshHistory());
  clearHistoryBtn?.addEventListener('click', async () => {
    const res = await window.perkilo.clearHistory();
    if (res?.ok) {
      store.setSessions([]);
      store.setSelectedSession(null);
      renderHistory();
      showToast(t('toast.historyCleared'));
    }
  });

  settingLanguage?.addEventListener('change', async () => {
    if (!(settingLanguage instanceof HTMLSelectElement)) return;
    const lang = settingLanguage.value === 'en' ? 'en' : 'ru';
    applyUiLanguage(lang);
    const res = await window.perkilo.updateSettings({ language: lang });
    if (res?.ok) {
      store.setSettings(res.settings);
      showToast(t('toast.langSwitched'));
    }
  });

  settingsForm?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const nextMode = settingMode instanceof HTMLSelectElement ? settingMode.value : 'code';
    const patch = {
      language: settingLanguage instanceof HTMLSelectElement ? settingLanguage.value : 'ru',
      mode: nextMode,
      permissionMode: settingPermissionMode instanceof HTMLSelectElement ? settingPermissionMode.value : 'default',
      maxReadLines: settingMaxReadLines instanceof HTMLInputElement ? Number(settingMaxReadLines.value) : 200,
      commandTimeoutSec: settingCommandTimeout instanceof HTMLInputElement ? Number(settingCommandTimeout.value) : 30,
      autoApprove: {
        enabled: aaEnabled instanceof HTMLInputElement ? aaEnabled.checked : false,
        read: aaRead instanceof HTMLInputElement ? aaRead.checked : false,
        readOutsideWorkspace: false,
        write: aaWrite instanceof HTMLInputElement ? aaWrite.checked : false,
        execute: aaExecute instanceof HTMLInputElement ? aaExecute.checked : false,
        modeSwitch: false,
        subtasks: false,
        todo: false,
        retry: false,
        mcp: aaMcp instanceof HTMLInputElement ? aaMcp.checked : false,
        web: false,
      },
    };
    const res = await window.perkilo.updateSettings(patch);
    if (res?.ok) {
      store.setSettings(res.settings);
      applySettingsToForm();
      void window.perkilo.switchOrchestrationMode?.(nextMode, true);
      void refreshModelsState();
      if (settingsStatus) settingsStatus.textContent = t('settings.savedStatus');
      showToast(t('toast.settingsSaved'));
    } else if (settingsStatus) {
      settingsStatus.textContent = res?.error?.message ?? t('settings.saveError');
    }
  });
}

void init();
