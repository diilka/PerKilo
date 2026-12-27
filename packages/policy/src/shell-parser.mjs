import * as path from 'node:path';
import { SECRET_PATTERNS } from './constants.mjs';
import { pathGlobToRegex } from './rules.mjs';

/**
 * Recursive shell command segment analyzer & protected-config path detector (macOS/POSIX).
 * Derived from PerplexiCode-Kilo `src/agent/shellParser.ts` and `src/core/permissions.ts`.
 *
 * @typedef {{ valid: boolean, reason?: string, segments: string[] }} ShellAnalysis
 */

const SHELL_BINARIES = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'csh', 'tcsh', 'fish']);
const TRANSPARENT_WRAPPERS = new Set(['command', 'builtin', 'nohup', 'time', 'nice', 'exec']);

export const DEFAULT_SAFE_DEV_PREFIXES = Object.freeze([
  'git status',
  'git diff',
  'git log',
  'git branch',
  'git show',
  'npm test',
  'npm run test',
  'npm run lint',
  'npm run build',
  'npm run check',
  'npm run typecheck',
  'npx tsc',
  'tsc --noEmit',
  'pytest',
  'python -m pytest',
  'python3 -m pytest',
  'go test',
  'go vet',
  'cargo test',
  'cargo check',
  'cargo clippy',
]);

/**
 * @param {string} command
 * @returns {{ shellWithoutQuotedBodies: string, unquotedBodies: string[], valid: boolean, reason?: string }}
 */
export function inspectHeredocs(command) {
  const lines = command.split(/\r?\n/);
  if (lines.length <= 1) {
    return { shellWithoutQuotedBodies: command, unquotedBodies: [], valid: true };
  }

  /** @type {string[]} */
  const kept = [];
  /** @type {string[]} */
  const unquotedBodies = [];
  /** @type {string | undefined} */
  let pendingDelimiter;
  let pendingQuoted = false;
  let pendingStripTabs = false;
  /** @type {string[]} */
  let currentBody = [];

  for (const line of lines) {
    if (pendingDelimiter !== undefined) {
      const candidate = pendingStripTabs ? line.replace(/^\t+/, '') : line;
      if (candidate.trim() === pendingDelimiter) {
        if (!pendingQuoted && currentBody.length > 0) {
          unquotedBodies.push(currentBody.join('\n'));
        }
        pendingDelimiter = undefined;
        pendingQuoted = false;
        pendingStripTabs = false;
        currentBody = [];
      } else if (!pendingQuoted) {
        currentBody.push(line);
      }
      continue;
    }

    kept.push(line);
    const match = /(?:^|[^<])<<(-?)\s*(?:'([^']+)'|"([^"]+)"|\\([A-Za-z0-9_.-]+)|([A-Za-z0-9_.-]+))/.exec(line);
    if (match) {
      pendingStripTabs = match[1] === '-';
      if (match[2] !== undefined || match[3] !== undefined || match[4] !== undefined) {
        pendingQuoted = true;
        pendingDelimiter = match[2] ?? match[3] ?? match[4];
      } else {
        pendingQuoted = false;
        pendingDelimiter = match[5];
      }
    }
  }

  if (pendingDelimiter !== undefined) {
    return {
      shellWithoutQuotedBodies: kept.join('\n'),
      unquotedBodies,
      valid: false,
      reason: `Unterminated heredoc (missing delimiter '${pendingDelimiter}').`,
    };
  }

  return { shellWithoutQuotedBodies: kept.join('\n'), unquotedBodies, valid: true };
}

/**
 * @param {string} command
 * @returns {string}
 */
export function stripHeredocBodies(command) {
  return inspectHeredocs(command).shellWithoutQuotedBodies;
}

/**
 * @param {string} text
 * @param {number} startAfterOpen
 * @returns {number}
 */
function findMatchingParen(text, startAfterOpen) {
  let depth = 1;
  /** @type {'"' | "'" | undefined} */
  let quote;
  for (let i = startAfterOpen; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      continue;
    }
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = quote === ch ? undefined : ch;
      continue;
    }
    if (!quote && ch === '(') depth += 1;
    else if (!quote && ch === ')') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * @param {string} text
 * @param {number} startAfterDoubleOpen
 * @returns {number}
 */
function findMatchingDoubleParen(text, startAfterDoubleOpen) {
  let depth = 1;
  for (let i = startAfterDoubleOpen; i < text.length - 1; i += 1) {
    if (text[i] === '(' && text[i + 1] === '(') {
      depth += 1;
      i += 1;
    } else if (text[i] === ')' && text[i + 1] === ')') {
      depth -= 1;
      if (depth === 0) return i;
      i += 1;
    }
  }
  return -1;
}

/**
 * @param {string} text
 * @param {number} startAfterOpen
 * @returns {number}
 */
