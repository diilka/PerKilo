import * as path from 'node:path';
import {
  isInsideWorkspace,
  resolveRealPathSafe,
  resolveWorkspacePath,
  toPosixRelative,
} from '@perkilo/policy';
import { FILE_ERROR_CODES, FileBrokerError, computeContentHash } from '@perkilo/host-files';

/**
 * @typedef {{
 *   startOffset: number,
 *   endOffset: number,
 *   startLine: number,
 *   startColumn: number,
 *   endLine: number,
 *   endColumn: number,
 * }} DocumentSelection
 *
 * @typedef {{
 *   path: string,
 *   relativePath: string,
 *   name: string,
 *   languageId: string,
 *   content: string,
 *   version: number,
 *   hash: string,
 *   dirty: boolean,
 *   diskConflict: boolean,
 *   baseDiskHash: string | null,
 *   selection: DocumentSelection,
 *   updatedAt: number,
 *   readOnly?: boolean,
 * }} DocumentTabSnapshot
 *
 * @typedef {{
 *   activePath: string | null,
 *   tabs: DocumentTabSnapshot[],
 * }} DocumentsStateSnapshot
 */

/** @type {Record<string, string>} */
const EXT_TO_LANGUAGE = {
  '.js': 'javascript',
  '.mjs': 'javascript',
  '.cjs': 'javascript',
  '.jsx': 'javascript',
  '.ts': 'typescript',
  '.mts': 'typescript',
  '.cts': 'typescript',
  '.tsx': 'typescript',
  '.json': 'json',
  '.py': 'python',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.css': 'css',
  '.html': 'html',
  '.htm': 'html',
  '.sh': 'shellscript',
  '.zsh': 'shellscript',
  '.yml': 'yaml',
  '.yaml': 'yaml',
  '.rs': 'rust',
  '.go': 'go',
  '.swift': 'swift',
};

/**
 * Infers language identifier from file extension.
 * @param {string} filePath
 * @returns {string}
 */
export function inferLanguageId(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return EXT_TO_LANGUAGE[ext] || 'plaintext';
}

/**
 * Computes line/column (1-based) from character offset.
 * @param {string} text
 * @param {number} offset
 * @returns {{ line: number, column: number }}
 */
export function offsetToLineColumn(text, offset) {
  const clamped = Math.max(0, Math.min(offset, text.length));
  let line = 1;
  let lastNl = -1;
  for (let i = 0; i < clamped; i += 1) {
    if (text.charCodeAt(i) === 10) {
      line += 1;
      lastNl = i;
    }
  }
  return { line, column: clamped - lastNl };
}

/**
 * Computes character offset from 1-based line and column.
 * @param {string} text
 * @param {number} line
 * @param {number} [column]
 * @returns {number}
 */
export function lineColumnToOffset(text, line, column = 1) {
  const targetLine = Math.max(1, Math.floor(line));
  const targetCol = Math.max(1, Math.floor(column));
  let currentLine = 1;
  let i = 0;
  while (i < text.length && currentLine < targetLine) {
    if (text.charCodeAt(i) === 10) {
      currentLine += 1;
    }
    i += 1;
  }
  let lineEnd = i;
  while (lineEnd < text.length && text.charCodeAt(lineEnd) !== 10) {
    lineEnd += 1;
  }
  return Math.min(i + targetCol - 1, lineEnd);
}

/**
 * @param {string} text
 * @param {Partial<DocumentSelection>} [sel]
 * @returns {DocumentSelection}
 */
export function normalizeSelection(text, sel) {
  const len = text.length;
  const rawStart = Number.isFinite(sel?.startOffset) ? Number(sel?.startOffset) : 0;
  const rawEnd = Number.isFinite(sel?.endOffset) ? Number(sel?.endOffset) : rawStart;
  const startOffset = Math.max(0, Math.min(len, Math.floor(rawStart)));
  const endOffset = Math.max(startOffset, Math.min(len, Math.floor(rawEnd)));
  const startPos = offsetToLineColumn(text, startOffset);
  const endPos = offsetToLineColumn(text, endOffset);
  return {
    startOffset,
    endOffset,
    startLine: startPos.line,
    startColumn: startPos.column,
    endLine: endPos.line,
    endColumn: endPos.column,
  };
}

