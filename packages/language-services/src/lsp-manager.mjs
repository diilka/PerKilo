import * as path from 'node:path';
import {
  isInsideWorkspace,
  resolveRealPathSafe,
  resolveWorkspacePath,
  toPosixRelative,
} from '@perkilo/policy';
import {
  KNOWN_SERVER_SPECS,
  fileUriToPath,
  findExecutableOnPath,
  loadLspConfigs,
  normalizeExt,
  pathToUri,
} from './lsp-config.mjs';
import { StdioLspClient } from './lsp-client.mjs';

/** @type {Record<number, string>} */
const SEVERITY_LABEL = {
  1: 'Error',
  2: 'Warning',
  3: 'Info',
  4: 'Hint',
};

/**
 * Formats an LSP Hover response into plain readable text.
 * @param {any} hover
 * @returns {string}
 */
export function formatHoverResult(hover) {
  if (!hover || !hover.contents) return '';
  const contents = hover.contents;
  if (typeof contents === 'string') return contents.trim();
  if (Array.isArray(contents)) {
    return contents
      .map((item) => (typeof item === 'string' ? item : item?.value || ''))
      .filter(Boolean)
      .join('\n\n')
      .trim();
  }
  if (typeof contents === 'object' && typeof contents.value === 'string') {
    return contents.value.trim();
  }
  return '';
}

/**
 * Normalizes Location / LocationLink arrays returned by definition / references.
 * @param {any} raw
 * @param {string} root
 */
export function normalizeLocations(raw, root) {
  const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
  return list
    .map((item) => {
      const uri = item.uri || item.targetUri;
      const range = item.range || item.targetSelectionRange || item.targetRange;
      if (!uri || !range?.start) return null;
      const absPath = fileUriToPath(uri);
      const rel = isInsideWorkspace(root, absPath) ? toPosixRelative(root, absPath) : absPath;
      return {
        path: absPath,
        relativePath: rel,
        line: Number(range.start.line ?? 0) + 1,
        column: Number(range.start.character ?? 0) + 1,
      };
    })
    .filter(Boolean);
}

/**
 * Normalizes LSP diagnostic items for UI Problems Drawer and post-write agent tool-result.
 * @param {any[]} items
 * @param {string} absPath
 * @param {string} root
 */
export function normalizeDiagnostics(items, absPath, root) {
  const rel = isInsideWorkspace(root, absPath) ? toPosixRelative(root, absPath) : absPath;
  return (Array.isArray(items) ? items : []).map((d) => ({
    path: absPath,
    relativePath: rel,
    line: Number(d?.range?.start?.line ?? 0) + 1,
    column: Number(d?.range?.start?.character ?? 0) + 1,
    severity: SEVERITY_LABEL[Number(d?.severity ?? 1)] || 'Error',
    severityCode: Number(d?.severity ?? 1),
    source: d?.source ? String(d.source) : undefined,
    code: d?.code !== undefined ? String(d.code) : undefined,
    message: String(d?.message || '').trim(),
  }));
}

/**
 * Manages LSP server lifecycle, WorkspaceTrust, document version guards,
 * UI queries (`definition`, `references`, `hover`, `diagnostics`), and post-write diagnostics.
 */
export class LspManager {
  /**
   * @param {{
   *   canonicalProjectRoot: string,
   *   documentService?: import('@perkilo/documents').DocumentService,
   *   trustProject?: boolean,
   *   homeDir?: string,
   *   requestTimeoutMs?: number,
   *   spawnFn?: typeof import('node:child_process').spawn,
   *   clientFactory?: (config: any, cwd: string) => StdioLspClient,
   * }} options
   */
  constructor(options) {
    this.canonicalProjectRoot =
      resolveRealPathSafe(options.canonicalProjectRoot) || options.canonicalProjectRoot;
    this.documentService = options.documentService ?? null;
    this.trustProject = options.trustProject === true;
    this.homeDir = options.homeDir;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.spawnFn = options.spawnFn;
    this.clientFactory = options.clientFactory;

    /** @type {Map<string, StdioLspClient>} */
    this.clients = new Map();
    /** @type {Map<string, any[]>} */
    this.diagnosticsCache = new Map();
    this.disposed = false;
  }

  /**
   * @param {boolean} trusted
   */
  async setProjectTrusted(trusted) {
    const next = Boolean(trusted);
    if (this.trustProject === next) return;
    this.trustProject = next;
    await this.dispose();
    this.disposed = false;
  }

