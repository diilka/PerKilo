import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

/** @type {Record<string, string>} */
export const DEFAULT_EXT_TO_LANG = {
  '.ts': 'typescript',
  '.tsx': 'typescriptreact',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.js': 'javascript',
  '.jsx': 'javascriptreact',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.py': 'python',
  '.pyi': 'python',
  '.go': 'go',
  '.rs': 'rust',
  '.c': 'c',
  '.h': 'c',
  '.cpp': 'cpp',
  '.hpp': 'cpp',
  '.java': 'java',
  '.rb': 'ruby',
  '.swift': 'swift',
  '.kt': 'kotlin',
  '.lua': 'lua',
  '.sh': 'shellscript',
  '.json': 'json',
  '.yaml': 'yaml',
  '.yml': 'yaml',
};

/** @type {Record<string, string[]>} */
const LANG_DEFAULT_EXTENSIONS = {
  typescript: ['.ts', '.tsx', '.mts', '.cts'],
  javascript: ['.js', '.jsx', '.mjs', '.cjs'],
  python: ['.py', '.pyi'],
  go: ['.go'],
  rust: ['.rs'],
  c: ['.c', '.h'],
  cpp: ['.cpp', '.cc', '.cxx', '.hpp', '.hh'],
  java: ['.java'],
  swift: ['.swift'],
};

export const KNOWN_SERVER_SPECS = [
  { id: 'typescript', name: 'typescript-language-server', command: 'typescript-language-server', args: ['--stdio'], languages: ['typescript', 'javascript'], extensions: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'] },
  { id: 'python', name: 'pyright-langserver', command: 'pyright-langserver', args: ['--stdio'], languages: ['python'], extensions: ['.py', '.pyi'] },
  { id: 'go', name: 'gopls', command: 'gopls', args: [], languages: ['go'], extensions: ['.go'] },
  { id: 'rust', name: 'rust-analyzer', command: 'rust-analyzer', args: [], languages: ['rust'], extensions: ['.rs'] },
  { id: 'cpp', name: 'clangd', command: 'clangd', args: [], languages: ['c', 'cpp'], extensions: ['.c', '.h', '.cpp', '.hpp'] },
  { id: 'swift', name: 'sourcekit-lsp', command: 'sourcekit-lsp', args: [], languages: ['swift'], extensions: ['.swift'] },
];

/**
 * @param {string} ext
 * @returns {string}
 */
export function normalizeExt(ext) {
  const trimmed = String(ext || '').trim().toLowerCase();
  if (!trimmed) return '';
  return trimmed.startsWith('.') ? trimmed : `.${trimmed}`;
}

/**
 * Normalizes a file:// URI for consistent map lookups across platforms.
 * @param {string} uri
 * @returns {string}
 */
export function lspUriKey(uri) {
  try {
    const parsed = new URL(uri);
    return parsed.href;
  } catch {
    return String(uri || '');
  }
}

/**
 * Converts a file:// URI to a local filesystem path.
 * @param {string} uri
 * @returns {string}
 */
export function fileUriToPath(uri) {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== 'file:') return uri;
    return decodeURIComponent(parsed.pathname);
  } catch {
    return uri;
  }
}

/**
 * @param {string} absPath
 * @returns {string}
 */
export function pathToUri(absPath) {
  return pathToFileURL(absPath).toString();
}

/**
 * @param {string} name
 * @param {unknown} raw
 */