function findMatchingBrace(text, startAfterOpen) {
  let depth = 1;
  /** @type {'"' | "'" | undefined} */
  let quote;
  for (let i = startAfterOpen; i < text.length; i += 1) {
    const ch = text[i];
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      continue;
    }
    if (ch === '\\') {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = quote === ch ? undefined : ch;
      continue;
    }
    if (!quote && ch === '{') depth += 1;
    else if (!quote && ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * @param {string} text
 * @param {{ unquotedHeredocMode?: boolean }} [options]
 * @returns {{ valid: boolean, reason?: string, subcommands: string[] }}
 */
function scanSubstitutions(text, options = {}) {
  /** @type {string[]} */
  const subcommands = [];
  /** @type {'"' | "'" | undefined} */
  let quote;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (!options.unquotedHeredocMode) {
      if (quote === "'") {
        if (ch === "'") {
          quote = undefined;
        }
        continue;
      }

      if (!quote && ch === '$' && (text[i + 1] === "'" || text[i + 1] === '"')) {
        return {
          valid: false,
          reason: 'ANSI-C / locale quoting ($...) requires manual confirmation.',
          subcommands: [],
        };
      }

      if (ch === '\\') {
        if (i + 1 >= text.length) {
          return { valid: false, reason: 'Trailing backslash escape in shell command.', subcommands: [] };
        }
        i += 1;
        continue;
      }

      if (ch === '"') {
        quote = quote === '"' ? undefined : '"';
        continue;
      }
      if (ch === "'" && !quote) {
        quote = "'";
        continue;
      }
    } else if (ch === '\\') {
      if (i + 1 < text.length) {
        i += 1;
      }
      continue;
    }

    if (!quote && !options.unquotedHeredocMode && (ch === '<' || ch === '>') && text[i + 1] === '(') {
      const closed = findMatchingParen(text, i + 2);
      if (closed === -1) {
        return { valid: false, reason: 'Unclosed process substitution in shell command.', subcommands: [] };
      }
      const inner = text.slice(i + 2, closed).trim();
      if (!inner) {
        return { valid: false, reason: 'Empty process substitution in shell command.', subcommands: [] };
      }
      subcommands.push(inner);
      i = closed;
      continue;
    }

    if (ch === '$' && text[i + 1] === '(') {
      if (text[i + 2] === '(') {
        const closedOuter = findMatchingDoubleParen(text, i + 3);
        if (closedOuter === -1) {
          return {
            valid: false,
            reason: 'Unclosed arithmetic expansion $((...)) in shell command.',
            subcommands: [],
          };
        }
        const expr = text.slice(i + 3, closedOuter);
        const nested = scanSubstitutions(expr, { unquotedHeredocMode: true });
        if (!nested.valid) {
          return nested;
        }
        subcommands.push(...nested.subcommands);
        i = closedOuter + 1;
        continue;
      }

      const closed = findMatchingParen(text, i + 2);
      if (closed === -1) {
        return { valid: false, reason: 'Unclosed command substitution $(...) in shell command.', subcommands: [] };
      }
      const inner = text.slice(i + 2, closed).trim();
      if (!inner) {
        return { valid: false, reason: 'Empty command substitution $() in shell command.', subcommands: [] };
      }
      subcommands.push(inner);
      i = closed;
      continue;
    }

    if (ch === '$' && text[i + 1] === '{') {
      const closed = findMatchingBrace(text, i + 2);
      if (closed === -1) {
        return { valid: false, reason: 'Unclosed parameter expansion ${...} in shell command.', subcommands: [] };
      }
      const inner = text.slice(i + 2, closed);
      const nested = scanSubstitutions(inner, { unquotedHeredocMode: true });
      if (!nested.valid) {
        return nested;
      }
      subcommands.push(...nested.subcommands);
      i = closed;
      continue;
    }

    if (ch === '`') {
      let j = i + 1;
      let inner = '';
      while (j < text.length && text[j] !== '`') {
        if (text[j] === '\\' && j + 1 < text.length && (text[j + 1] === '`' || text[j + 1] === '\\' || text[j + 1] === '$')) {
          inner += text[j + 1];
          j += 2;
          continue;
        }
        inner += text[j];
        j += 1;
      }
      if (j >= text.length) {
        return { valid: false, reason: 'Unclosed backtick command substitution.', subcommands: [] };
      }
      if (!inner.trim()) {
        return { valid: false, reason: 'Empty backtick command substitution.', subcommands: [] };
      }
      subcommands.push(inner.trim());
      i = j;
    }
  }

  if (quote) {
    return { valid: false, reason: `Unclosed quote (${quote}) in shell command.`, subcommands: [] };
  }

  return { valid: true, subcommands };
}

/**
 * Splits top-level shell command chains (`;`, `&&`, `||`, `|`, `|&`, `&`, `\n`).
 * @param {string} shellText
 * @returns {{ valid: boolean, reason?: string, segments: string[] }}
 */
export function splitTopLevelShellChain(shellText) {
  const normalized = shellText.replace(/\\\r?\n/g, ' ');
  /** @type {string[]} */
  const segments = [];
  let current = '';
  /** @type {'"' | "'" | '`' | undefined} */
  let quote;
  let parenDepth = 0;

  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (quote) {
      current += ch;
      if (quote !== "'" && ch === '\\' && i + 1 < normalized.length) {
        current += normalized[i + 1];
        i += 1;
        continue;
      }
      if (ch === quote) {
        quote = undefined;
      }
      continue;
    }

    if (ch === '\\') {
      if (i + 1 >= normalized.length) {
        return { valid: false, reason: 'Trailing backslash in shell command.', segments: [] };
      }
      current += ch + normalized[i + 1];
      i += 1;
      continue;
    }

    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      current += ch;
      continue;
    }

    if ((ch === '$' || ch === '<' || ch === '>') && normalized[i + 1] === '(') {
      parenDepth += 1;
      current += `${ch}(`;
      i += 1;
      continue;
    }

    if (ch === '(') {
      parenDepth += 1;
      current += ch;
      continue;
    }
    if (ch === ')') {
      if (parenDepth === 0) {
        return { valid: false, reason: 'Unbalanced closing parenthesis in shell command.', segments: [] };
      }
      parenDepth -= 1;
      current += ch;
      continue;
    }

    if (parenDepth > 0) {
      current += ch;
      continue;
    }

    if (ch === '#' && (current.trim().length === 0 || /\s$/.test(current))) {
      const nl = normalized.indexOf('\n', i);
      if (nl === -1) {
        break;
      }
      segments.push(current);
      current = '';
      i = nl;
      continue;
    }

    const two = normalized.slice(i, i + 2);
    if (two === '&&' || two === '||' || two === '|&') {
      segments.push(current);
      current = '';
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '\n') {
      segments.push(current);
      current = '';
      continue;
    }
    if (
      ch === '&' &&
      normalized[i - 1] !== '>' &&
      normalized[i - 1] !== '<' &&
      normalized[i + 1] !== '>' &&
      normalized[i + 1] !== '&'
    ) {
      segments.push(current);
      current = '';
      continue;
    }

    current += ch;
  }

  if (quote) {
    return { valid: false, reason: `Unclosed quote (${quote}) in shell command.`, segments: [] };
  }
  if (parenDepth !== 0) {
    return { valid: false, reason: 'Unbalanced parentheses in shell command.', segments: [] };
  }

  segments.push(current);
  return {
    valid: true,
    segments: segments.map((s) => s.trim()).filter(Boolean),
  };
}

