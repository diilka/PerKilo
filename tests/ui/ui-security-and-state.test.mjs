import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isSafeHttpUrl, renderSafeMarkdown } from '../../apps/desktop/src/renderer/markdown.js';
import { parseUnifiedDiff, renderDiffPreview } from '../../apps/desktop/src/renderer/diff-view.js';
import { createUiStore, sanitizeForUi } from '../../apps/desktop/src/renderer/state-store.js';
import {
  AGENT_MODE_ORDER,
  applyUiLanguage,
  getHeroPromptTemplate,
  getModeLabel,
  t
} from '../../apps/desktop/src/renderer/i18n.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rendererDir = resolve(__dirname, '../../apps/desktop/src/renderer');

/**
 * Minimal DOM mock for testing DOM-only renderer modules in Node.js without innerHTML.
 */
function createMockDocument() {
  /** @param {string} tagName */
  function createNode(tagName) {
    /** @type {Record<string, string>} */
    const attrs = {};
    /** @type {Record<string, Function[]>} */
    const listeners = {};
    /** @type {any[]} */
    const childNodes = [];
    const node = {
      tagName: tagName.toUpperCase(),
      nodeType: tagName === '#text' ? 3 : (tagName === '#fragment' ? 11 : 1),
      className: '',
      href: '',
      rel: '',
      title: '',
      type: '',
      _textContent: '',
      get textContent() {
        if (this.nodeType === 3) return this._textContent;
        return childNodes.map((c) => c.textContent).join('') || this._textContent;
      },
      set textContent(val) {
        this._textContent = String(val ?? '');
        childNodes.length = 0;
      },
      get children() {
        return childNodes.filter((c) => c.nodeType === 1);
      },
      get childNodes() {
        return childNodes;
      },
      /** @param {any} child */
      appendChild(child) {
        if (child.nodeType === 11) {
          for (const nested of [...child.childNodes]) {
            childNodes.push(nested);
          }
          child.childNodes.length = 0;
          return child;
        }
        childNodes.push(child);
        return child;
      },
      /** @param {string} k @param {string} v */
      setAttribute(k, v) {
        attrs[k] = String(v);
      },
      /** @param {string} k */
      getAttribute(k) {
        return attrs[k];
      },
      /** @param {string} ev @param {Function} fn */
      addEventListener(ev, fn) {
        listeners[ev] = listeners[ev] ?? [];
        listeners[ev].push(fn);
      },
      /** @param {string} ev @param {any} eventObj */
      dispatch(ev, eventObj = {}) {
        for (const fn of listeners[ev] ?? []) {
          fn(eventObj);
        }
      }
    };
    return node;
  }

  return /** @type {any} */ ({
    createDocumentFragment: () => createNode('#fragment'),
    createTextNode: (/** @type {string} */ text) => {
      const n = createNode('#text');
      n.textContent = text;
      return n;
    },
    createElement: (/** @type {string} */ tag) => createNode(tag)
  });
}

/**
 * Collects all element nodes recursively from a fragment/element.
 * @param {any} root
 * @returns {any[]}
 */
function collectElements(root) {
  /** @type {any[]} */
  const out = [];
  for (const child of root.childNodes ?? []) {
    if (child.nodeType === 1) {
      out.push(child);
      out.push(...collectElements(child));
    }
  }
  return out;
}

test('Markdown renderer blocks XSS, raw HTML tags, and javascript:/data:/file: URIs', () => {
  assert.equal(isSafeHttpUrl('https://perplexity.ai/search?q=1'), true);
  assert.equal(isSafeHttpUrl('http://localhost:3000'), true);
  assert.equal(isSafeHttpUrl('javascript:alert(1)'), false);
  assert.equal(isSafeHttpUrl('data:text/html,<script>alert(1)</script>'), false);
  assert.equal(isSafeHttpUrl('file:///etc/passwd'), false);
  assert.equal(isSafeHttpUrl('vbscript:msgbox(1)'), false);

  const doc = createMockDocument();
  /** @type {string[]} */
  const openedUrls = [];
  /** @type {string[]} */
  const copiedBlocks = [];

  const malicious = [
    '# Заголовок',
    'Текст с <script>alert("xss")</script> и <img src=x onerror=alert(1)> и <svg onload=alert(1)>',
    'Опасная ссылка: [Нажми](javascript:alert(1)) и [Data](data:text/html,hi)',
    'Безопасная ссылка: [Perplexity](https://www.perplexity.ai)',
    '```js',
    'const x = "<script>evil()</script>";',
    '```'
  ].join('\n');

  const frag = renderSafeMarkdown(doc, malicious, {
    onOpenExternal: (u) => openedUrls.push(u),
    onCopyCode: (c) => copiedBlocks.push(c)
  });

  const elements = collectElements(frag);
  const tagNames = new Set(elements.map((e) => e.tagName));
  assert.equal(tagNames.has('SCRIPT'), false);
  assert.equal(tagNames.has('IMG'), false);
  assert.equal(tagNames.has('SVG'), false);
  assert.equal(tagNames.has('IFRAME'), false);

  const anchors = elements.filter((e) => e.tagName === 'A');
  assert.equal(anchors.length, 1);
  assert.equal(anchors[0].href, 'https://www.perplexity.ai');

  let defaultPrevented = false;
  anchors[0].dispatch('click', { preventDefault: () => { defaultPrevented = true; } });
  assert.equal(defaultPrevented, true);
  assert.deepEqual(openedUrls, ['https://www.perplexity.ai']);

  const blocked = elements.filter((e) => e.className === 'md-blocked-link');
  assert.equal(blocked.length, 2);

  const copyBtn = elements.find((e) => e.className.includes('md-copy-btn'));
  assert.ok(copyBtn);
  copyBtn.dispatch('click');
  assert.deepEqual(copiedBlocks, ['const x = "<script>evil()</script>";']);
});

