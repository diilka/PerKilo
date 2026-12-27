import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { toPosixRelative } from '@perkilo/policy';

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  '.next',
  '.nuxt',
  'coverage',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  '.turbo',
  '.cache',
  '.perplexicode',
  '.perkilo',
]);

const CODE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.mts', '.cts',
  '.js', '.jsx', '.mjs', '.cjs',
  '.py', '.go', '.rs', '.java', '.kt', '.cs',
  '.c', '.cc', '.cpp', '.h', '.hpp', '.swift', '.rb', '.php',
]);

const MAX_FILE_BYTES = 256 * 1024;

export const REPO_MAP_NO_WORKSPACE_TEXT =
  '# Repository Map (skipped: workspace is root or home directory; open a project folder to enable @repo.)';

/**
 * Checks whether a directory is too broad to scan (e.g. filesystem root or user home).
 * @param {string} cwd
 * @returns {boolean}
 */
export function isBroadScanRoot(cwd) {
  if (!cwd) return true;
  const resolved = path.resolve(cwd);
  const parsed = path.parse(resolved);
  if (resolved === parsed.root) return true;
  const home = os.homedir();
  if (home && resolved === path.resolve(home)) return true;
  return false;
}

/**
 * @param {string} relPath
 * @returns {boolean}
 */
export function isTestFilePath(relPath) {
  const lower = relPath.replace(/\\/g, '/').toLowerCase();
  const base = path.posix.basename(lower);
  if (
    lower.startsWith('test/')
    || lower.startsWith('tests/')
    || lower.startsWith('__tests__/')
    || lower.includes('/__tests__/')
    || lower.includes('/test/')
    || lower.includes('/tests/')
  ) {
    return true;
  }
  return (
    /\.(test|spec)\.[a-z0-9]+$/.test(base)
    || /_test\.[a-z0-9]+$/.test(base)
    || /^test_[^/]+\.[a-z0-9]+$/.test(base)
  );
}

/**
 * @param {string} line
 * @param {number} [maxLen]
 * @returns {string}
 */
