import { t } from './i18n.js';

/**
 * Parses a unified diff string into classified lines.
 * @param {string} diffText
 * @returns {Array<{ kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx', marker: string, text: string }>}
 */
export function parseUnifiedDiff(diffText) {
  const normalized = String(diffText ?? '').replace(/\r\n/g, '\n');
  if (!normalized.trim()) return [];
  const lines = normalized.split('\n');
  /** @type {Array<{ kind: 'meta' | 'hunk' | 'add' | 'del' | 'ctx', marker: string, text: string }>} */
  const parsed = [];

  for (const line of lines) {
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      parsed.push({ kind: 'meta', marker: ' ', text: line });
    } else if (line.startsWith('@@')) {
      parsed.push({ kind: 'hunk', marker: '@', text: line });
    } else if (line.startsWith('+')) {
      parsed.push({ kind: 'add', marker: '+', text: line.slice(1) });
    } else if (line.startsWith('-')) {
      parsed.push({ kind: 'del', marker: '-', text: line.slice(1) });
    } else {
      parsed.push({ kind: 'ctx', marker: ' ', text: line.startsWith(' ') ? line.slice(1) : line });
    }
  }
  return parsed;
}

/**
 * Renders a safe DOM diff preview using textContent only.
 * @param {Document} doc
 * @param {string} diffText
 * @returns {HTMLElement}
 */
export function renderDiffPreview(doc, diffText) {
  const container = doc.createElement('div');
  container.className = 'diff-preview';
  container.setAttribute('role', 'region');
  container.setAttribute('aria-label', t('diff.regionAria'));

  const lines = parseUnifiedDiff(diffText);
  if (lines.length === 0) {
    const empty = doc.createElement('p');
    empty.className = 'diff-empty';
    empty.textContent = t('diff.empty');
    container.appendChild(empty);
    return container;
  }

  for (const entry of lines) {
    const row = doc.createElement('div');
    row.className = `diff-line diff-${entry.kind}`;

    const marker = doc.createElement('span');
    marker.className = 'diff-marker';
    marker.setAttribute('aria-hidden', 'true');
    marker.textContent = entry.marker;

    const code = doc.createElement('code');
    code.className = 'diff-text';
    code.textContent = entry.text;

    row.appendChild(marker);
    row.appendChild(code);
    container.appendChild(row);
  }

  return container;
}