test('Diff preview parses unified diff lines and escapes content safely', () => {
  const diff = [
    '--- a/src/app.js',
    '+++ b/src/app.js',
    '@@ -1,2 +1,2 @@',
    '-const a = "<script>1</script>";',
    '+const a = "safe";',
    ' const b = 2;'
  ].join('\n');

  const parsed = parseUnifiedDiff(diff);
  assert.equal(parsed.length, 6);
  assert.equal(parsed[0].kind, 'meta');
  assert.equal(parsed[2].kind, 'hunk');
  assert.equal(parsed[3].kind, 'del');
  assert.equal(parsed[4].kind, 'add');
  assert.equal(parsed[5].kind, 'ctx');

  const doc = createMockDocument();
  const el = renderDiffPreview(doc, diff);
  assert.equal(el.getAttribute('role'), 'region');
  const rows = collectElements(el).filter((n) => n.className.startsWith('diff-line'));
  assert.equal(rows.length, 6);
});

test('UI store handles long streams monotonically and rejects out-of-order chunks', () => {
  const store = createUiStore();
  store.applyWorkerState({
    status: 'running',
    sessionId: 'sess-1',
    canonicalProjectRoot: '/tmp/proj',
    activeRequestId: 'req-long'
  });

  for (let seq = 1; seq <= 1200; seq += 1) {
    store.handleDesktopEvent({
      kind: 'protocol',
      envelope: {
        type: 'stream.event',
        requestId: 'req-long',
        payload: { seq, kind: 'text', delta: `c${seq} ` }
      }
    });
  }

  // Out-of-order / duplicate seq must be ignored
  store.handleDesktopEvent({
    kind: 'protocol',
    envelope: {
      type: 'stream.event',
      requestId: 'req-long',
      payload: { seq: 500, kind: 'text', delta: 'DUPLICATE ' }
    }
  });

  const msg = store.getState().messages.find((m) => m.id === 'stream-req-long-text');
  assert.ok(msg);
  assert.equal(msg.lastSeq, 1200);
  assert.ok(msg.text.startsWith('c1 c2 '));
  assert.ok(msg.text.endsWith('c1200 '));
  assert.equal(msg.text.includes('DUPLICATE'), false);
});

test('UI store invalidates stale approvals on project switch or crash and redacts secrets', () => {
  const store = createUiStore();
  store.applyWorkerState({
    status: 'running',
    sessionId: 'sess-A',
    canonicalProjectRoot: '/tmp/proj-a',
    activeRequestId: 'req-1'
  });

  store.handleDesktopEvent({
    kind: 'protocol',
    envelope: {
      type: 'approval.request',
      requestId: 'req-1',
      payload: {
        approvalId: 'apr-1',
        sessionId: 'sess-A',
        canonicalProjectRoot: '/tmp/proj-a',
        operation: 'execute_command',
        command: 'echo ok',
        cwd: '/tmp/proj-a',
        argsHash: 'a'.repeat(64),
        argsSummary: 'echo ok',
        expiresAt: Date.now() + 60_000
      }
    }
  });
  assert.equal(store.getState().pendingApprovals.length, 1);

  // Project switch invalidates pending approvals
  store.applyWorkerState({
    status: 'ready',
    sessionId: 'sess-B',
    canonicalProjectRoot: '/tmp/proj-b',
    activeRequestId: null
  });
  assert.equal(store.getState().pendingApprovals.length, 0);
  assert.equal(store.getState().staleInvalidatedCount, 1);

  // Stale approval from old project/session is ignored
  store.handleDesktopEvent({
    kind: 'protocol',
    envelope: {
      type: 'approval.request',
      requestId: 'req-1',
      payload: {
        approvalId: 'apr-stale',
        sessionId: 'sess-A',
        canonicalProjectRoot: '/tmp/proj-a',
        operation: 'write_to_file',
        argsHash: 'b'.repeat(64),
        argsSummary: 'stale',
        expiresAt: Date.now() + 60_000
      }
    }
  });
  assert.equal(store.getState().pendingApprovals.length, 0);

  // Secrets stripped from UI state
  const scrubbed = sanitizeForUi({ apiKey: 'pplx-secret', token: 'jwt-123', safe: 'ok' });
  assert.equal(scrubbed.apiKey, '[REDACTED]');
  assert.equal(scrubbed.token, '[REDACTED]');
  assert.equal(scrubbed.safe, 'ok');
});