export function parseServerEntry(name, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  if (obj.disabled === true) {
    return undefined;
  }
  const command = typeof obj.command === 'string' ? obj.command.trim() : '';
  if (!command) {
    return undefined;
  }
  const args = Array.isArray(obj.args) ? obj.args.map((a) => String(a)) : [];
  /** @type {Record<string, string> | undefined} */
  const env =
    obj.env && typeof obj.env === 'object' && !Array.isArray(obj.env)
      ? Object.fromEntries(
          Object.entries(/** @type {Record<string, unknown>} */ (obj.env)).map(([k, v]) => [k, String(v)])
        )
      : undefined;

  /** @type {Record<string, string>} */
  const extensionToLanguage = {};
  if (
    obj.extensionToLanguage &&
    typeof obj.extensionToLanguage === 'object' &&
    !Array.isArray(obj.extensionToLanguage)
  ) {
    for (const [ext, lang] of Object.entries(
      /** @type {Record<string, unknown>} */ (obj.extensionToLanguage)
    )) {
      const norm = normalizeExt(ext);
      if (norm && typeof lang === 'string' && lang.trim()) {
        extensionToLanguage[norm] = lang.trim();
      }
    }
  }

  const explicitExts = Array.isArray(obj.extensions)
    ? obj.extensions.map((e) => normalizeExt(String(e))).filter(Boolean)
    : Array.isArray(obj.fileExtensions)
      ? obj.fileExtensions.map((e) => normalizeExt(String(e))).filter(Boolean)
      : [];

  const languageId =
    typeof obj.languageId === 'string' && obj.languageId.trim()
      ? obj.languageId.trim()
      : name.toLowerCase();

  const extensions = Array.from(
    new Set([
      ...explicitExts,
      ...Object.keys(extensionToLanguage),
      ...(LANG_DEFAULT_EXTENSIONS[languageId] || []),
      ...(LANG_DEFAULT_EXTENSIONS[name.toLowerCase()] || []),
    ])
  );

  const initializationOptions =
    obj.initializationOptions &&
    typeof obj.initializationOptions === 'object' &&
    !Array.isArray(obj.initializationOptions)
      ? /** @type {Record<string, unknown>} */ (obj.initializationOptions)
      : undefined;

  return {
    name,
    command,
    args,
    env,
    extensions,
    extensionToLanguage,
    languageId,
    initializationOptions,
  };
}

/**
 * Loads LSP server configurations from user and (when trusted) workspace `.lsp.json` files.
 * Project-scoped files are strictly ignored when `trustProject` is false.
 *
 * @param {string} cwd
 * @param {{ homeDir?: string, trustProject?: boolean }} [options]
 */
export function loadLspConfigs(cwd, options = {}) {
  const home = options.homeDir || process.env.HOME || os.homedir();
  const trustProject = options.trustProject === true;
  const candidates = [
    { file: path.join(home, '.perkilo', 'lsp.json'), projectScoped: false },
    { file: path.join(home, '.perplexicode', 'lsp.json'), projectScoped: false },
    { file: path.join(home, '.claude', '.lsp.json'), projectScoped: false },
    { file: path.join(cwd, '.perplexicode', 'lsp.json'), projectScoped: true },
    { file: path.join(cwd, '.lsp.json'), projectScoped: true },
  ];

  /** @type {Map<string, ReturnType<typeof parseServerEntry>>} */
  const byName = new Map();
  for (const candidate of candidates) {
    if (candidate.projectScoped && !trustProject) {
      continue;
    }
    if (!fs.existsSync(candidate.file)) {
      continue;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(candidate.file, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        continue;
      }
      const mapObj =
        parsed.servers && typeof parsed.servers === 'object' && !Array.isArray(parsed.servers)
          ? parsed.servers
          : parsed.lspServers && typeof parsed.lspServers === 'object' && !Array.isArray(parsed.lspServers)
            ? parsed.lspServers
            : parsed;
      for (const [name, rawEntry] of Object.entries(mapObj)) {
        const entry = parseServerEntry(name, rawEntry);
        if (entry) {
          byName.set(name, entry);
        }
      }
    } catch {
      // Ignore malformed config so other servers remain usable
    }
  }
  return [...byName.values()].filter(Boolean);
}

/**
 * Checks whether a workspace defines project-local `.lsp.json` servers.
 * @param {string} cwd
 * @returns {boolean}
 */
export function projectDefinesLspServers(cwd) {
  return (
    fs.existsSync(path.join(cwd, '.lsp.json')) ||
    fs.existsSync(path.join(cwd, '.perplexicode', 'lsp.json'))
  );
}

/**
 * Checks whether an executable command exists in PATH (or local node_modules/.bin).
 * @param {string} command
 * @param {string} cwd
 * @returns {string | null}
 */
export function findExecutableOnPath(command, cwd) {
  if (!command) return null;
  if (path.isAbsolute(command)) {
    return fs.existsSync(command) ? command : null;
  }
  const localBin = path.join(cwd, 'node_modules', '.bin', command);
  if (fs.existsSync(localBin)) {
    return localBin;
  }
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const dir of pathDirs) {
    const candidate = path.join(dir, command);
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // continue
    }
  }
  return null;
}
