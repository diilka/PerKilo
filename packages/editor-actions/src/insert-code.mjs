/**
 * Pure code insertion helpers adapted from PerplexiCode-Kilo
 * (`src/agent/diffEngine.ts` and `src/agent/tools.ts`).
 */

/**
 * @param {string} line
 * @returns {string}
 */
function leadingWhitespace(line) {
  const match = line.match(/^\s*/);
  return match ? match[0] : '';
}

const FUNCTION_HEADER_PATTERNS = [
  /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*[<(]/,
  /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>\s*\{/,
  /^\s*func\s+(?:\(\s*(?:[A-Za-z_]\w*\s+)?\*?([A-Za-z_]\w*)\s*\)\s*)?([A-Za-z_]\w*)\s*[([]/,
  /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:const\s+)?fn\s+([A-Za-z_]\w*)\s*[<(]/,
  /^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)\s*\(/,
];

/**
 * @param {string} line
 * @returns {{ key: string, name: string, indent: string } | undefined}
 */
export function parseFunctionHeaderLine(line) {
  const indent = leadingWhitespace(line);
  for (let i = 0; i < FUNCTION_HEADER_PATTERNS.length; i += 1) {
    const match = line.match(FUNCTION_HEADER_PATTERNS[i]);
    if (match) {
      if (i === 2) {
        const receiver = match[1] || '';
        const name = match[2];
        return { key: receiver ? `${receiver}.${name}` : name, name, indent };
      }
      const name = match[1];
      return { key: name, name, indent };
    }
  }
  return undefined;
}

/**
 * @param {string[]} lines
 * @returns {{ key: string, name: string, indent: string, lineIndex: number } | undefined}
 */
export function extractSingleFunctionHeader(lines) {
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (
      !trimmed ||
      trimmed.startsWith('//') ||
      trimmed.startsWith('#') ||
      trimmed.startsWith('/*') ||
      trimmed.startsWith('*') ||
      trimmed.startsWith('@') ||
      trimmed.startsWith('#[')
    ) {
      continue;
    }
    const parsed = parseFunctionHeaderLine(lines[i]);
    return parsed ? { ...parsed, lineIndex: i } : undefined;
  }
  return undefined;
}

/**
 * @param {string} line
 * @returns {number}
 */
function countLineBraces(line) {
  let depth = 0;
  /** @type {string | undefined} */
  let quote;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === quote && line[i - 1] !== '\\') {
        quote = undefined;
      }
      continue;
    }
    if (ch === '/' && line[i + 1] === '/') {
      break;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
    }
  }
  return depth;
}

/**
 * Finds the exclusive end line index of a function block starting at `headerIndex` in `lines`.
 * @param {string[]} lines
 * @param {number} headerIndex
 * @returns {number | undefined}
 */
export function findFunctionBlockEnd(lines, headerIndex) {
  const header = parseFunctionHeaderLine(lines[headerIndex]);
  if (!header) {
    return undefined;
  }
  if (/^\s*(?:async\s+)?def\s+/.test(lines[headerIndex])) {
    let end = headerIndex + 1;
    while (end < lines.length) {
      const trimmed = lines[end].trim();
      if (!trimmed) {
        end += 1;
        continue;
      }
      const indent = leadingWhitespace(lines[end]);
      if (indent.length <= header.indent.length && !trimmed.startsWith('#')) {
        break;
      }
      end += 1;
    }
    while (end > headerIndex + 1 && lines[end - 1].trim() === '') {
      end -= 1;
    }
    return end > headerIndex ? end : undefined;
  }

  let balance = 0;
  let sawOpen = false;
  const maxEnd = Math.min(lines.length, headerIndex + 300);
  for (let i = headerIndex; i < maxEnd; i += 1) {
    const line = lines[i];
    if (line.includes('{')) {
      sawOpen = true;
    }
    balance += countLineBraces(line);
    if (sawOpen && balance === 0) {
      return i + 1;
    }
  }
  return undefined;
}