test('UI store enables manual retry on failure/cancel without automatic replay', () => {
  const store = createUiStore();
  store.addUserRun('Run build', 'req-fail');
  store.handleDesktopEvent({
    kind: 'protocol',
    envelope: {
      type: 'run.terminal',
      requestId: 'req-fail',
      payload: {
        outcome: 'failed',
        error: {
          code: 'ERR_PERMISSION_DENIED',
          message: 'Denied by user',
          retriable: false,
          requestId: 'req-fail'
        }
      }
    }
  });

  assert.equal(store.getState().canManualRetry, true);
  assert.equal(store.getState().lastPrompt, 'Run build');
});

test('HTML, CSS, and renderer satisfy accessibility, keyboard navigation, and CSP invariants', () => {
  const html = readFileSync(resolve(rendererDir, 'index.html'), 'utf8');
  const css = readFileSync(resolve(rendererDir, 'styles.css'), 'utf8');
  const js = readFileSync(resolve(rendererDir, 'renderer.js'), 'utf8');
  const mdJs = readFileSync(resolve(rendererDir, 'markdown.js'), 'utf8');
  const diffJs = readFileSync(resolve(rendererDir, 'diff-view.js'), 'utf8');
  const i18nJs = readFileSync(resolve(rendererDir, 'i18n.js'), 'utf8');
  const wave3Js = readFileSync(resolve(rendererDir, 'wave3-ui.js'), 'utf8');
  const editorWsJs = readFileSync(resolve(rendererDir, 'editor-workspace.js'), 'utf8');

  // Accessibility & keyboard landmarks
  assert.ok(html.includes('role="tablist"'));
  assert.ok(html.includes('role="tab"'));
  assert.ok(html.includes('role="tabpanel"'));
  assert.ok(html.includes('aria-live="polite"'));
  assert.ok(html.includes('role="alert"'));
  assert.ok(css.includes(':focus-visible'));

  assert.ok(js.includes("e.key === 'ArrowRight'"));
  assert.ok(js.includes("e.key === 'ArrowLeft'"));
  assert.ok(js.includes("e.key === 'Escape'"));
  assert.ok(js.includes("e.key === 'Enter'"));
  assert.ok(js.includes('role\', \'alertdialog\'') || js.includes("'alertdialog'"));

  // Obsidian & Opal Liquid Glass design system, Composer pills & Hero 2x2 cards
  assert.ok(html.includes('status-island liquid-glass'));
  assert.ok(html.includes('floating-rail liquid-glass'));
  assert.ok(html.includes('composer-capsule liquid-glass'));
  assert.ok(html.includes('btn-opal-submit'));
  assert.ok(html.includes('id="composer-mode-btn"'));
  assert.ok(html.includes('id="composer-model-btn"'));
  assert.ok(html.includes('data-hero-card="architect"'));
  assert.ok(html.includes('data-hero-card="review"'));
  assert.ok(html.includes('data-hero-card="debug"'));
  assert.ok(html.includes('data-hero-card="worktree"'));
  assert.equal(/\bstyle\s*=/.test(html), false, 'Inline style attributes are forbidden by strict CSP');
  assert.ok(css.includes('prefers-reduced-transparency: reduce'));
  assert.ok(css.includes('--pk-opal-gradient'));

  // RU / EN localization coverage for all 6 modes and hero templates
  assert.equal(AGENT_MODE_ORDER.length, 6);
  applyUiLanguage('ru');
  assert.equal(getModeLabel('code'), 'Код');
  assert.equal(getModeLabel('architect'), 'Архитектор');
  assert.equal(getModeLabel('review'), 'Ревью');
  assert.equal(t('composer.submit'), 'Отправить');
  assert.ok(getHeroPromptTemplate('architect').includes('Markdown'));

  applyUiLanguage('en');
  assert.equal(getModeLabel('code'), 'Code');
  assert.equal(getModeLabel('architect'), 'Architect');
  assert.equal(t('composer.submit'), 'Submit');
  applyUiLanguage('ru');

  // Security invariants across all renderer files
  for (const source of [js, mdJs, diffJs, i18nJs, wave3Js, editorWsJs]) {
    assert.equal(source.includes('innerHTML'), false);
    assert.equal(source.includes('outerHTML'), false);
    assert.equal(source.includes('insertAdjacentHTML'), false);
    assert.equal(source.includes('eval('), false);
    assert.equal(source.includes('ipcRenderer'), false);
  }
});