  /**
   * Returns explicit capability matrix for supported languages without faking unavailable servers.
   */
  getCapabilities() {
    const configured = loadLspConfigs(this.canonicalProjectRoot, {
      homeDir: this.homeDir,
      trustProject: this.trustProject,
    });

    const configuredByExt = new Map();
    for (const cfg of configured) {
      if (!cfg) continue;
      for (const ext of cfg.extensions) {
        configuredByExt.set(ext, cfg);
      }
    }

    return KNOWN_SERVER_SPECS.map((spec) => {
      const custom = spec.extensions.map((ext) => configuredByExt.get(ext)).find(Boolean);
      const command = custom?.command || spec.command;
      const resolvedBin = findExecutableOnPath(command, this.canonicalProjectRoot);
      const running = Boolean(custom && this.clients.has(custom.name)) || this.clients.has(spec.id);
      return {
        id: spec.id,
        name: custom?.name || spec.name,
        languages: spec.languages,
        extensions: spec.extensions,
        available: Boolean(resolvedBin || custom),
        executablePath: resolvedBin,
        configured: Boolean(custom),
        running,
      };
    });
  }

  /**
   * @param {string} absPath
   */
  #resolveServerConfigForFile(absPath) {
    const ext = normalizeExt(path.extname(absPath));
    if (!ext) return null;

    const configured = loadLspConfigs(this.canonicalProjectRoot, {
      homeDir: this.homeDir,
      trustProject: this.trustProject,
    });
    for (const cfg of configured) {
      if (cfg && cfg.extensions.includes(ext)) {
        return cfg;
      }
    }

