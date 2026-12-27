import { t } from './i18n.js';

/**
 * Checks whether a URL uses an allowed external scheme (http: or https:).
 * Blocks javascript:, data:, vbscript:, file:, etc.
 * @param {string} rawUrl
 * @returns {boolean}
 */
export function isSafeHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

const CODE_KEYWORDS = new Set([
  'async', 'await', 'break', 'case', 'catch', 'class', 'const', 'continue',
  'def', 'default', 'else', 'enum', 'export', 'extends', 'false', 'finally',
  'fn', 'for', 'from', 'function', 'if', 'impl', 'import', 'in', 'interface',
  'let', 'loop', 'match', 'mod', 'mut', 'new', 'null', 'pub', 'return',
  'self', 'Self', 'static', 'struct', 'super', 'switch', 'this', 'throw',
  'trait', 'true', 'try', 'type', 'typeof', 'undefined', 'use', 'var',
  'void', 'where', 'while', 'yield'
]);

/**
 * Appends syntax-highlighted code tokens for a single line using ONLY createElement + textContent.
 * Zero raw HTML string parsing.
 * @param {Document} doc
 * @param {HTMLElement} parent
 * @param {string} line
 */
function appendHighlightedCodeLine(doc, parent, line) {
  if (line.length === 0) {
    parent.appendChild(doc.createTextNode(' '));
    return;
  }

  const trimmed = line.trimStart();
  if (trimmed.startsWith('//') || trimmed.startsWith('# ')) {
    const span = doc.createElement('span');
    span.className = 'tok-comment';
    span.textContent = line;
    parent.appendChild(span);
    return;
  }

  const tokenRe = /(\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:_\d+)*(?:\.\d+)?\b|\b[A-Z][A-Za-z0-9_]*\b|\b[a-z_][A-Za-z0-9_]*!|\b[A-Za-z_][A-Za-z0-9_]*\b|::|->|=>)/g;
  let lastIndex = 0;
  let match;

  while ((match = tokenRe.exec(line)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(doc.createTextNode(line.slice(lastIndex, match.index)));
    }
    const tok = match[0];
    let cls = '';

    if (tok.startsWith('//')) {
      cls = 'tok-comment';
    } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith('`')) {
      cls = 'tok-string';
    } else if (/^\d/.test(tok)) {
      cls = 'tok-number';
    } else if (tok.endsWith('!')) {
      cls = 'tok-macro';
    } else if (CODE_KEYWORDS.has(tok)) {
      cls = 'tok-keyword';
    } else if (/^[A-Z]/.test(tok)) {
      cls = 'tok-type';
    } else if (tok === '::' || tok === '->' || tok === '=>') {
      cls = 'tok-op';
    } else if (line[tokenRe.lastIndex] === '(') {
      cls = 'tok-fn';
    }

    if (cls) {
      const span = doc.createElement('span');
      span.className = cls;
      span.textContent = tok;
      parent.appendChild(span);
    } else {
      parent.appendChild(doc.createTextNode(tok));
    }

    lastIndex = tokenRe.lastIndex;
  }

  if (lastIndex < line.length) {
    parent.appendChild(doc.createTextNode(line.slice(lastIndex)));
  }
}

/**
 * Renders inline markdown tokens (code, bold, italic, links) into a parent element
 * using only createElement + textContent (no raw HTML string injection).
 * @param {Document} doc
 * @param {HTMLElement} parent
 * @param {string} text
 * @param {{ onOpenExternal?: (url: string) => void }} [handlers]
 */
function appendInlineMarkdown(doc, parent, text, handlers = {}) {
  const tokenRegex = /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^*\n]+\*|\[[^\]\n]+\]\([^)\n]+\))/g;
  let lastIndex = 0;
  let match;

  while ((match = tokenRegex.exec(text)) !== null) {
    if (match.index > lastIndex) {
      parent.appendChild(doc.createTextNode(text.slice(lastIndex, match.index)));
    }
    const token = match[0];

    if (token.startsWith('`') && token.endsWith('`')) {
      const codeEl = doc.createElement('code');
      codeEl.className = 'md-inline-code';
      codeEl.textContent = token.slice(1, -1);
      parent.appendChild(codeEl);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      const strongEl = doc.createElement('strong');
      strongEl.textContent = token.slice(2, -2);
      parent.appendChild(strongEl);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      const emEl = doc.createElement('em');
      emEl.textContent = token.slice(1, -1);
      parent.appendChild(emEl);
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      if (linkMatch) {
        const label = linkMatch[1];
        const rawUrl = linkMatch[2].trim();
        if (isSafeHttpUrl(rawUrl)) {
          const anchor = doc.createElement('a');
          anchor.className = 'md-link';
          anchor.href = rawUrl;
          anchor.rel = 'noopener noreferrer';
          anchor.textContent = label;
          anchor.addEventListener('click', (event) => {
            event.preventDefault();
            handlers.onOpenExternal?.(rawUrl);
          });
          parent.appendChild(anchor);
        } else {
          const blocked = doc.createElement('span');
          blocked.className = 'md-blocked-link';
          blocked.title = t('md.blockedLinkTitle');
          blocked.textContent = t('md.blockedLinkText', { label });
          parent.appendChild(blocked);
        }
      } else {
        parent.appendChild(doc.createTextNode(token));
      }
    }

    lastIndex = tokenRegex.lastIndex;
  }

  if (lastIndex < text.length) {
    parent.appendChild(doc.createTextNode(text.slice(lastIndex)));
  }
}

