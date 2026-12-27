/**
 * Pure diff, search-and-replace, and line-numbering helpers.
 */

/**
 * @param {string} content
 * @param {number} [startLine]
 * @returns {string}
 */
export function addLineNumbers(content, startLine = 1) {
  const lines = content.split('\n');
  const width = String(startLine + lines.length - 1).length;
  return lines
    .map((line, index) => `${String(startLine + index).padStart(width, ' ')} | ${line}`)
    .join('\n');
}

/**
 * @param {string} raw
 * @returns {string}
 */
export function stripWrappingFence(raw) {
  const trimmed = raw.trim();
  const match = trimmed.match(/^```[A-Za-z0-9_-]*\r?\n([\s\S]*?)\r?\n```$/);
  return match ? match[1] : raw;
}

/**
 * Applies SEARCH/REPLACE diff blocks (Kilo / PerplexiCode format).
 * @param {string} original
 * @param {string} diffText
 * @returns {{ content: string | null, applied: number, failures: string[] }}
 */
export function applySearchReplaceDiff(original, diffText) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  let current = original.replace(/\r\n/g, '\n');
  const normalizedDiff = stripWrappingFence(diffText).replace(/\r\n/g, '\n');

  const blockRegex = /<<<<<<< SEARCH\n(?::start_line:\d+\n)?(?:-{7}\n)?([\s\S]*?)\n=======\n([\s\S]*?)\n>>>>>>> REPLACE/g;
  const blocks = [];
  let match;
  while ((match = blockRegex.exec(normalizedDiff)) !== null) {
    blocks.push({ search: match[1], replace: match[2] });
  }

  if (blocks.length === 0) {
    return {
      content: null,
      applied: 0,
      failures: ['No valid <<<<<<< SEARCH / ======= / >>>>>>> REPLACE blocks found.'],
    };
  }

  let applied = 0;
  const failures = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const { search, replace } = blocks[i];
    const idx = current.indexOf(search);
    if (idx === -1) {
      failures.push(`Block #${i + 1}: SEARCH block did not match.`);
      continue;
    }
    current = current.slice(0, idx) + replace + current.slice(idx + search.length);
    applied += 1;
  }

  if (applied === 0) {
    return { content: null, applied: 0, failures };
  }

  return {
    content: eol === '\r\n' ? current.replace(/\n/g, '\r\n') : current,
    applied,
    failures,
  };
}

/**
 * @param {string} original
 * @param {{
 *   search?: string,
 *   replace?: string,
 *   useRegex?: boolean,
 *   ignoreCase?: boolean,
 *   startLine?: number,
 *   endLine?: number,
 *   operations?: Array<{ search: string, replace: string }>,
 * }} options
 * @returns {{ content: string, replacements: number }}
 */
export function replaceInFileContent(original, options) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const normalized = original.replace(/\r\n/g, '\n');
  const ops =
    options.operations && options.operations.length > 0
      ? options.operations
      : [{ search: options.search ?? '', replace: options.replace ?? '' }];

  if (ops.some((op) => !op.search)) {
    throw new Error('Search string must be non-empty.');
  }

  const lines = normalized.split('\n');
  const startIdx = options.startLine ? Math.max(0, options.startLine - 1) : 0;
  const endIdx = options.endLine ? Math.min(lines.length, options.endLine) : lines.length;
  const prefix = lines.slice(0, startIdx).join('\n');
  let slice = lines.slice(startIdx, endIdx).join('\n');
  const suffix = lines.slice(endIdx).join('\n');

  let replacements = 0;
  for (const op of ops) {
    if (options.useRegex) {
      const flags = options.ignoreCase ? 'gi' : 'g';
      const re = new RegExp(op.search, flags);
      const matches = slice.match(re);
      if (!matches || matches.length === 0) {
        throw new Error(`Pattern '${op.search}' did not match.`);
      }
      replacements += matches.length;
      slice = slice.replace(re, op.replace);
    } else if (options.ignoreCase) {
      const escaped = op.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(escaped, 'gi');
      const matches = slice.match(re);
      if (!matches || matches.length === 0) {
        throw new Error(`Search text '${op.search}' not found.`);
      }
      replacements += matches.length;
      slice = slice.replace(re, op.replace);
    } else {
      if (!slice.includes(op.search)) {
        throw new Error(`Search text '${op.search}' not found.`);
      }
      const parts = slice.split(op.search);
      replacements += parts.length - 1;
      slice = parts.join(op.replace);
    }
  }

  const combined = [
    startIdx > 0 ? prefix : null,
    slice,
    endIdx < lines.length ? suffix : null,
  ]
    .filter((part) => part !== null)
    .join('\n');

  return {
    content: eol === '\r\n' ? combined.replace(/\n/g, '\r\n') : combined,
    replacements,
  };
}

/**
 * @param {string} before
 * @param {string} after
 * @returns {{ added: number, removed: number }}
 */
export function diffStats(before, after) {
  const a = before ? before.replace(/\r\n/g, '\n').split('\n') : [];
  const b = after ? after.replace(/\r\n/g, '\n').split('\n') : [];
  const aSet = new Map();
  for (const line of a) {
    aSet.set(line, (aSet.get(line) || 0) + 1);
  }
  let common = 0;
  for (const line of b) {
    const count = aSet.get(line) || 0;
    if (count > 0) {
      aSet.set(line, count - 1);
      common += 1;
    }
  }
  return {
    added: Math.max(0, b.length - common),
    removed: Math.max(0, a.length - common),
  };
}

/**
 * Simple bounded line diff for preview display.
 * @param {string} before
 * @param {string} after
 * @param {number} [maxLines]
 * @returns {string}
 */
export function formatLineDiff(before, after, maxLines = 1500) {
  const a = before ? before.replace(/\r\n/g, '\n').split('\n') : [];
  const b = after ? after.replace(/\r\n/g, '\n').split('\n') : [];
  const out = [];
  const max = Math.max(a.length, b.length);
  for (let i = 0; i < max && out.length < maxLines; i += 1) {
    const left = a[i];
    const right = b[i];
    if (left === right) {
      if (left !== undefined) out.push(`  ${left}`);
    } else {
      if (left !== undefined) out.push(`- ${left}`);
      if (right !== undefined && out.length < maxLines) out.push(`+ ${right}`);
    }
  }
  return out.join('\n');
}