    // Auto-detect known bundled/system language server if executable exists
    for (const spec of KNOWN_SERVER_SPECS) {
      if (spec.extensions.includes(ext)) {
        const bin = findExecutableOnPath(spec.command, this.canonicalProjectRoot);
        if (bin) {
          return {
            name: spec.id,
            command: bin,
            args: spec.args,
            env: undefined,
            extensions: spec.extensions,
            extensionToLanguage: {},
            languageId: spec.languages[0],
            initializationOptions: undefined,
          };
        }
      }
    }
    return null;
  }

  /**
   * @param {string} absPath
   * @returns {StdioLspClient | null}
   */
  #getOrCreateClient(absPath) {
    if (this.disposed) return null;
    const cfg = this.#resolveServerConfigForFile(absPath);
    if (!cfg) return null;
    const existing = this.clients.get(cfg.name);
    if (existing) return existing;

    const client = this.clientFactory
      ? this.clientFactory(cfg, this.canonicalProjectRoot)
      : new StdioLspClient(cfg, this.canonicalProjectRoot, {
          requestTimeoutMs: this.requestTimeoutMs,
          spawnFn: this.spawnFn,
        });
    this.clients.set(cfg.name, client);
    return client;
  }

  /**
   * Resolves a file path safely inside the project root.
   * @param {string} rawPath
   */
  #resolveSafePath(rawPath) {
    const resolved = resolveWorkspacePath(this.canonicalProjectRoot, rawPath);
    const real = resolveRealPathSafe(resolved) || resolved;
    return real;
  }

  /**
   * Gets current document text & version from DocumentService (if open) or disk.
   * @param {string} absPath
   */
  #getDocumentState(absPath) {
    const tab = this.documentService?.getTab(absPath);
    if (tab) {
      return { text: tab.content, version: tab.version };
    }
    return { text: undefined, version: undefined };
  }

  /**
   * Checks whether document version is still current after an async LSP call.
   * @param {string} absPath
   * @param {number | undefined} expectedVersion
   * @returns {boolean}
   */
  #isVersionCurrent(absPath, expectedVersion) {
    if (expectedVersion === undefined || !this.documentService) return true;
    const tab = this.documentService.getTab(absPath);
    return !tab || tab.version === expectedVersion;
  }

  /**
   * Executes `definition`, `references`, `hover`, or `diagnosticsPreview` on a document.
   *
   * @param {{
   *   operation: 'definition' | 'references' | 'hover' | 'diagnosticsPreview',
   *   path: string,
   *   line?: number,
   *   column?: number,
   *   signal?: AbortSignal,
   * }} request
   */
  async query(request) {
    if (!request?.path || typeof request.path !== 'string') {
      return { ok: false, error: { code: 'ERR_INVALID_URI', message: 'File path is required.' } };
    }
    let absPath;
    try {
      absPath = this.#resolveSafePath(request.path);
    } catch (err) {
      return {
        ok: false,
        error: { code: 'ERR_INVALID_URI', message: err instanceof Error ? err.message : String(err) },
      };
    }

    const client = this.#getOrCreateClient(absPath);
    if (!client) {
      return {
        ok: false,
        unsupported: true,
        error: {
          code: 'ERR_UNSUPPORTED_LANGUAGE',
          message: `No language server available for '${path.basename(absPath)}'.`,
        },
      };
    }

    const docState = this.#getDocumentState(absPath);
    try {
      const uri = await client.syncDocument(absPath, docState);
      const line0 = Math.max(0, Number(request.line ?? 1) - 1);
      const col0 = Math.max(0, Number(request.column ?? 1) - 1);
      const position = { line: line0, character: col0 };

      if (request.operation === 'diagnosticsPreview') {
        const rawDiags = await client.getDiagnosticsForUri(uri, 250);
        if (!this.#isVersionCurrent(absPath, docState.version)) {
          return { ok: false, stale: true, error: { code: 'ERR_STALE_DOCUMENT', message: 'Document changed during LSP query.' } };
        }
        const diagnostics = normalizeDiagnostics(rawDiags, absPath, this.canonicalProjectRoot);
        this.diagnosticsCache.set(absPath, diagnostics);
        return { ok: true, operation: 'diagnosticsPreview', path: absPath, version: docState.version, diagnostics };
      }

      if (request.operation === 'definition') {
        const raw = await client.request(
          'textDocument/definition',
          { textDocument: { uri }, position },
          request.signal
        );
        if (!this.#isVersionCurrent(absPath, docState.version)) {
          return { ok: false, stale: true, error: { code: 'ERR_STALE_DOCUMENT', message: 'Document changed during LSP query.' } };
        }
        return {
          ok: true,
          operation: 'definition',
          locations: normalizeLocations(raw, this.canonicalProjectRoot),
        };
      }

      if (request.operation === 'references') {
        const raw = await client.request(
          'textDocument/references',
          { textDocument: { uri }, position, context: { includeDeclaration: true } },
          request.signal
        );
        if (!this.#isVersionCurrent(absPath, docState.version)) {
          return { ok: false, stale: true, error: { code: 'ERR_STALE_DOCUMENT', message: 'Document changed during LSP query.' } };
        }
        return {
          ok: true,
          operation: 'references',
          locations: normalizeLocations(raw, this.canonicalProjectRoot),
        };
      }

      if (request.operation === 'hover') {
        const raw = await client.request(
          'textDocument/hover',
          { textDocument: { uri }, position },
          request.signal
        );
        if (!this.#isVersionCurrent(absPath, docState.version)) {
          return { ok: false, stale: true, error: { code: 'ERR_STALE_DOCUMENT', message: 'Document changed during LSP query.' } };
        }
        return {
          ok: true,
          operation: 'hover',
          hoverText: formatHoverResult(raw),
        };
      }

      return { ok: false, error: { code: 'ERR_UNKNOWN_OPERATION', message: `Unsupported LSP operation: ${request.operation}` } };
    } catch (err) {
      return {
        ok: false,
        error: {
          code: request.signal?.aborted ? 'ERR_CANCELLED' : 'ERR_LSP_FAILED',
          message: err instanceof Error ? err.message : String(err),
        },
      };
    }
  }

  /**
   * Post-write diagnostics adapter for `BrokerAgentHost.getDiagnostics(absPath)` (P-012.2).
   * Returns a concise formatted string of Error/Warning diagnostics, or '' when none/unavailable.
   *
   * @param {string} absPath
   * @returns {Promise<string>}
   */
  async getPostWriteDiagnosticsText(absPath) {
    const res = await this.query({
      operation: 'diagnosticsPreview',
      path: absPath,
    });
    if (!res.ok || !Array.isArray(res.diagnostics) || res.diagnostics.length === 0) {
      return '';
    }
    const relevant = res.diagnostics.filter((d) => d.severityCode <= 2);
    if (relevant.length === 0) return '';
    return relevant
      .slice(0, 20)
      .map((d) => `[${d.severity}] ${d.relativePath}:${d.line}:${d.column} — ${d.message}`)
      .join('\n');
  }

  /**
   * Returns all cached diagnostics across the workspace for the Problems Drawer.
   */
  getAllDiagnostics() {
    /** @type {any[]} */
    const all = [];
    for (const items of this.diagnosticsCache.values()) {
      all.push(...items);
    }
    return all;
  }

  /**
   * Notifies active LSP server that a document was closed.
   * @param {string} absPath
   */
  closeDocument(absPath) {
    for (const client of this.clients.values()) {
      client.closeDocument(absPath);
    }
  }

  /**
   * Shuts down all running LSP server processes cleanly (project switch or app exit).
   */
  async dispose() {
    this.disposed = true;
    const closing = [...this.clients.values()].map((c) => c.close());
    this.clients.clear();
    this.diagnosticsCache.clear();
    await Promise.allSettled(closing);
  }
}

export { pathToUri };