/**
 * Canonical owner of open editor documents, tabs, active document, selections,
 * monotonic document versions, and coordination with FileBroker/DocumentStore.
 *
 * Never maintains a divergent second write path: all reads/writes go through FileBroker.
 */
export class DocumentService {
  /**
   * @param {{
   *   fileBroker: import('@perkilo/host-files').FileBroker,
   *   onEvent?: (event: { type: string, [key: string]: unknown }) => void,
   *   now?: () => number,
   * }} options
   */
  constructor(options) {
    if (!options?.fileBroker) {
      throw new Error('DocumentService requires a fileBroker instance.');
    }
    this.fileBroker = options.fileBroker;
    this.documentStore = options.fileBroker.documentStore;
    this.onEvent = options.onEvent;
    this.now = options.now ?? (() => Date.now());

    /** @type {Map<string, {
     *   path: string,
     *   relativePath: string,
     *   name: string,
     *   languageId: string,
     *   version: number,
     *   selection: DocumentSelection,
     *   diskConflict: boolean,
     *   updatedAt: number,
     * }>} */
    this.tabs = new Map();
    /** @type {string | null} */
    this.activePath = null;
  }

  /**
   * @param {string} rawPath
   * @returns {string}
   */
  #resolveKey(rawPath) {
    const policy = this.fileBroker.policyContext;
    const resolved = resolveWorkspacePath(
      this.fileBroker.canonicalProjectRoot,
      rawPath,
      policy?.home
    );
    return resolveRealPathSafe(resolved) || resolved;
  }

  /**
   * @param {string} key
   * @returns {DocumentTabSnapshot | null}
   */
  #buildTabSnapshot(key) {
    const meta = this.tabs.get(key);
    if (!meta) return null;
    const record = this.documentStore.getDocument(key);
    if (!record) return null;
    return {
      path: meta.path,
      relativePath: meta.relativePath,
      name: meta.name,
      languageId: meta.languageId,
      content: record.content,
      version: meta.version,
      hash: record.hash,
      dirty: record.dirty,
      diskConflict: meta.diskConflict,
      baseDiskHash: record.baseDiskHash,
      selection: { ...meta.selection },
      updatedAt: meta.updatedAt,
    };
  }

  /**
   * @returns {DocumentsStateSnapshot}
   */
  getStateSnapshot() {
    /** @type {DocumentTabSnapshot[]} */
    const tabs = [];
    for (const key of this.tabs.keys()) {
      const snap = this.#buildTabSnapshot(key);
      if (snap) tabs.push(snap);
    }
    return {
      activePath: this.activePath,
      tabs,
    };
  }

  /**
   * @param {string} filePath
   * @returns {DocumentTabSnapshot | null}
   */
  getTab(filePath) {
    const key = this.#resolveKey(filePath);
    return this.#buildTabSnapshot(key);
  }

  /**
   * @returns {DocumentTabSnapshot | null}
   */
  getActiveTab() {
    if (!this.activePath) return null;
    return this.#buildTabSnapshot(this.activePath);
  }

  /**
   * Opens a file through FileBroker (enforcing policy, binary, size, and symlink checks),
   * preserves an existing dirty buffer if already open, and optionally navigates to line/column.
   *
   * @param {{
   *   path: string,
   *   line?: number,
   *   column?: number,
   *   approvalResponse?: Record<string, unknown>,
   * }} request
   * @returns {Promise<{
   *   ok: boolean,
   *   tab?: DocumentTabSnapshot,
   *   status?: string,
   *   approvalRequest?: Record<string, unknown>,
   *   error?: { code: string, message: string },
   * }>}
   */
  async openDocument(request) {
    const rawPath = typeof request?.path === 'string' ? request.path.trim() : '';
    if (!rawPath) {
      return {
        ok: false,
        error: { code: FILE_ERROR_CODES.ERR_NOT_FOUND, message: 'Document path must be non-empty.' },
      };
    }

    const key = this.#resolveKey(rawPath);
    const existingMeta = this.tabs.get(key);
    const existingStore = this.documentStore.getDocument(key);

    // If already open and dirty, do NOT overwrite unsaved buffer from disk.
    if (existingMeta && existingStore && existingStore.dirty) {
      if (Number.isFinite(request.line)) {
        const offset = lineColumnToOffset(
          existingStore.content,
          Number(request.line),
          Number.isFinite(request.column) ? Number(request.column) : 1
        );
        existingMeta.selection = normalizeSelection(existingStore.content, {
          startOffset: offset,
          endOffset: offset,
        });
      }
      this.activePath = key;
      const tab = this.#buildTabSnapshot(key);
      this.onEvent?.({ type: 'document.opened', path: key, version: existingMeta.version, activePath: this.activePath });
      return { ok: true, tab: /** @type {DocumentTabSnapshot} */ (tab) };
    }

    // Read full file through FileBroker (maxLines: 1, maxChars: 0 returns full bounded content in state/FileBroker)
    let readRes;
    try {
      readRes = await this.fileBroker.readFile({
        path: rawPath,
        maxLines: 1,
        maxChars: 0,
        approvalResponse: /** @type {any} */ (request.approvalResponse),
      });
    } catch (err) {
      const code = err instanceof FileBrokerError ? err.code : FILE_ERROR_CODES.ERR_PERMISSION_DENIED;
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: { code, message },
      };
    }

    if (!readRes.ok) {
      if (readRes.status === 'approval_required') {
        return {
          ok: false,
          status: 'approval_required',
          approvalRequest: readRes.approvalRequest,
        };
      }
      const errObj = /** @type {{ error?: { code?: string, message?: string } }} */ (readRes);
      return {
        ok: false,
        error: {
          code: errObj.error?.code || FILE_ERROR_CODES.ERR_PERMISSION_DENIED,
          message: errObj.error?.message || `Cannot open '${rawPath}'.`,
        },
      };
    }

    const canonical = readRes.realPath || key;
    const state = await this.documentStore.readCurrentState(canonical, canonical);
    if (!state.exists || state.content === null) {
      return {
        ok: false,
        error: { code: FILE_ERROR_CODES.ERR_NOT_FOUND, message: `File not found: '${rawPath}'.` },
      };
    }

    const record = this.documentStore.openDocument(canonical, state.content);
    const relativePath = isInsideWorkspace(this.fileBroker.canonicalProjectRoot, canonical)
      ? toPosixRelative(this.fileBroker.canonicalProjectRoot, canonical)
      : canonical;

    const prevVersion = existingMeta?.version ?? 0;
    const initialOffset = Number.isFinite(request.line)
      ? lineColumnToOffset(
          record.content,
          Number(request.line),
          Number.isFinite(request.column) ? Number(request.column) : 1
        )
      : existingMeta?.selection?.startOffset ?? 0;

    const meta = {
      path: canonical,
      relativePath,
      name: path.basename(canonical),
      languageId: inferLanguageId(canonical),
      version: prevVersion + 1,
      selection: normalizeSelection(record.content, { startOffset: initialOffset, endOffset: initialOffset }),
      diskConflict: false,
      updatedAt: this.now(),
    };
    this.tabs.set(canonical, meta);
    this.activePath = canonical;

    const tab = /** @type {DocumentTabSnapshot} */ (this.#buildTabSnapshot(canonical));
    this.onEvent?.({
      type: 'document.opened',
      path: canonical,
      relativePath,
      languageId: meta.languageId,
      version: meta.version,
      content: record.content,
      activePath: this.activePath,
    });
    return { ok: true, tab };
  }

  /**
   * Switches active tab without re-reading disk.
   * @param {string} filePath
   * @returns {DocumentTabSnapshot | null}
   */
  setActiveDocument(filePath) {
    const key = this.#resolveKey(filePath);
    if (!this.tabs.has(key)) return null;
    this.activePath = key;
    const tab = this.#buildTabSnapshot(key);
    this.onEvent?.({ type: 'document.activated', path: key, version: tab?.version ?? 0 });
    return tab;
  }

  /**
   * Updates selection / cursor position for an open document.
   * @param {{ path: string, startOffset: number, endOffset: number }} input
   * @returns {DocumentTabSnapshot | null}
   */
  updateSelection(input) {
    const key = this.#resolveKey(input.path);
    const meta = this.tabs.get(key);
    const rec = this.documentStore.getDocument(key);
    if (!meta || !rec) return null;
    meta.selection = normalizeSelection(rec.content, input);
    meta.updatedAt = this.now();
    this.onEvent?.({
      type: 'document.selectionChanged',
      path: key,
      version: meta.version,
      selection: meta.selection,
    });
    return this.#buildTabSnapshot(key);
  }

  /**
   * Updates in-memory buffer content (dirty: true) with expectedVersion guard.
   * @param {{
   *   path: string,
   *   content: string,
   *   expectedVersion?: number,
   *   selection?: Partial<DocumentSelection>,
   * }} input
   * @returns {{ ok: boolean, tab?: DocumentTabSnapshot, error?: { code: string, message: string } }}
   */
  updateBuffer(input) {
    const key = this.#resolveKey(input.path);
    const meta = this.tabs.get(key);
    if (!meta) {
      return {
        ok: false,
        error: { code: FILE_ERROR_CODES.ERR_NOT_FOUND, message: `Document is not open: '${input.path}'.` },
      };
    }
    if (input.expectedVersion !== undefined && input.expectedVersion !== meta.version) {
      return {
        ok: false,
        error: {
          code: FILE_ERROR_CODES.ERR_STALE_DOCUMENT,
          message: `Stale document version for '${meta.relativePath}': expected ${input.expectedVersion}, actual ${meta.version}.`,
        },
      };
    }

    const content = typeof input.content === 'string' ? input.content : '';
    const record = this.documentStore.setUnsavedContent(key, content);
    meta.version += 1;
    meta.updatedAt = this.now();
    if (input.selection) {
      meta.selection = normalizeSelection(record.content, input.selection);
    } else {
      meta.selection = normalizeSelection(record.content, meta.selection);
    }

    const tab = /** @type {DocumentTabSnapshot} */ (this.#buildTabSnapshot(key));
    this.onEvent?.({
      type: 'document.changed',
      path: key,
      version: meta.version,
      dirty: record.dirty,
      content: record.content,
    });
    return { ok: true, tab };
  }

  /**
   * Saves an open document atomically via FileBroker (previewEdit -> applyEdit).
   * Enforces expectedVersion, TOCTOU realpath checks, and approval flow.
   *
   * @param {{
   *   path: string,
   *   expectedVersion?: number,
   *   approvalResponse?: Record<string, unknown>,
   * }} request
   * @returns {Promise<{
   *   ok: boolean,
   *   tab?: DocumentTabSnapshot,
   *   status?: string,
   *   approvalRequest?: Record<string, unknown>,
   *   error?: { code: string, message: string },
   * }>}
   */
  async saveDocument(request) {
    const key = this.#resolveKey(request.path);
    const meta = this.tabs.get(key);
    const record = this.documentStore.getDocument(key);
    if (!meta || !record) {
      return {
        ok: false,
        error: { code: FILE_ERROR_CODES.ERR_NOT_FOUND, message: `Document is not open: '${request.path}'.` },
      };
    }
    if (request.expectedVersion !== undefined && request.expectedVersion !== meta.version) {
      return {
        ok: false,
        error: {
          code: FILE_ERROR_CODES.ERR_STALE_DOCUMENT,
          message: `Stale document version on save: expected ${request.expectedVersion}, actual ${meta.version}.`,
        },
      };
    }

    try {
      const preview = await this.fileBroker.previewEdit({
        path: key,
        operation: 'write_to_file',
        content: record.content,
        allowUnsavedOverwrite: true,
      });

      if (preview.status === 'approval_required' && !request.approvalResponse) {
        return {
          ok: false,
          status: 'approval_required',
          approvalRequest: {
            ...preview.approvalRequest,
            targetPath: key,
            diff: preview.diff,
            stats: preview.stats,
          },
        };
      }

      const applied = await this.fileBroker.applyEdit({
        previewId: preview.previewId,
        approvalResponse: /** @type {any} */ (request.approvalResponse),
      });

      // Re-read from disk to confirm saved content and sync DocumentStore cleanly
      const verified = await this.documentStore.readCurrentState(applied.realPath, applied.realPath);
      if (verified.exists && verified.content !== null) {
        this.documentStore.markSaved(applied.realPath, verified.content);
      } else {
        this.documentStore.markSaved(key, record.content);
      }

      meta.diskConflict = false;
      meta.updatedAt = this.now();
      const tab = /** @type {DocumentTabSnapshot} */ (this.#buildTabSnapshot(key));
      this.onEvent?.({
        type: 'document.saved',
        path: key,
        version: meta.version,
        hash: applied.hash,
      });
      return { ok: true, tab };
    } catch (err) {
      const code = err instanceof FileBrokerError ? err.code : FILE_ERROR_CODES.ERR_INVALID_OPERATION;
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: { code, message },
      };
    }
  }

  /**
   * Closes an open tab. Refuses without `force: true` if buffer has unsaved changes.
   * @param {{ path: string, force?: boolean }} request
   * @returns {{ ok: boolean, reason?: string, activePath: string | null }}
   */
  closeDocument(request) {
    const key = this.#resolveKey(request.path);
    const meta = this.tabs.get(key);
    if (!meta) {
      return { ok: true, activePath: this.activePath };
    }
    const record = this.documentStore.getDocument(key);
    if (record?.dirty && !request.force) {
      return { ok: false, reason: 'dirty_confirm_required', activePath: this.activePath };
    }

    this.tabs.delete(key);
    this.documentStore.closeDocument(key);
    if (this.activePath === key) {
      const remaining = [...this.tabs.keys()];
      this.activePath = remaining.length > 0 ? remaining[remaining.length - 1] : null;
    }

    this.onEvent?.({
      type: 'document.closed',
      path: key,
      activePath: this.activePath,
    });
    return { ok: true, activePath: this.activePath };
  }

  /**
   * Synchronizes an open tab when an external actor (agent edit or disk watcher) modifies a file.
   * Never silently overwrites a dirty buffer; instead flags `diskConflict: true`.
   *
   * @param {string} filePath
   * @returns {Promise<{ updated: boolean, conflict: boolean, tab: DocumentTabSnapshot | null }>}
   */
  async syncFromDisk(filePath) {
    const key = this.#resolveKey(filePath);
    const meta = this.tabs.get(key);
    if (!meta) {
      return { updated: false, conflict: false, tab: null };
    }

    const state = await this.documentStore.readCurrentState(key, key);
    if (!state.exists || state.content === null) {
      meta.diskConflict = true;
      return { updated: false, conflict: true, tab: this.#buildTabSnapshot(key) };
    }

    if (state.dirty) {
      meta.diskConflict = state.diskConflict;
      return { updated: false, conflict: state.diskConflict, tab: this.#buildTabSnapshot(key) };
    }

    const current = this.documentStore.getDocument(key);
    if (!current || current.hash !== state.hash) {
      this.documentStore.openDocument(key, state.content);
      meta.version += 1;
      meta.diskConflict = false;
      meta.selection = normalizeSelection(state.content, meta.selection);
      meta.updatedAt = this.now();
      const tab = this.#buildTabSnapshot(key);
      this.onEvent?.({
        type: 'document.synced',
        path: key,
        version: meta.version,
        content: state.content,
      });
      return { updated: true, conflict: false, tab };
    }

    return { updated: false, conflict: false, tab: this.#buildTabSnapshot(key) };
  }

  /**
   * Lists workspace files safely via FileBroker for the editor file picker.
   * @param {{ path?: string, recursive?: boolean }} [options]
   */
  async listWorkspaceFiles(options = {}) {
    return this.fileBroker.listFiles({
      path: options.path ?? '.',
      recursive: options.recursive ?? true,
    });
  }

  /**
   * Exports serializable tab state (paths and cursor selections only) for persistence across restarts.
   */
  getRestorableState() {
    const openFiles = [];
    for (const [key, meta] of this.tabs.entries()) {
      openFiles.push({
        path: key,
        startOffset: meta.selection.startOffset,
        endOffset: meta.selection.endOffset,
      });
    }
    return {
      activePath: this.activePath,
      openFiles,
    };
  }

  /**
   * Restores previously open tabs after startup or project switch.
   * @param {{ activePath?: string | null, openFiles?: Array<{ path: string, startOffset?: number, endOffset?: number }> }} saved
   */
  async restoreState(saved) {
    if (!saved || !Array.isArray(saved.openFiles)) return;
    for (const item of saved.openFiles.slice(0, 12)) {
      if (!item || typeof item.path !== 'string') continue;
      const res = await this.openDocument({ path: item.path });
      if (res.ok && res.tab && Number.isFinite(item.startOffset)) {
        this.updateSelection({
          path: res.tab.path,
          startOffset: Number(item.startOffset),
          endOffset: Number.isFinite(item.endOffset) ? Number(item.endOffset) : Number(item.startOffset),
        });
      }
    }
    if (typeof saved.activePath === 'string') {
      this.setActiveDocument(saved.activePath);
    }
  }
}

export { computeContentHash };