/**
 * @param {string} command
 * @returns {string[]}
 */
export function splitCommandChain(command) {
  return splitTopLevelShellChain(stripHeredocBodies(command)).segments;
}

/**
 * @typedef {{
 *   value: string,
 *   raw: string,
 *   hasParameterExpansion: boolean,
 *   hasUnquotedGlobOrBrace: boolean,
 * }} ParsedWord
 */

/**
 * @param {string} segment
 * @returns {{ valid: boolean, reason?: string, words: ParsedWord[], hasHereString: boolean }}
 */
function tokenizeSegmentWords(segment) {
  /** @type {ParsedWord[]} */
  const words = [];
  let value = '';
  let raw = '';
  let inWord = false;
  let hasParam = false;
  let hasGlobOrBrace = false;
  let hasHereString = false;
  /** @type {'"' | "'" | undefined} */
  let quote;

  const pushWord = () => {
    if (inWord) {
      words.push({ value, raw, hasParameterExpansion: hasParam, hasUnquotedGlobOrBrace: hasGlobOrBrace });
      value = '';
      raw = '';
      inWord = false;
      hasParam = false;
      hasGlobOrBrace = false;
    }
  };

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    if (quote === "'") {
      if (ch === "'") {
        quote = undefined;
        raw += ch;
      } else {
        value += ch;
        raw += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '"') {
        quote = undefined;
        raw += ch;
        continue;
      }
      if (ch === '\\' && i + 1 < segment.length && ['"', '\\', '$', '`'].includes(segment[i + 1])) {
        value += segment[i + 1];
        raw += ch + segment[i + 1];
        i += 1;
        continue;
      }
      if (ch === '$' || ch === '`') {
        hasParam = true;
      }
      value += ch;
      raw += ch;
      continue;
    }

    if (/\s/.test(ch)) {
      pushWord();
      continue;
    }

    const redirMatch = !inWord ? /^\d*(?:<<<|>>|>&|<&|<>|>|<)/.exec(segment.slice(i)) : null;
    if (redirMatch) {
      const redir = redirMatch[0];
      if (redir.includes('<<<')) {
        hasHereString = true;
      }
      i += redir.length - 1;
      let j = i + 1;
      while (j < segment.length && /\s/.test(segment[j])) j += 1;
      /** @type {'"' | "'" | undefined} */
      let rq;
      while (j < segment.length && (rq || !/\s/.test(segment[j]))) {
        if (rq === "'") {
          if (segment[j] === "'") rq = undefined;
        } else if (segment[j] === '\\' && j + 1 < segment.length) {
          j += 1;
        } else if (segment[j] === "'" || segment[j] === '"') {
          rq = rq === segment[j] ? undefined : /** @type {'"' | "'"} */ (segment[j]);
        }
        j += 1;
      }
      i = j - 1;
      continue;
    }

    inWord = true;
    if (ch === "'" || ch === '"') {
      quote = ch;
      raw += ch;
      continue;
    }
    if (ch === '\\') {
      if (i + 1 >= segment.length) {
        return { valid: false, reason: 'Trailing backslash in segment.', words: [], hasHereString };
      }
      value += segment[i + 1];
      raw += ch + segment[i + 1];
      i += 1;
      continue;
    }
    if (ch === '$' || ch === '`') {
      hasParam = true;
      if (ch === '$' && segment[i + 1] === '(') {
        const end = findMatchingParen(segment, i + 2);
        if (end === -1) {
          return { valid: false, reason: 'Unclosed $(...) in segment.', words: [], hasHereString };
        }
        const slice = segment.slice(i, end + 1);
        value += slice;
        raw += slice;
        i = end;
        continue;
      }
      if (ch === '$' && segment[i + 1] === '{') {
        const end = findMatchingBrace(segment, i + 2);
        if (end === -1) {
          return { valid: false, reason: 'Unclosed ${...} in segment.', words: [], hasHereString };
        }
        const slice = segment.slice(i, end + 1);
        value += slice;
        raw += slice;
        i = end;
        continue;
      }
    }
    if (ch === '{' || ch === '}' || ch === '*' || ch === '?' || ch === '[') {
      hasGlobOrBrace = true;
    }
    value += ch;
    raw += ch;
  }

  if (quote) {
    return { valid: false, reason: `Unclosed quote (${quote}) in segment.`, words: [], hasHereString };
  }
  pushWord();
  return { valid: true, words, hasHereString };
}