/**
 * If `content` is a complete function/method definition that already exists in `original`
 * (or is already present verbatim at `line`), returns the updated file content with the
 * existing function replaced in-place instead of duplicated. Returns `null` when normal
 * insertion should proceed.
 *
 * @param {string} original
 * @param {number} line
 * @param {string} content
 * @returns {string | null}
 */
export function replaceExistingFunctionOnInsert(original, line, content) {
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const normalizedOriginal = original.replace(/\r\n/g, '\n');
  const lines = normalizedOriginal.split('\n');
  const inserted = content.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n');

  const isAppend = line <= 0 || line > lines.length;
  const targetIndex = isAppend
    ? (lines.length > 0 && lines[lines.length - 1] === '' ? lines.length - 1 : lines.length)
    : line - 1;

  if (inserted.length > 0) {
    /** @param {number} start */
    const matchesAt = (start) => {
      if (start < 0 || start + inserted.length > lines.length) {
        return false;
      }
      for (let i = 0; i < inserted.length; i += 1) {
        if (lines[start + i].trimEnd() !== inserted[i].trimEnd()) {
          return false;
        }
      }
      return true;
    };
    if (matchesAt(targetIndex) || matchesAt(targetIndex - inserted.length)) {
      return original;
    }
  }

  const fnHeader = extractSingleFunctionHeader(inserted);
  const insertedEnd = fnHeader ? findFunctionBlockEnd(inserted, fnHeader.lineIndex) : undefined;
  const trailingNonEmpty =
    insertedEnd !== undefined ? inserted.slice(insertedEnd).some((l) => l.trim() !== '') : true;

  if (fnHeader && insertedEnd !== undefined && !trailingNonEmpty) {
    /** @type {Array<{ start: number, end: number, distance: number }>} */
    const candidates = [];
    for (let i = 0; i < lines.length; i += 1) {
      const parsed = parseFunctionHeaderLine(lines[i]);
      if (parsed && parsed.key === fnHeader.key) {
        const end = findFunctionBlockEnd(lines, i);
        if (end !== undefined) {
          const distance =
            targetIndex >= i && targetIndex <= end
              ? 0
              : Math.min(Math.abs(i - targetIndex), Math.abs(end - targetIndex));
          candidates.push({ start: i, end, distance });
        }
      }
    }
    const nearCandidate = candidates.find((c) => c.distance <= 15);
    const uniqueCandidate = candidates.length === 1 ? candidates[0] : undefined;
    const chosen = nearCandidate || uniqueCandidate;
    if (chosen) {
      lines.splice(chosen.start, chosen.end - chosen.start, ...inserted);
      return lines.join(eol);
    }
  }

  return null;
}

/**
 * Inserts code into an open document following PerplexiCode-Kilo semantics (`controller.ts:2047-2066`):
 * - Non-empty selection: replaces the selected range.
 * - Empty selection: attempts `replaceExistingFunctionOnInsert` at cursor line; otherwise inserts at cursor offset.
 *
 * @param {{
 *   documentText: string,
 *   selection: { startOffset: number, endOffset: number, startLine: number },
 *   snippet: string,
 * }} input
 * @returns {{ nextText: string, mode: 'selection' | 'replace_function' | 'insert', replaced: boolean }}
 */
export function insertCodeIntoDocument(input) {
  const { documentText, selection, snippet } = input;
  const normalizedSnippet = documentText.includes('\r\n')
    ? snippet.replace(/\r?\n/g, '\r\n')
    : snippet.replace(/\r\n/g, '\n');

  if (selection.startOffset < selection.endOffset) {
    const nextText =
      documentText.slice(0, selection.startOffset) +
      normalizedSnippet +
      documentText.slice(selection.endOffset);
    return { nextText, mode: 'selection', replaced: true };
  }

  const replacedFn = replaceExistingFunctionOnInsert(
    documentText,
    selection.startLine,
    normalizedSnippet
  );
  if (replacedFn !== null) {
    return { nextText: replacedFn, mode: 'replace_function', replaced: true };
  }

  const offset = Math.max(0, Math.min(selection.startOffset, documentText.length));
  const nextText =
    documentText.slice(0, offset) + normalizedSnippet + documentText.slice(offset);
  return { nextText, mode: 'insert', replaced: false };
}
