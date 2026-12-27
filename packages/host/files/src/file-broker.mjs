import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  evaluateBrokerPolicy,
  isInsideWorkspace,
  resolveRealPathSafe,
  resolveWorkspacePath,
  toPosixRelative,
} from '@perkilo/policy';
import { ApprovalRegistry, computeArgsHash, redactSecrets } from '@perkilo/protocol';
import {
  BINARY_EXTENSIONS,
  BINARY_SNIFF_BYTES,
  FILE_ERROR_CODES,
  IGNORED_DIRS,
  MAX_DIFF_PREVIEW_LINES,
  MAX_LIST_ENTRIES,
  MAX_READ_CHARS,
  MAX_READ_FILE_BYTES,
  MAX_READ_LINES,
  MAX_SEARCH_FILES,
  MAX_SEARCH_FILE_BYTES,
  MAX_SEARCH_MATCHES,
} from './constants.mjs';
import {
  addLineNumbers,
  applySearchReplaceDiff,
  diffStats,
  formatLineDiff,
  replaceInFileContent,
  stripWrappingFence,
} from './diff.mjs';
import { DocumentStore, computeContentHash } from './document-model.mjs';

export class FileBrokerError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {Record<string, unknown>} [details]
   */
  constructor(code, message, details) {
    super(redactSecrets(message));
    this.name = 'FileBrokerError';
    this.code = code;
    this.details = details;
  }
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
export function isBinaryExtension(filePath) {
  return BINARY_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/**
 * @param {Buffer} buf
 * @returns {boolean}
 */
export function containsNullByte(buf) {
  const len = Math.min(buf.length, BINARY_SNIFF_BYTES);
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

/**
 * @param {unknown} err
 * @param {string} targetPath
 * @returns {FileBrokerError}
 */
function mapOsError(err, targetPath) {
  if (err instanceof FileBrokerError) {
    return err;
  }
  const nodeErr = /** @type {NodeJS.ErrnoException} */ (err);
  const code = nodeErr?.code;
  if (code === 'EACCES' || code === 'EPERM') {
    return new FileBrokerError(
      FILE_ERROR_CODES.ERR_OS_PERMISSION_DENIED,
      `OS permission denied (${code}) for '${targetPath}'.`,
      { osCode: code }
    );
  }
  if (code === 'ENOENT') {
    return new FileBrokerError(FILE_ERROR_CODES.ERR_NOT_FOUND, `Path not found: '${targetPath}'.`, { osCode: code });
  }
  if (code === 'EISDIR') {
    return new FileBrokerError(FILE_ERROR_CODES.ERR_IS_DIRECTORY, `'${targetPath}' is a directory.`, { osCode: code });
  }
  if (code === 'ENOTDIR') {
    return new FileBrokerError(FILE_ERROR_CODES.ERR_NOT_DIRECTORY, `'${targetPath}' is not a directory.`, {
      osCode: code,
    });
  }
  return new FileBrokerError(
    FILE_ERROR_CODES.ERR_INVALID_OPERATION,
    nodeErr?.message || `Filesystem error for '${targetPath}'.`,
    { osCode: code }
  );
}

/**
 * Policy-enforced file broker with TOCTOU/symlink guards, atomic writes,
 * approval binding, and single-source-of-truth document/checkpoint coordination.
 */
export class FileBroker {
  /**
   * @param {{
   *   sessionId: string,
   *   projectRoot: string,
   *   additionalDirectories?: string[],
   *   policyContext: import('@perkilo/policy').BrokerPolicyContext,
   *   approvals?: ApprovalRegistry,
   *   documentStore?: DocumentStore,
   *   onCheckpoint?: (cp: import('./document-model.mjs').CheckpointRecord) => void,
   *   now?: () => number,
   * }} options
   */
  constructor(options) {
    this.sessionId = options.sessionId;
    this.now = options.now ?? (() => Date.now());
    this.approvals = options.approvals ?? new ApprovalRegistry({ now: this.now });
    this.documentStore = options.documentStore ?? new DocumentStore({ now: this.now });
    this.onCheckpoint = options.onCheckpoint;
    this.policyContext = options.policyContext;

    this.canonicalProjectRoot = fs.realpathSync(path.resolve(options.projectRoot));
    this.canonicalAdditionalDirectories = this.#canonicalizeAdditionalDirs(options.additionalDirectories || []);
    /** @type {Map<string, any>} */
    this.pendingPreviews = new Map();
  }

  /**
   * @param {string[]} dirs
   * @returns {string[]}
   */
  #canonicalizeAdditionalDirs(dirs) {
    return dirs.map((d) => {
      const abs = resolveWorkspacePath(this.canonicalProjectRoot || '/', d, this.policyContext.home);
      return resolveRealPathSafe(abs) || abs;
    });
  }

  /**
   * Updates policy context (e.g. mode/permissionMode/fullAuto changes).
   * @param {Partial<import('@perkilo/policy').BrokerPolicyContext>} patch
   */
  updatePolicyContext(patch) {
    this.policyContext = { ...this.policyContext, ...patch };
  }

  /**
   * Switches active project root and invalidates all pending approvals & previews for the previous project.
   * @param {string} newProjectRoot
   * @param {string[]} [newAdditionalDirs]
   * @returns {{ previousRoot: string, currentRoot: string, invalidatedApprovals: number, invalidatedPreviews: number }}
   */
  switchProject(newProjectRoot, newAdditionalDirs = []) {
    const previousRoot = this.canonicalProjectRoot;
    const nextRoot = fs.realpathSync(path.resolve(newProjectRoot));
    const invalidatedApprovals = this.approvals.invalidateProject(previousRoot);
    const invalidatedPreviews = this.pendingPreviews.size;
    this.pendingPreviews.clear();
    this.canonicalProjectRoot = nextRoot;
    this.canonicalAdditionalDirectories = this.#canonicalizeAdditionalDirs(newAdditionalDirs);
    return {
      previousRoot,
      currentRoot: nextRoot,
      invalidatedApprovals,
      invalidatedPreviews,
    };
  }

  /**
   * @returns {import('@perkilo/policy').BrokerPolicyContext}
   */
  #effectivePolicy() {
    return {
      ...this.policyContext,
      additionalDirectories: this.canonicalAdditionalDirectories,
    };
  }

  /**
   * @param {string} rawPath
   * @returns {{ absPath: string, realPath: string | undefined, insideAllowedRoots: boolean }}
   */
  #resolveAndCheckTarget(rawPath) {
    const absPath = resolveWorkspacePath(this.canonicalProjectRoot, rawPath, this.policyContext.home);
    const realPath = resolveRealPathSafe(absPath);
    const roots = [this.canonicalProjectRoot, ...this.canonicalAdditionalDirectories];
    const insideAllowedRoots = Boolean(realPath && roots.some((r) => isInsideWorkspace(r, realPath)));
    return { absPath, realPath, insideAllowedRoots };
  }

  /**
   * @param {{
   *   toolName: string,
   *   params: Record<string, string>,
   *   operation: string,
   *   argsForHash: Record<string, unknown>,
   *   summary: string,
   *   approvalResponse?: any,
   * }} req
   */
  #authorizeOrBuildAsk(req) {
    const decision = evaluateBrokerPolicy(
      this.#effectivePolicy(),
      { name: req.toolName, params: req.params },
      this.canonicalProjectRoot
    );

    if (decision.decision === 'deny') {
      throw new FileBrokerError(FILE_ERROR_CODES.ERR_PERMISSION_DENIED, decision.reason || 'Permission denied.', {
        source: decision.source,
        fullAutoRefused: decision.fullAutoRefused,
      });
    }

    if (decision.decision === 'ask') {
      const argsHash = computeArgsHash(req.operation, req.argsForHash);
      if (req.approvalResponse) {
        const result = this.approvals.consume(req.approvalResponse);
        if (!result.approved) {
          throw new FileBrokerError(FILE_ERROR_CODES.ERR_PERMISSION_DENIED, 'User denied the operation.', {
            source: 'user.denied',
          });
        }
        return { status: 'allowed', decision };
      }

      const approvalId = `apr-${randomUUID()}`;
      const approvalRequest = {
        approvalId,
        sessionId: this.sessionId,
        canonicalProjectRoot: this.canonicalProjectRoot,
        operation: req.operation,
        argsHash,
        summary: req.summary,
        expiresAt: this.now() + this.approvals.defaultTtlMs,
      };
      this.approvals.register(approvalRequest);
      return { status: 'approval_required', approvalRequest, decision };
    }

    return { status: 'allowed', decision };
  }

  /**
   * Checks whether a file is binary (by extension or null-byte sniff) and within size limits.
   * @param {string} targetPath
   * @param {number} maxBytes
   */
  async #assertReadableTextFile(targetPath, maxBytes) {
    if (isBinaryExtension(targetPath)) {
      throw new FileBrokerError(FILE_ERROR_CODES.ERR_BINARY_FILE, `'${targetPath}' is a binary file.`);
    }
    const stat = await fs.promises.stat(targetPath);
    if (stat.isDirectory()) {
      throw new FileBrokerError(FILE_ERROR_CODES.ERR_IS_DIRECTORY, `'${targetPath}' is a directory.`);
    }
    if (stat.size > maxBytes) {
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_FILE_TOO_LARGE,
        `'${targetPath}' (${stat.size} bytes) exceeds limit (${maxBytes} bytes).`
      );
    }
    const fh = await fs.promises.open(targetPath, 'r');
    try {
      const buf = Buffer.alloc(BINARY_SNIFF_BYTES);
      const { bytesRead } = await fh.read(buf, 0, BINARY_SNIFF_BYTES, 0);
      if (containsNullByte(buf.subarray(0, bytesRead))) {
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_BINARY_FILE, `'${targetPath}' contains binary bytes.`);
      }
    } finally {
      await fh.close();
    }
  }

  /**
   * Policy-enforced bounded file read (uses DocumentStore as single source of truth).
   * @param {{
   *   path: string,
   *   startLine?: number,
   *   endLine?: number,
   *   maxLines?: number,
   *   maxChars?: number,
   *   approvalResponse?: any,
   * }} req
   */
  async readFile(req) {
    const { absPath, realPath } = this.#resolveAndCheckTarget(req.path);
    const auth = this.#authorizeOrBuildAsk({
      toolName: 'read_file',
      params: { path: req.path },
      operation: 'read_file',
      argsForHash: { path: req.path, realPath: realPath || absPath },
      summary: `Read file ${req.path}`,
      approvalResponse: req.approvalResponse,
    });

    if (auth.status === 'approval_required') {
      return { ok: false, status: 'approval_required', approvalRequest: auth.approvalRequest };
    }

    const currentRealPath = resolveRealPathSafe(absPath);
    if (realPath && currentRealPath !== realPath) {
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_SYMLINK_ESCAPE,
        'Target path changed after authorization (possible symlink TOCTOU).'
      );
    }
    const targetPath = currentRealPath || absPath;

    try {
      const openDoc = this.documentStore.getDocument(targetPath);
      if (!openDoc || !openDoc.dirty) {
        await this.#assertReadableTextFile(targetPath, MAX_READ_FILE_BYTES);
      }
      const state = await this.documentStore.readCurrentState(absPath, targetPath);
      if (!state.exists || state.content === null) {
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_NOT_FOUND, `File not found: '${req.path}'.`);
      }

      const normalized = state.content.replace(/\r\n/g, '\n');
      const lines = normalized.split('\n');
      const totalLines = lines.length;
      const maxLines = req.maxLines ?? MAX_READ_LINES;
      const maxChars = req.maxChars ?? MAX_READ_CHARS;

      let start = Math.max(1, req.startLine || 1);
      let end = Math.min(totalLines, req.endLine || totalLines);
      let truncated = false;
      if (!req.startLine && !req.endLine && totalLines > maxLines) {
        end = maxLines;
        truncated = true;
      }
      if (start > end) start = end;

      const charBudget = maxChars > 0 ? Math.max(500, maxChars - 240) : Number.POSITIVE_INFINITY;
      const pageLines = [];
      let used = 0;
      let pageEnd = start - 1;
      for (let n = start; n <= end; n += 1) {
        let line = lines[n - 1];
        const cost = line.length + 8;
        if (used + cost > charBudget) {
          if (pageLines.length === 0) {
            line = `${line.slice(0, Math.max(200, charBudget - 120))} … [cut]`;
            pageLines.push(line);
            pageEnd = n;
          }
          truncated = true;
          break;
        }
        pageLines.push(line);
        used += cost;
        pageEnd = n;
      }
      if (pageEnd < end) truncated = true;

      return {
        ok: true,
        status: 'completed',
        path: req.path,
        realPath: targetPath,
        text: addLineNumbers(pageLines.join('\n'), start),
        totalLines,
        truncated,
        hash: state.hash,
        dirty: state.dirty,
        source: state.source,
      };
    } catch (err) {
      throw mapOsError(err, req.path);
    }
  }

  /**
   * Policy-enforced directory listing. Does not follow symlinks that escape allowed roots.
   * @param {{
   *   path?: string,
   *   recursive?: boolean,
   *   limit?: number,
   *   approvalResponse?: any,
   * }} [req]
   */
  async listFiles(req = {}) {
    const rawPath = req.path || '.';
    const { absPath, realPath } = this.#resolveAndCheckTarget(rawPath);
    const auth = this.#authorizeOrBuildAsk({
      toolName: 'list_files',
      params: { path: rawPath },
      operation: 'list_files',
      argsForHash: { path: rawPath, realPath: realPath || absPath, recursive: Boolean(req.recursive) },
      summary: `List files in ${rawPath}`,
      approvalResponse: req.approvalResponse,
    });

    if (auth.status === 'approval_required') {
      return { ok: false, status: 'approval_required', approvalRequest: auth.approvalRequest };
    }

    const rootReal = resolveRealPathSafe(absPath) || absPath;
    const limit = req.limit ?? MAX_LIST_ENTRIES;
    const allowedRoots = [this.canonicalProjectRoot, ...this.canonicalAdditionalDirectories];
    const results = [];
    let truncated = false;

    try {
      const rootStat = await fs.promises.stat(rootReal);
      if (!rootStat.isDirectory()) {
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_NOT_DIRECTORY, `'${rawPath}' is not a directory.`);
      }
      const queue = [rootReal];
      const visited = new Set([rootReal]);

      while (queue.length > 0) {
        const dir = queue.shift();
        if (!dir) continue;
        let entries;
        try {
          entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch (err) {
          if (dir === rootReal) throw err;
          continue;
        }
        entries.sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
        for (const entry of entries) {
          if (entry.name === '.DS_Store') continue;
          const entryAbs = path.join(dir, entry.name);
          const entryReal = resolveRealPathSafe(entryAbs);
          if (!entryReal) continue;
          // Prevent escaping allowed roots via internal symlinks during listing.
          if (!allowedRoots.some((r) => isInsideWorkspace(r, entryReal)) && !isInsideWorkspace(rootReal, entryReal)) {
            continue;
          }
          const rel = toPosixRelative(rootReal, entryAbs);
          const stat = entry.isSymbolicLink() ? await fs.promises.stat(entryReal).catch(() => null) : null;
          const isDir = entry.isDirectory() || Boolean(stat && stat.isDirectory());
          if (isDir) {
            results.push(`${rel}/`);
            if (
              req.recursive &&
              !IGNORED_DIRS.has(entry.name) &&
              !(entry.name.startsWith('.') && entry.name !== '.github') &&
              !visited.has(entryReal)
            ) {
              visited.add(entryReal);
              queue.push(entryReal);
            }
          } else {
            results.push(rel);
          }
          if (results.length >= limit) {
            truncated = true;
            break;
          }
        }
        if (truncated) break;
      }

      return { ok: true, status: 'completed', entries: results, truncated };
    } catch (err) {
      throw mapOsError(err, rawPath);
    }
  }

  /**
   * Policy-enforced bounded regex search. Skips symlinks escaping allowed roots and binary/large files.
   * @param {{
   *   path?: string,
   *   regex: string,
   *   filePattern?: string,
   *   approvalResponse?: any,
   * }} req
   */
  async searchFiles(req) {
    const rawPath = req.path || '.';
    let compiled;
    try {
      compiled = new RegExp(req.regex);
    } catch (err) {
      throw new FileBrokerError(FILE_ERROR_CODES.ERR_INVALID_OPERATION, `Invalid regex: ${/** @type {Error} */ (err).message}`);
    }

    const { absPath, realPath } = this.#resolveAndCheckTarget(rawPath);
    const auth = this.#authorizeOrBuildAsk({
      toolName: 'search_files',
      params: { path: rawPath, regex: req.regex },
      operation: 'search_files',
      argsForHash: { path: rawPath, realPath: realPath || absPath, regex: req.regex, filePattern: req.filePattern || '' },
      summary: `Search '${req.regex}' in ${rawPath}`,
      approvalResponse: req.approvalResponse,
    });

    if (auth.status === 'approval_required') {
      return { ok: false, status: 'approval_required', approvalRequest: auth.approvalRequest };
    }

    const rootReal = resolveRealPathSafe(absPath) || absPath;
    const allowedRoots = [this.canonicalProjectRoot, ...this.canonicalAdditionalDirectories];
    const matches = [];
    let filesScanned = 0;
    const queue = [rootReal];
    const visited = new Set([rootReal]);

    try {
      const rootStat = await fs.promises.stat(rootReal);
      if (!rootStat.isDirectory()) {
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_NOT_DIRECTORY, `'${rawPath}' is not a directory.`);
      }

      while (queue.length > 0 && matches.length < MAX_SEARCH_MATCHES && filesScanned < MAX_SEARCH_FILES) {
        const dir = queue.shift();
        if (!dir) continue;
        let entries;
        try {
          entries = await fs.promises.readdir(dir, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const entry of entries) {
          const entryAbs = path.join(dir, entry.name);
          const entryReal = resolveRealPathSafe(entryAbs);
          if (!entryReal) continue;
          if (!allowedRoots.some((r) => isInsideWorkspace(r, entryReal)) && !isInsideWorkspace(rootReal, entryReal)) {
            continue;
          }
          const stat = await fs.promises.stat(entryReal).catch(() => null);
          if (!stat) continue;
          if (stat.isDirectory()) {
            if (!IGNORED_DIRS.has(entry.name) && !entry.name.startsWith('.') && !visited.has(entryReal)) {
              visited.add(entryReal);
              queue.push(entryReal);
            }
            continue;
          }
          if (isBinaryExtension(entryReal) || stat.size > MAX_SEARCH_FILE_BYTES) continue;
          if (req.filePattern && !entry.name.endsWith(req.filePattern.replace(/^\*/, ''))) continue;

          // Respect per-file secret protection during search too.
          const filePolicy = evaluateBrokerPolicy(
            this.#effectivePolicy(),
            { name: 'read_file', params: { path: entryReal } },
            this.canonicalProjectRoot
          );
          if (filePolicy.decision === 'deny') continue;

          filesScanned += 1;
          const buf = await fs.promises.readFile(entryReal).catch(() => null);
          if (!buf || containsNullByte(buf)) continue;
          const lines = buf.toString('utf8').replace(/^\uFEFF/, '').split(/\r?\n/);
          for (let i = 0; i < lines.length && matches.length < MAX_SEARCH_MATCHES; i += 1) {
            if (compiled.test(lines[i])) {
              matches.push({
                path: toPosixRelative(this.canonicalProjectRoot, entryAbs),
                line: i + 1,
                text: lines[i].slice(0, 300),
              });
            }
          }
        }
      }
      return { ok: true, status: 'completed', matches, filesScanned, truncated: matches.length >= MAX_SEARCH_MATCHES };
    } catch (err) {
      throw mapOsError(err, rawPath);
    }
  }

  /**
   * Computes a diff preview and registers an approval request if policy requires `ask`.
   * Checks document version/hash and unsaved state before creating the preview.
   * @param {{
   *   path: string,
   *   operation: 'write_to_file' | 'apply_diff' | 'replace_in_file',
   *   content?: string,
   *   diff?: string,
   *   search?: string,
   *   replace?: string,
   *   useRegex?: boolean,
   *   ignoreCase?: boolean,
   *   startLine?: number,
   *   endLine?: number,
   *   operations?: Array<{ search: string, replace: string }>,
   *   expectedHash?: string | null,
   *   allowUnsavedOverwrite?: boolean,
   * }} req
   */
  async previewEdit(req) {
    const { absPath, realPath } = this.#resolveAndCheckTarget(req.path);
    const targetPath = realPath || absPath;

    const decision = evaluateBrokerPolicy(
      this.#effectivePolicy(),
      { name: req.operation, params: { path: req.path } },
      this.canonicalProjectRoot
    );

    if (decision.decision === 'deny') {
      throw new FileBrokerError(FILE_ERROR_CODES.ERR_PERMISSION_DENIED, decision.reason || 'Edit denied by policy.', {
        source: decision.source,
        fullAutoRefused: decision.fullAutoRefused,
      });
    }

    if (isBinaryExtension(targetPath)) {
      throw new FileBrokerError(FILE_ERROR_CODES.ERR_BINARY_FILE, `Cannot edit binary file '${req.path}'.`);
    }

    let state;
    try {
      state = await this.documentStore.readCurrentState(absPath, targetPath);
    } catch (err) {
      throw mapOsError(err, req.path);
    }

    if (state.diskConflict) {
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_UNSAVED_DOCUMENT,
        `Open document '${req.path}' has unsaved changes that conflict with disk.`
      );
    }
    if (state.dirty && !req.allowUnsavedOverwrite) {
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_UNSAVED_DOCUMENT,
        `Document '${req.path}' has unsaved changes in editor; pass allowUnsavedOverwrite after syncing.`
      );
    }
    if (req.expectedHash !== undefined && req.expectedHash !== state.hash) {
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_STALE_DOCUMENT,
        `Stale document version for '${req.path}': expected ${req.expectedHash}, got ${state.hash}.`
      );
    }

    const original = state.content ?? '';
    let nextContent;

    if (req.operation === 'write_to_file') {
      if (req.content === undefined) {
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_INVALID_OPERATION, 'write_to_file requires content.');
      }
      nextContent = stripWrappingFence(req.content);
    } else if (req.operation === 'apply_diff') {
      if (!state.exists) {
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_NOT_FOUND, `File '${req.path}' does not exist for apply_diff.`);
      }
      if (!req.diff) {
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_INVALID_OPERATION, 'apply_diff requires diff.');
      }
      const res = applySearchReplaceDiff(original, req.diff);
      if (res.content === null) {
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_STALE_DOCUMENT, res.failures.join(' '));
      }
      nextContent = res.content;
    } else if (req.operation === 'replace_in_file') {
      if (!state.exists) {
        throw new FileBrokerError(
          FILE_ERROR_CODES.ERR_NOT_FOUND,
          `File '${req.path}' does not exist for replace_in_file.`
        );
      }
      try {
        const res = replaceInFileContent(original, {
          search: req.search,
          replace: req.replace,
          useRegex: req.useRegex,
          ignoreCase: req.ignoreCase,
          startLine: req.startLine,
          endLine: req.endLine,
          operations: req.operations,
        });
        nextContent = res.content;
      } catch (err) {
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_STALE_DOCUMENT, /** @type {Error} */ (err).message);
      }
    } else {
      throw new FileBrokerError(FILE_ERROR_CODES.ERR_INVALID_OPERATION, `Unsupported edit operation '${req.operation}'.`);
    }

    const nextHash = computeContentHash(nextContent);
    const stats = diffStats(original, nextContent);
    const diff = formatLineDiff(original, nextContent, MAX_DIFF_PREVIEW_LINES);
    const previewId = `prv-${randomUUID()}`;
    const requiresApproval = decision.decision === 'ask';

    let approvalRequest = null;
    if (requiresApproval) {
      const argsHash = computeArgsHash(req.operation, {
        path: req.path,
        realPath: targetPath,
        baseHash: state.hash,
        nextHash,
      });
      approvalRequest = {
        approvalId: `apr-${randomUUID()}`,
        sessionId: this.sessionId,
        canonicalProjectRoot: this.canonicalProjectRoot,
        operation: req.operation,
        argsHash,
        summary: `${state.exists ? 'Edit' : 'Create'} ${req.path} (+${stats.added} -${stats.removed})`,
        expiresAt: this.now() + this.approvals.defaultTtlMs,
      };
      this.approvals.register(approvalRequest);
    }

    this.pendingPreviews.set(previewId, {
      previewId,
      sessionId: this.sessionId,
      canonicalProjectRoot: this.canonicalProjectRoot,
      rawPath: req.path,
      absPath,
      previewRealPath: targetPath,
      operation: req.operation,
      baseHash: state.hash,
      baseDirty: state.dirty,
      baseExists: state.exists,
      beforeContent: state.exists ? original : null,
      nextContent,
      nextHash,
      stats,
      requiresApproval,
      approvalId: approvalRequest?.approvalId ?? null,
    });

    return {
      ok: true,
      status: requiresApproval ? 'approval_required' : 'ready',
      previewId,
      path: req.path,
      realPath: targetPath,
      isNewFile: !state.exists,
      baseHash: state.hash,
      nextHash,
      stats,
      diff,
      approvalRequest,
      policyDecision: decision,
    };
  }

  /**
   * Re-verifies approval, canonical target (TOCTOU/symlink), policy, and document version/hash,
   * then performs an atomic write (temp file in target dir + rename) and records a checkpoint.
   * @param {{ previewId: string, approvalResponse?: any }} req
   */
  async applyEdit(req) {
    const preview = this.pendingPreviews.get(req.previewId);
    if (!preview) {
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_INVALID_APPROVAL,
        `Unknown or invalidated preview '${req.previewId}'.`
      );
    }

    if (preview.canonicalProjectRoot !== this.canonicalProjectRoot) {
      this.pendingPreviews.delete(req.previewId);
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_PROJECT_CHANGED,
        'Project root changed after preview; edit aborted.'
      );
    }

    if (preview.requiresApproval) {
      if (!req.approvalResponse) {
        throw new FileBrokerError(
          FILE_ERROR_CODES.ERR_PERMISSION_DENIED,
          'Approval response is required before applying this edit.'
        );
      }
      const consumed = this.approvals.consume(req.approvalResponse);
      if (!consumed.approved) {
        this.pendingPreviews.delete(req.previewId);
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_PERMISSION_DENIED, 'User denied the edit.');
      }
    }

    // Re-check canonical target (TOCTOU / symlink replacement between preview and apply).
    const currentRealPath = resolveRealPathSafe(preview.absPath);
    if (!currentRealPath || currentRealPath !== preview.previewRealPath) {
      this.pendingPreviews.delete(req.previewId);
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_SYMLINK_ESCAPE,
        'Target realpath changed after preview (TOCTOU guard triggered).'
      );
    }

    // Re-evaluate policy on the current target before writing.
    const recheckDecision = evaluateBrokerPolicy(
      this.#effectivePolicy(),
      { name: preview.operation, params: { path: preview.rawPath } },
      this.canonicalProjectRoot
    );
    if (recheckDecision.decision === 'deny') {
      this.pendingPreviews.delete(req.previewId);
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_PERMISSION_DENIED,
        recheckDecision.reason || 'Edit blocked by policy re-evaluation.'
      );
    }

    // Re-check document version/hash & unsaved state before writing.
    let currentState;
    try {
      currentState = await this.documentStore.readCurrentState(preview.absPath, currentRealPath);
    } catch (err) {
      throw mapOsError(err, preview.rawPath);
    }
    if (
      currentState.diskConflict ||
      currentState.hash !== preview.baseHash ||
      currentState.dirty !== preview.baseDirty
    ) {
      this.pendingPreviews.delete(req.previewId);
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_STALE_DOCUMENT,
        `Document '${preview.rawPath}' changed after preview; aborting write to prevent data loss.`
      );
    }

    // Atomic write: temp file in same directory + rename.
    const targetDir = path.dirname(currentRealPath);
    let tmpPath = '';
    try {
      await fs.promises.mkdir(targetDir, { recursive: true });
      const actualParentReal = fs.realpathSync(targetDir);
      if (actualParentReal !== targetDir) {
        throw new FileBrokerError(
          FILE_ERROR_CODES.ERR_SYMLINK_ESCAPE,
          'Target parent directory resolved through an unexpected symlink.'
        );
      }

      let existingMode;
      try {
        existingMode = (await fs.promises.stat(currentRealPath)).mode;
      } catch {
        existingMode = undefined;
      }

      tmpPath = path.join(targetDir, `.perkilo-${process.pid}-${randomUUID()}.tmp`);
      await fs.promises.writeFile(tmpPath, preview.nextContent, 'utf8');
      if (existingMode !== undefined) {
        await fs.promises.chmod(tmpPath, existingMode & 0o7777).catch(() => undefined);
      }
      await fs.promises.rename(tmpPath, currentRealPath);
      tmpPath = '';
    } catch (err) {
      if (tmpPath) {
        await fs.promises.rm(tmpPath, { force: true }).catch(() => undefined);
      }
      this.pendingPreviews.delete(req.previewId);
      throw mapOsError(err, preview.rawPath);
    }

    this.pendingPreviews.delete(req.previewId);
    this.documentStore.markSaved(currentRealPath, preview.nextContent);
    const checkpoint = this.documentStore.recordCheckpoint({
      sessionId: this.sessionId,
      path: preview.rawPath,
      realPath: currentRealPath,
      beforeContent: preview.beforeContent,
      beforeHash: preview.baseHash,
      afterContent: preview.nextContent,
      afterHash: preview.nextHash,
      created: !preview.baseExists,
      added: preview.stats.added,
      removed: preview.stats.removed,
    });
    this.onCheckpoint?.(checkpoint);

    return {
      ok: true,
      status: 'applied',
      path: preview.rawPath,
      realPath: currentRealPath,
      hash: preview.nextHash,
      stats: preview.stats,
      checkpoint,
    };
  }
}