function cleanSignature(line, maxLen = 100) {
  const compact = line
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/, '')
    .replace(/\s+/g, ' ')
    .replace(/\{\s*$/, '')
    .trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 3)}...`;
}

/**
 * Lightweight regex-based symbol extractor for JS/TS/Python/Go/Rust/Swift.
 * @param {string} content
 * @param {string} ext
 * @returns {Array<{ kind: string, name: string, signature: string, exported: boolean, line: number }>}
 */
function extractSymbols(content, ext) {
  /** @type {Array<{ kind: string, name: string, signature: string, exported: boolean, line: number }>} */
  const symbols = [];
  const lines = content.split(/\r?\n/);

  for (let i = 0; i < lines.length && symbols.length < 30; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('#') || trimmed.startsWith('*')) {
      continue;
    }

    if (ext === '.py') {
      const pyMatch = /^(?:async\s+)?(def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
      if (pyMatch) {
        symbols.push({
          kind: pyMatch[1] === 'class' ? 'class' : 'function',
          name: pyMatch[2],
          signature: cleanSignature(trimmed),
          exported: !pyMatch[2].startsWith('_'),
          line: i + 1,
        });
      }
      continue;
    }

    const jsMatch = /^(export\s+(?:default\s+)?)?(?:async\s+)?(function|class|interface|type|enum|const)\s+([A-Za-z_$][A-Za-z0-9_$]*)/.exec(trimmed);
    if (jsMatch) {
      const isConstFunc = jsMatch[2] === 'const' && !trimmed.includes('=>') && !trimmed.includes('function');
      if (isConstFunc && !jsMatch[1]) continue;
      symbols.push({
        kind: jsMatch[2],
        name: jsMatch[3],
        signature: cleanSignature(trimmed),
        exported: Boolean(jsMatch[1]),
        line: i + 1,
      });
      continue;
    }

    const goRustMatch = /^(?:pub\s+)?(?:async\s+)?(fn|func|struct|trait|enum|protocol)\s+([A-Za-z_][A-Za-z0-9_]*)/.exec(trimmed);
    if (goRustMatch) {
      symbols.push({
        kind: goRustMatch[1],
        name: goRustMatch[2],
        signature: cleanSignature(trimmed),
        exported: trimmed.startsWith('pub ') || /^[A-Z]/.test(goRustMatch[2]),
        line: i + 1,
      });
    }
  }

  return symbols;
}

/**
 * Generates a ranked, character-bounded repository map.
 * @param {{
 *   cwd: string,
 *   maxChars?: number,
 *   activeFile?: string,
 *   openFiles?: string[],
 *   changedFiles?: string[],
 *   queryText?: string,
 *   maxFilesScan?: number,
 *   maxDirsScan?: number,
 * }} options
 * @returns {{
 *   text: string,
 *   totalFilesScanned: number,
 *   includedFiles: number,
 *   omittedFiles: number,
 *   maxChars: number,
 *   usedChars: number,
 *   files: Array<{ relPath: string, score: number, symbols: Array<{ kind: string, name: string, signature: string, exported: boolean, line: number }> }>,
 * }}
 */
export function buildRepoMap(options) {
  const maxChars = Math.max(500, options.maxChars ?? 6000);
  if (!options.cwd || isBroadScanRoot(options.cwd)) {
    return {
      text: REPO_MAP_NO_WORKSPACE_TEXT,
      totalFilesScanned: 0,
      includedFiles: 0,
      omittedFiles: 0,
      maxChars,
      usedChars: REPO_MAP_NO_WORKSPACE_TEXT.length,
      files: [],
    };
  }

  const cwd = path.resolve(options.cwd);
  const maxFilesScan = options.maxFilesScan ?? 500;
  const maxDirsScan = options.maxDirsScan ?? 1500;

  /** @type {string[]} */
  const queue = [cwd];
  /** @type {string[]} */
  const relFiles = [];
  let dirsVisited = 0;

  while (queue.length > 0 && dirsVisited < maxDirsScan && relFiles.length < maxFilesScan) {
    const dir = /** @type {string} */ (queue.shift());
    dirsVisited += 1;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.perkilo') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!IGNORED_DIRS.has(entry.name.toLowerCase())) {
          queue.push(full);
        }
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (CODE_EXTENSIONS.has(ext)) {
          relFiles.push(toPosixRelative(cwd, full));
          if (relFiles.length >= maxFilesScan) break;
        }
      }
    }
  }

  /** @param {string | undefined} p */
  const normalizeCandidate = (p) => {
    if (!p) return '';
    const abs = path.isAbsolute(p) ? p : path.resolve(cwd, p);
    return toPosixRelative(cwd, abs);
  };

  const activeRel = normalizeCandidate(options.activeFile);
  const openSet = new Set((options.openFiles || []).map(normalizeCandidate).filter(Boolean));
  const changedSet = new Set((options.changedFiles || []).map(normalizeCandidate).filter(Boolean));
  const queryTokens = (options.queryText || '')
    .toLowerCase()
    .split(/[^a-z0-9_]+/)
    .filter((t) => t.length >= 3);

  /** @type {Array<{ relPath: string, score: number, symbols: Array<{ kind: string, name: string, signature: string, exported: boolean, line: number }> }>} */
  const nodes = [];

  for (const relPath of relFiles) {
    const abs = path.join(cwd, relPath);
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      continue;
    }
    if (stat.size > MAX_FILE_BYTES) continue;

    let content = '';
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue;
    }

    const ext = path.extname(relPath).toLowerCase();
    const symbols = extractSymbols(content, ext);
    let score = isTestFilePath(relPath) ? 1 : 5;

    if (relPath === activeRel) score += 60;
    if (openSet.has(relPath)) score += 30;
    if (changedSet.has(relPath)) score += 25;
    score += Math.min(15, symbols.filter((s) => s.exported).length * 2);

    if (queryTokens.length > 0) {
      const lowerPath = relPath.toLowerCase();
      for (const tok of queryTokens) {
        if (lowerPath.includes(tok)) score += 14;
        if (symbols.some((s) => s.name.toLowerCase().includes(tok))) score += 12;
      }
    }

    nodes.push({ relPath, score, symbols });
  }

  nodes.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath));

  const lines = ['# Repository Map'];
  let usedChars = lines[0].length;
  let includedFiles = 0;

  for (const node of nodes) {
    const symLines = node.symbols
      .slice(0, 10)
      .map((s) => `  L${s.line}: ${s.signature}`);
    const block = symLines.length > 0
      ? `\n${node.relPath}\n${symLines.join('\n')}`
      : `\n${node.relPath}`;

    if (usedChars + block.length > maxChars) {
      break;
    }
    lines.push(block);
    usedChars += block.length;
    includedFiles += 1;
  }

  const omittedFiles = Math.max(0, nodes.length - includedFiles);
  if (omittedFiles > 0) {
    const footer = `\n... (${omittedFiles} more files omitted due to ${maxChars} char budget)`;
    if (usedChars + footer.length <= maxChars + 120) {
      lines.push(footer);
      usedChars += footer.length;
    }
  }

  const text = lines.join('');
  return {
    text,
    totalFilesScanned: relFiles.length,
    includedFiles,
    omittedFiles,
    maxChars,
    usedChars: text.length,
    files: nodes.slice(0, includedFiles),
  };
}