/**
 * @param {ParsedWord[]} words
 * @returns {string}
 */
function formatCanonicalCommand(words) {
  return words
    .map((w, idx) => {
      if (idx === 0) {
        return w.value;
      }
      return /\s/.test(w.value) ? JSON.stringify(w.value) : w.value;
    })
    .join(' ')
    .trim();
}

/**
 * @param {string} rawSegment
 * @param {number} depth
 * @returns {ShellAnalysis}
 */
function analyzeSingleSegment(rawSegment, depth) {
  const trimmed = rawSegment.trim();
  if (!trimmed) {
    return { valid: true, segments: [] };
  }

  if (trimmed.startsWith('(') && trimmed.endsWith(')') && findMatchingParen(trimmed, 1) === trimmed.length - 1) {
    return analyzeShellCommand(trimmed.slice(1, -1), depth + 1);
  }
  if (/^\{\s+[\s\S]*\}$/.test(trimmed) && findMatchingBrace(trimmed, 1) === trimmed.length - 1) {
    return analyzeShellCommand(trimmed.slice(1, -1).replace(/;\s*$/, ''), depth + 1);
  }

  const tokenized = tokenizeSegmentWords(trimmed);
  if (!tokenized.valid) {
    return { valid: false, reason: tokenized.reason, segments: [trimmed] };
  }
  const words = tokenized.words;
  if (words.length === 0) {
    return { valid: false, reason: 'Standalone shell redirection requires manual confirmation.', segments: [trimmed] };
  }

  let idx = 0;
  while (idx < words.length) {
    const w = words[idx];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(w.value) && !w.value.startsWith('=')) {
      idx += 1;
      continue;
    }
    const base = path.posix.basename(w.value.replace(/\\/g, '/'));
    if (base === 'env') {
      idx += 1;
      while (idx < words.length) {
        const arg = words[idx].value;
        if (arg === '--') {
          idx += 1;
          break;
        }
        if (arg === '-S' || arg.startsWith('--split-string')) {
          return { valid: false, reason: 'env -S split-string execution requires manual confirmation.', segments: [trimmed] };
        }
        if (arg === '-u' || arg === '-C' || arg === '--unset' || arg === '--chdir') {
          idx += 2;
          continue;
        }
        if (arg.startsWith('-')) {
          idx += 1;
          continue;
        }
        if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(arg)) {
          idx += 1;
          continue;
        }
        break;
      }
      continue;
    }
    if (TRANSPARENT_WRAPPERS.has(base)) {
      idx += 1;
      while (idx < words.length && words[idx].value.startsWith('-')) {
        if (base === 'command' && (words[idx].value === '-v' || words[idx].value === '-V')) {
          idx -= 1;
          break;
        }
        if (base === 'nice' && words[idx].value === '-n') {
          idx += 2;
          continue;
        }
        idx += 1;
      }
      if (base === 'command' && idx < words.length && (words[idx + 1]?.value === '-v' || words[idx + 1]?.value === '-V')) {
        break;
      }
      continue;
    }
    if (base === 'timeout') {
      idx += 1;
      while (idx < words.length && words[idx].value.startsWith('-')) {
        if (['-k', '-s', '--kill-after', '--signal'].includes(words[idx].value)) {
          idx += 2;
        } else {
          idx += 1;
        }
      }
      if (idx < words.length) {
        idx += 1;
      }
      continue;
    }
    break;
  }

  if (idx >= words.length) {
    return { valid: true, segments: [trimmed] };
  }

  const effectiveWords = words.slice(idx);
  const cmdWord = effectiveWords[0];

  if (cmdWord.hasParameterExpansion || cmdWord.hasUnquotedGlobOrBrace) {
    return {
      valid: false,
      reason: `Dynamic or globbed command '${cmdWord.raw}' requires manual confirmation.`,
      segments: [trimmed],
    };
  }

  const exeName = path.posix.basename(cmdWord.value.replace(/\\/g, '/'));

  if (exeName === 'eval' || exeName === 'source' || cmdWord.value === '.') {
    return {
      valid: false,
      reason: `Shell '${cmdWord.value}' dynamically evaluates commands and requires manual confirmation.`,
      segments: [formatCanonicalCommand(effectiveWords)],
    };
  }

  if (exeName === 'find' && effectiveWords.slice(1).some((w) => ['-exec', '-execdir', '-ok', '-okdir', '-delete'].includes(w.value))) {
    return {
      valid: false,
      reason: 'find with -exec/-delete executes or removes targets and requires manual confirmation.',
      segments: [formatCanonicalCommand(effectiveWords)],
    };
  }

  if (exeName === 'xargs') {
    return {
      valid: false,
      reason: 'xargs invokes subcommands and requires manual confirmation.',
      segments: [formatCanonicalCommand(effectiveWords)],
    };
  }

  if (SHELL_BINARIES.has(exeName)) {
    if (tokenized.hasHereString) {
      return {
        valid: false,
        reason: `${exeName} with a here-string (<<<) requires manual confirmation.`,
        segments: [formatCanonicalCommand(effectiveWords)],
      };
    }
    for (let k = 1; k < effectiveWords.length; k += 1) {
      const flag = effectiveWords[k].value;
      if (flag === '--') {
        break;
      }
      if (flag === '-c' || (/^-[A-Za-z]+$/.test(flag) && flag.includes('c'))) {
        const scriptArg = effectiveWords[k + 1];
        if (!scriptArg) {
          return { valid: false, reason: `${exeName} ${flag} missing command string.`, segments: [formatCanonicalCommand(effectiveWords)] };
        }
        if (scriptArg.hasParameterExpansion) {
          return {
            valid: false,
            reason: `${exeName} ${flag} with dynamic variable expansion requires manual confirmation.`,
            segments: [formatCanonicalCommand(effectiveWords)],
          };
        }
        const inner = analyzeShellCommand(scriptArg.value, depth + 1);
        if (!inner.valid) {
          return { valid: false, reason: inner.reason, segments: [formatCanonicalCommand(effectiveWords), ...inner.segments] };
        }
        return { valid: true, segments: inner.segments };
      }
    }
  }

  const canonical = formatCanonicalCommand(effectiveWords);
  const outSegments = [canonical];
  if (cmdWord.value.includes('/') && exeName !== cmdWord.value) {
    const basenameCanonical = formatCanonicalCommand([{ ...cmdWord, value: exeName }, ...effectiveWords.slice(1)]);
    if (basenameCanonical !== canonical) {
      outSegments.push(basenameCanonical);
    }
  }
  return { valid: true, segments: outSegments };
}