/**
 * Safely renders Markdown into DOM nodes without HTML injection or script execution.
 * Any raw HTML tags in the input are rendered literally via textContent.
 * @param {Document} doc
 * @param {string} source
 * @param {{
 *   onOpenExternal?: (url: string) => void,
 *   onCopyCode?: (code: string) => void,
 *   onRunCode?: (code: string, lang: string) => void
 * }} [handlers]
 * @returns {DocumentFragment}
 */
export function renderSafeMarkdown(doc, source, handlers = {}) {
  const fragment = doc.createDocumentFragment();
  const normalized = String(source ?? '').replace(/\r\n/g, '\n');
  const lines = normalized.split('\n');

  let i = 0;
  /** @type {HTMLUListElement | HTMLOListElement | null} */
  let activeList = null;

  const flushList = () => {
    if (activeList) {
      fragment.appendChild(activeList);
      activeList = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block ```lang or ```path/to/file.rs · Rust
    if (line.trimStart().startsWith('```')) {
      flushList();
      const rawMeta = line.trimStart().slice(3).trim() || 'code';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) {
        i += 1;
      }

      const codeText = codeLines.join('\n');
      const wrapper = doc.createElement('div');
      wrapper.className = 'md-code-block';

      const header = doc.createElement('div');
      header.className = 'md-code-header';

      const langBadge = doc.createElement('span');
      langBadge.className = 'md-code-lang';
      langBadge.textContent = rawMeta;
      header.appendChild(langBadge);

      const actionsWrap = doc.createElement('div');
      actionsWrap.className = 'md-code-actions';

      const copyBtn = doc.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-xs md-copy-btn';
      copyBtn.textContent = t('md.copy');
      copyBtn.setAttribute('aria-label', t('md.copyAria', { meta: rawMeta }));
      copyBtn.addEventListener('click', () => {
        handlers.onCopyCode?.(codeText);
      });
      actionsWrap.appendChild(copyBtn);

      if (handlers.onRunCode) {
        const runCodeBtn = doc.createElement('button');
        runCodeBtn.type = 'button';
        runCodeBtn.className = 'btn btn-xs md-run-btn';
        runCodeBtn.textContent = t('md.run');
        runCodeBtn.setAttribute('aria-label', t('md.runAria', { meta: rawMeta }));
        runCodeBtn.addEventListener('click', () => {
          handlers.onRunCode?.(codeText, rawMeta);
        });
        actionsWrap.appendChild(runCodeBtn);
      }

      header.appendChild(actionsWrap);

      const codeTable = doc.createElement('div');
      codeTable.className = 'md-code-body';

      const pre = doc.createElement('pre');
      const codeEl = doc.createElement('code');

      for (let idx = 0; idx < codeLines.length; idx += 1) {
        const row = doc.createElement('span');
        row.className = 'md-code-row';

        const num = doc.createElement('span');
        num.className = 'md-line-num';
        num.setAttribute('aria-hidden', 'true');
        num.textContent = String(idx + 1);

        const content = doc.createElement('span');
        content.className = 'md-line-code';
        appendHighlightedCodeLine(doc, content, codeLines[idx]);

        row.appendChild(num);
        row.appendChild(content);
        codeEl.appendChild(row);
        if (idx < codeLines.length - 1) {
          codeEl.appendChild(doc.createTextNode('\n'));
        }
      }

      pre.appendChild(codeEl);
      codeTable.appendChild(pre);

      wrapper.appendChild(header);
      wrapper.appendChild(codeTable);
      fragment.appendChild(wrapper);
      continue;
    }

    if (line.trim() === '') {
      flushList();
      i += 1;
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (headingMatch) {
      flushList();
      const level = headingMatch[1].length + 2;
      const h = doc.createElement(`h${level}`);
      h.className = 'md-heading';
      appendInlineMarkdown(doc, h, headingMatch[2], handlers);
      fragment.appendChild(h);
      i += 1;
      continue;
    }

    if (line.startsWith('> ')) {
      flushList();
      const bq = doc.createElement('blockquote');
      bq.className = 'md-quote';
      appendInlineMarkdown(doc, bq, line.slice(2), handlers);
      fragment.appendChild(bq);
      i += 1;
      continue;
    }

    const ulMatch = /^[-*]\s+(.+)$/.exec(line);
    if (ulMatch) {
      if (!activeList || activeList.tagName !== 'UL') {
        flushList();
        activeList = doc.createElement('ul');
        activeList.className = 'md-list';
      }
      const li = doc.createElement('li');
      appendInlineMarkdown(doc, li, ulMatch[1], handlers);
      activeList.appendChild(li);
      i += 1;
      continue;
    }

    const olMatch = /^\d+\.\s+(.+)$/.exec(line);
    if (olMatch) {
      if (!activeList || activeList.tagName !== 'OL') {
        flushList();
        activeList = doc.createElement('ol');
        activeList.className = 'md-list';
      }
      const li = doc.createElement('li');
      appendInlineMarkdown(doc, li, olMatch[1], handlers);
      activeList.appendChild(li);
      i += 1;
      continue;
    }

    flushList();
    const p = doc.createElement('p');
    p.className = 'md-paragraph';
    appendInlineMarkdown(doc, p, line, handlers);
    fragment.appendChild(p);
    i += 1;
  }

  flushList();
  return fragment;
}