/**
 * @param {string} command
 * @param {number} [depth]
 * @returns {ShellAnalysis}
 */
export function analyzeShellCommand(command, depth = 0) {
  if (depth > 8) {
    return { valid: false, reason: 'Nested shell command depth exceeded.', segments: [] };
  }
  const trimmed = String(command || '').trim();
  if (!trimmed) {
    return { valid: false, reason: 'Empty shell command.', segments: [] };
  }
  if (/[\0\r]/.test(command)) {
    return { valid: false, reason: 'Control characters in shell command require manual confirmation.', segments: [] };
  }
  if (/\$IFS\b|\$\{IFS\b/.test(command)) {
    return { valid: false, reason: '$IFS expansion in shell command requires manual confirmation.', segments: [] };
  }

  const heredoc = inspectHeredocs(command);
  if (!heredoc.valid) {
    return { valid: false, reason: heredoc.reason, segments: [] };
  }

  const subScan = scanSubstitutions(heredoc.shellWithoutQuotedBodies);
  if (!subScan.valid) {
    return { valid: false, reason: subScan.reason, segments: [] };
  }

  const extraSubs = [...subScan.subcommands];
  for (const body of heredoc.unquotedBodies) {
    const bodyScan = scanSubstitutions(body, { unquotedHeredocMode: true });
    if (!bodyScan.valid) {
      return { valid: false, reason: bodyScan.reason, segments: [] };
    }
    extraSubs.push(...bodyScan.subcommands);
  }

  const topChain = splitTopLevelShellChain(heredoc.shellWithoutQuotedBodies);
  if (!topChain.valid) {
    return { valid: false, reason: topChain.reason, segments: [] };
  }
  if (topChain.segments.length === 0) {
    return { valid: false, reason: 'No executable command segments found.', segments: [] };
  }

  /** @type {string[]} */
  const collectedSegments = [];
  for (const rawSeg of topChain.segments) {
    const segResult = analyzeSingleSegment(rawSeg, depth);
    if (!segResult.valid) {
      return { valid: false, reason: segResult.reason, segments: [...collectedSegments, ...segResult.segments] };
    }
    collectedSegments.push(...segResult.segments);
  }

  for (const sub of extraSubs) {
    const subAnalysis = analyzeShellCommand(sub, depth + 1);
    if (!subAnalysis.valid) {
      return { valid: false, reason: subAnalysis.reason, segments: [...collectedSegments, ...subAnalysis.segments] };
    }
    collectedSegments.push(...subAnalysis.segments);
  }

  return { valid: true, segments: collectedSegments };
}

/**
 * @param {string} command
 * @returns {string | undefined}
 */
export function commandTouchesProtectedConfig(command) {
  /** @type {Array<[RegExp, string]>} */
  const patterns = [
    [/(?:^|[\s"'=<>|;&/])\.claude(?:\/|[\s"';&|<>)]|$)/, '.claude/'],
    [/(?:^|[\s"'=<>|;&/])\.claude\.json(?:[\s"';&|<>)]|$)/, '.claude.json'],
    [/(?:^|[\s"'=<>|;&/])\.mcp(?:\.local)?\.json(?:[\s"';&|<>)]|$)/, '.mcp.json'],
    [/(?:^|[\s"'=<>|;&/])\.perplexicode\/(?:settings(?:\.local)?\.json|mcp\.json|hooks\b)/, '.perplexicode/settings.json'],
    [/(?:^|[\s"'=<>|;&])(?:\.\/)?hooks\/[^\s"';&|<>)]*/, 'hooks/'],
  ];
  for (const [regex, label] of patterns) {
    if (regex.test(command)) {
      return label;
    }
  }
  return undefined;
}

/**
 * @param {string} command
 * @returns {boolean}
 */
export function hasFileOutputRedirection(command) {
  const { shellWithoutQuotedBodies } = inspectHeredocs(command);
  /** @type {'"' | "'" | undefined} */
  let quote;
  for (let i = 0; i < shellWithoutQuotedBodies.length; i += 1) {
    const ch = shellWithoutQuotedBodies[i];
    if (quote === "'") {
      if (ch === "'") quote = undefined;
      continue;
    }
    if (ch === '\\' && i + 1 < shellWithoutQuotedBodies.length) {
      i += 1;
      continue;
    }
    if (ch === '"') {
      quote = quote === '"' ? undefined : '"';
      continue;
    }
    if (!quote && ch === "'") {
      quote = "'";
      continue;
    }
    if (quote) {
      continue;
    }
    if (ch === '>') {
      if (shellWithoutQuotedBodies[i + 1] === '(') {
        continue;
      }
      let j = i + 1;
      if (shellWithoutQuotedBodies[j] === '>' || shellWithoutQuotedBodies[j] === '|') {
        j += 1;
      } else if (shellWithoutQuotedBodies[j] === '&') {
        const afterAmp = shellWithoutQuotedBodies.slice(j + 1);
        if (/^(?:\d+|-)(?=\s|[;&|)]|$)/.test(afterAmp)) {
          continue;
        }
        j += 1;
      }
      while (j < shellWithoutQuotedBodies.length && /[ \t]/.test(shellWithoutQuotedBodies[j])) {
        j += 1;
      }
      let target = '';
      while (j < shellWithoutQuotedBodies.length && !/[\s;&|<>()]/.test(shellWithoutQuotedBodies[j])) {
        target += shellWithoutQuotedBodies[j];
        j += 1;
      }
      const unquotedTarget = target.replace(/^['"]|['"]$/g, '');
      if (unquotedTarget === '/dev/null' || unquotedTarget === 'NUL') {
        i = j - 1;
        continue;
      }
      return true;
    }
  }
  return false;
}

/**
 * @param {string} command
 * @returns {string | undefined}
 */
export function commandTouchesSecret(command) {
  const shellOnly = stripHeredocBodies(command).replace(
    /(?:^|\s)-m\s+(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g,
    ' '
  );
  const tokens = shellOnly.split(/[\s"'`=<>|;&()]+/).filter(Boolean);
  for (const token of tokens) {
    if (/[{}[\],:;!?+*]/.test(token)) {
      continue;
    }
    const base = token.split('/').pop() || token;
    for (const pattern of SECRET_PATTERNS) {
      if (pattern.includes('/')) {
        if (token.includes(pattern.replace('/**', '/'))) return token;
        continue;
      }
      if (pattern === '*.key' && !token.includes('/')) {
        if (/^(?:private|secret|server|client|tls|ssl|ca|host|auth|master|root|signing|cert|service|api|id)[-_.]?.*\.key$/i.test(base)) {
          return token;
        }
        continue;
      }
      if (pathGlobToRegex(pattern).test(base) && !/^\.env\.(example|sample|template|dist|schema|test)$/i.test(base)) {
        return token;
      }
    }
  }
  return undefined;
}

/**
 * @param {string} command
 * @returns {string}
 */
export function stripLeadingCommandWrappers(command) {
  let s = command.trim();
  while (s.startsWith('#')) {
    const nl = s.indexOf('\n');
    if (nl === -1) {
      return '';
    }
    s = s.slice(nl + 1).trim();
  }
  s = s.replace(/^[({]+/, '').replace(/[)}]+$/, '').trim();

  let changed = true;
  while (changed) {
    changed = false;
    const wrapperMatch = /^(?:env|command|time|nohup)\s+/.exec(s);
    if (wrapperMatch) {
      s = s.slice(wrapperMatch[0].length).trimStart();
      changed = true;
    }
    const envMatch = /^[A-Za-z_][A-Za-z0-9_]*=(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s"']*)\s+/.exec(s);
    if (envMatch) {
      s = s.slice(envMatch[0].length).trimStart();
      changed = true;
    }
  }
  return s.replace(/^[({]+/, '').replace(/[)}]+$/, '').trim();
}

/**
 * @param {string} specifier
 * @param {string} command
 * @returns {boolean}
 */
export function commandMatches(specifier, command) {
  const normalized = command.trim().replace(/\s+/g, ' ');
  const unwrapped = stripLeadingCommandWrappers(normalized).replace(/\s+/g, ' ');
  const candidates = unwrapped && unwrapped !== normalized ? [normalized, unwrapped] : [normalized];
  const spec = specifier.trim().replace(/\s+/g, ' ');
  if (spec.endsWith(':*')) {
    const prefix = spec.slice(0, -2).trim();
    return candidates.some(
      (candidate) =>
        candidate === prefix ||
        candidate.startsWith(`${prefix} `) ||
        (candidate.startsWith(prefix) && /[\s/=:-]$/.test(prefix))
    );
  }
  if (spec.includes('*')) {
    const regex = new RegExp(
      `^${spec
        .split('*')
        .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
        .join('.*')}$`
    );
    return candidates.some((candidate) => regex.test(candidate));
  }
  return candidates.some((candidate) => candidate === spec);
}

/**
 * @param {string} command
 * @param {string[]} prefixes
 * @returns {boolean}
 */
export function matchesCommandPrefix(command, prefixes) {
  const normalized = command.trim();
  const unwrapped = stripLeadingCommandWrappers(normalized);
  const candidates = unwrapped && unwrapped !== normalized ? [normalized, unwrapped] : [normalized];
  return prefixes.some((prefix) => {
    const trimmed = prefix.trim();
    if (!trimmed) {
      return false;
    }
    if (trimmed === '*') {
      return true;
    }
    return candidates.some(
      (candidate) =>
        candidate === trimmed ||
        candidate.startsWith(`${trimmed} `) ||
        (/[\s/=-]$/.test(trimmed) && candidate.startsWith(trimmed))
    );
  });
}

/**
 * @param {string} segment
 * @returns {boolean}
 */
function isPureEnvAssignment(segment) {
  const s = segment.trim().replace(/^[({]+/, '').replace(/[)}]+$/, '').trim();
  return /^[A-Za-z_][A-Za-z0-9_]*=(?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^\s"']*)$/.test(s);
}

/**
 * @param {string} segment
 * @returns {boolean}
 */
function isSafeNavigationSegment(segment) {
  const s = stripLeadingCommandWrappers(segment);
  return /^(?:cd(?:\s+[^;&|`$()]+)?|pwd|true|:)$/.test(s);
}

/**
 * @param {string} command
 * @param {string[]} allowed
 * @param {string[]} denied
 * @returns {boolean}
 */
export function isCommandAutoApproved(command, allowed, denied) {
  const analysis = analyzeShellCommand(command);
  if (!analysis.valid || analysis.segments.length === 0) {
    return false;
  }
  if (commandTouchesProtectedConfig(command)) {
    return false;
  }
  const wildcardAllowed = allowed.some((p) => p.trim() === '*');
  if (!wildcardAllowed && hasFileOutputRedirection(command)) {
    return false;
  }

  const shellPart = stripHeredocBodies(command);
  const rawSegments = splitCommandChain(shellPart);
  const allSegments = Array.from(new Set([...analysis.segments, ...rawSegments]));
  if (allSegments.length === 0) {
    return false;
  }

  const explicitSudoAllowed = allowed.some((p) => {
    const t = p.trim();
    return t === 'sudo' || t.startsWith('sudo ');
  });

  for (const segment of allSegments) {
    if (matchesCommandPrefix(segment, denied)) {
      return false;
    }
    const unwrapped = stripLeadingCommandWrappers(segment);
    if (/^sudo(?:\s|$)/.test(unwrapped) && !explicitSudoAllowed) {
      return false;
    }
  }

  const allowAll = allowed.some((p) => p.trim() === '*');
  if (allowAll) {
    return true;
  }

  if (/(?:^|[^\d])>{1,2}\s*\/(?!dev\/null\b|tmp\/|var\/tmp\/)/.test(shellPart)) {
    return false;
  }

  const effectiveAllowed = [...allowed, ...DEFAULT_SAFE_DEV_PREFIXES];
  const hasActionSegment = analysis.segments.some((seg) => !isPureEnvAssignment(seg) && !isSafeNavigationSegment(seg));
  if (!hasActionSegment) {
    return analysis.segments.every((seg) => isSafeNavigationSegment(seg) || matchesCommandPrefix(seg, effectiveAllowed));
  }

  return analysis.segments.every(
    (segment) =>
      isPureEnvAssignment(segment) ||
      isSafeNavigationSegment(segment) ||
      matchesCommandPrefix(segment, effectiveAllowed)
  );
}

/**
 * @param {string} command
 * @param {number} [depth]
 * @returns {string[]}
 */
export function shellCommandPositions(command, depth = 0) {
  const text = stripHeredocBodies(command).replace(/\\\r?\n/g, ' ');
  /** @type {string[]} */
  const parts = [];
  let current = '';
  /** @type {string | undefined} */
  let quote;
  const flush = () => {
    parts.push(current);
    current = '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '\\' && quote !== "'" && i + 1 < text.length) {
      current += char + text[i + 1];
      i += 1;
      continue;
    }
    if (quote === "'") {
      current += char;
      if (char === "'") quote = undefined;
      continue;
    }
    if (char === '$' && text[i + 1] === '(') {
      flush();
      i += 1;
      continue;
    }
    if (char === '`') {
      flush();
      continue;
    }
    if (quote === '"') {
      current += char;
      if (char === '"') quote = undefined;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      current += char;
      continue;
    }
    if (';&|\n(){}'.includes(char)) {
      flush();
      continue;
    }
    current += char;
  }
  flush();
  /** @type {string[]} */
  const out = [];
  for (const part of parts) {
    const fragment = part.trim().replace(/^(?:(?:if|then|else|elif|do|while|until|exec|!)\s+)+/, '').trim();
    if (!fragment) continue;
    out.push(fragment);
    const nested =
      /^(?:\S*\/)?(?:sh|bash|zsh|dash|ksh)\s+(?:\S+\s+)*?-[a-z]*c\s+(["'])([\s\S]*)\1/.exec(fragment) ||
      /^eval\s+(["']?)([\s\S]*)\1\s*$/.exec(fragment);
    if (nested && depth < 2) {
      out.push(...shellCommandPositions(nested[2], depth + 1));
    }
  }
  return out;
}

/**
 * 4.2 Full Auto: every command runs without asking, including shell syntax the parser cannot
 * reduce to plain commands, unless a guardrail refuses it (`protected-config:`, `deniedCommands`, `sudo`).
 * @param {string} command
 * @param {string[]} allowed
 * @param {string[]} denied
 * @returns {{ rule: string, reason: string } | undefined}
 */
export function fullAutoCommandBlock(command, allowed, denied) {
  const protectedHit = commandTouchesProtectedConfig(command);
  if (protectedHit) {
    return { rule: `protected-config: ${protectedHit}`, reason: `The command touches a protected config (${protectedHit}).` };
  }
  const analysis = analyzeShellCommand(command);
  const segments = Array.from(
    new Set([
      ...analysis.segments,
      ...splitCommandChain(stripHeredocBodies(command)),
      ...shellCommandPositions(command),
      command.trim(),
    ].filter(Boolean))
  );
  const sudoAllowed = allowed.some((entry) => entry.trim() === 'sudo' || entry.trim().startsWith('sudo '));
  for (const segment of segments) {
    if (matchesCommandPrefix(segment, denied)) {
      return { rule: 'deniedCommands', reason: `'${segment.slice(0, 80)}' matches a denied command prefix.` };
    }
    if (!sudoAllowed && /^sudo(?:\s|$)/.test(stripLeadingCommandWrappers(segment))) {
      return { rule: 'sudo', reason: 'sudo needs an explicit entry in the allowed commands (it would wait for a password).' };
    }
  }
  return undefined;
}
