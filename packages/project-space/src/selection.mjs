import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { containsNullByte, isBinaryExtension } from '@perkilo/host-files';
import {
  evaluateBrokerPolicy,
  isInsideWorkspace,
  pathGlobToRegex,
  resolveRealPathSafe,
  toPosixRelative,
} from '@perkilo/policy';
import { containsSecretLeak } from '@perkilo/protocol';
import {
  CODE_PRIORITY_EXTENSIONS,
  DEFAULT_MAX_FILES,
  IGNORED_UPLOAD_DIRS,
  IGNORED_UPLOAD_DIRS_LOWER,
  LOCKFILE_REGEX,
  MANIFEST_CANDIDATES,
  MAX_PERPLEXITY_ATTACHMENTS,
  MAX_SCANNED_DIRS,
  MAX_UPLOAD_FILE_BYTES,
  SECRET_FILE_REGEXES,
  SECRET_TEMPLATE_ALLOWLIST,
} from './constants.mjs';

/**
 * @typedef {'open_tab' | 'manifest' | 'source'} SelectionPriority
 * @typedef {'document_buffer' | 'disk'} SelectionSource
 * @typedef {{
 *   relPath: string,
 *   absPath: string,
 *   size: number,
 *   sha256: string,
 *   content: Buffer,
 *   dirty: boolean,
 *   version?: number,
 *   source: SelectionSource,
 *   priority: SelectionPriority,
 * }} SelectedProjectFile
 *
 * @typedef {{
 *   relPath: string,
 *   reason:
 *     | 'outside_workspace'
 *     | 'symlink_escape'
 *     | 'ignored_dir'
 *     | 'excluded'
 *     | 'policy_denied'
 *     | 'secret_path'
 *     | 'secret_content'
 *     | 'binary'
 *     | 'empty'
 *     | 'too_large'
 *     | 'dirty_rejected'
 *     | 'limit_exceeded'
 *     | 'unreadable',
 *   detail?: string,
 * }} RejectedProjectFile
 *
 * @typedef {{
 *   selected: SelectedProjectFile[],
 *   rejected: RejectedProjectFile[],
 *   truncatedByLimit: boolean,
 *   maxFiles: number,
 *   dirtyIncluded: string[],
 * }} SelectionPlan
 */

/**
 * @param {string} name
 * @returns {boolean}
 */
export function isIgnoredUploadDir(name) {
  return process.platform === 'win32'
    ? IGNORED_UPLOAD_DIRS_LOWER.has(name.toLowerCase())
    : IGNORED_UPLOAD_DIRS.has(name);
}

/**
 * @param {string} relPosix
 * @returns {boolean}
 */
export function isSecretUploadPath(relPosix) {
  const normalized = String(relPosix || '').trim().replace(/\\/g, '/');
  if (!normalized) return false;
  if (SECRET_TEMPLATE_ALLOWLIST.test(normalized)) {
    return false;
  }
  return SECRET_FILE_REGEXES.some((pattern) => pattern.test(normalized));
}

/**
 * @param {string} workspaceRoot
 * @returns {string}
 */
export function hashWorkspaceRoot(workspaceRoot) {
  const isWinStyle = process.platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(workspaceRoot);
  const normalized = isWinStyle
    ? path.win32.resolve(workspaceRoot).toLowerCase()
    : (resolveRealPathSafe(workspaceRoot) || path.resolve(workspaceRoot));
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

/**
 * @param {Buffer} buf
 * @returns {string}
 */
export function sha256Buffer(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/**
 * Resolves a candidate path against workspaceRoot and rejects any path outside the workspace
 * (including Windows cross-drive and UNC paths).
 *
 * @param {string} workspaceRoot
 * @param {string} candidate
 * @returns {{ abs: string, rel: string } | undefined}
 */
export function resolveWorkspaceUploadRelative(workspaceRoot, candidate) {
  const winMode = /^[a-zA-Z]:[\\/]/.test(workspaceRoot) || workspaceRoot.startsWith('\\\\');
  const p = winMode ? path.win32 : path;
  const root = p.resolve(workspaceRoot);
  const isWinAbs = /^[a-zA-Z]:[\\/]/.test(candidate) || candidate.startsWith('\\\\');
  if (isWinAbs && !winMode) {
    return undefined;
  }
  const abs = (p.isAbsolute(candidate) || isWinAbs)
    ? p.resolve(candidate)
    : p.resolve(root, winMode ? candidate.replace(/\//g, '\\') : candidate.replace(/\\/g, '/'));
  if (!winMode && !isInsideWorkspace(root, abs)) {
    return undefined;
  }
  const rawRel = p.relative(root, abs);
  const rel = rawRel.replace(/\\/g, '/');
  if (
    !rel
    || rel === '.'
    || rel === '..'
    || rel.startsWith('../')
    || p.isAbsolute(rawRel)
    || /^[a-zA-Z]:/.test(rel)
    || rel.startsWith('//')
  ) {
    return undefined;
  }
  return { abs, rel };
}

/**
 * Reads `.perkiloignore` patterns (if present inside workspace) without executing anything.
 * @param {string} workspaceRoot
 * @returns {RegExp[]}
 */
export function loadWorkspaceExcludeMatchers(workspaceRoot) {
  const ignorePath = path.join(workspaceRoot, '.perkiloignore');
  try {
    const realRoot = resolveRealPathSafe(workspaceRoot) || path.resolve(workspaceRoot);
    const lstat = fs.lstatSync(ignorePath);
    if (lstat.isSymbolicLink()) {
      const realIgnore = resolveRealPathSafe(ignorePath);
      if (!realIgnore || !isInsideWorkspace(realRoot, realIgnore)) {
        return [];
      }
    }
    if (!lstat.isFile()) return [];
    const raw = fs.readFileSync(ignorePath, 'utf8');
    /** @type {RegExp[]} */
    const matchers = [];
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const cleaned = trimmed.replace(/^\/+/, '').replace(/\/+$/, '');
      if (!cleaned) continue;
      matchers.push(pathGlobToRegex(cleaned));
      matchers.push(pathGlobToRegex(`${cleaned}/**`));
    }
    return matchers;
  } catch {
    return [];
  }
}

/**
 * @param {string} relPosix
 * @param {RegExp[]} excludeMatchers
 * @returns {boolean}
 */
function isExcludedByPattern(relPosix, excludeMatchers) {
  const normalized = relPosix.replace(/\\/g, '/');
  return excludeMatchers.some((re) => re.test(normalized));
}

/**
 * @param {string} workspaceRoot
 * @param {string} relPath
 * @param {import('@perkilo/policy').BrokerPolicyContext | undefined} policyContext
 * @returns {{ allowed: boolean, reason?: string }}
 */
function checkPolicyReadAccess(workspaceRoot, relPath, policyContext) {
  if (!policyContext) {
    return { allowed: true };
  }
  const verdict = evaluateBrokerPolicy(
    policyContext,
    { name: 'read_file', params: { path: relPath } },
    workspaceRoot
  );
  if (verdict.decision === 'deny') {
    return { allowed: false, reason: verdict.reason };
  }
  if (verdict.decision === 'ask') {
    const isExplicitAskRule = typeof verdict.source === 'string' && verdict.source.startsWith('permissions.ask');
    const isSecretRule = typeof verdict.source === 'string' && verdict.source.startsWith('secrets:');
    if (verdict.fullAutoRefused || isExplicitAskRule || isSecretRule || !verdict.target?.insideWorkspace) {
      return { allowed: false, reason: verdict.reason };
    }
  }
  return { allowed: true };
}

/**
 * Selects workspace code files suitable for uploading to a Perplexity Project (Space).
 * Enforces policy, secret path & content filters, symlink escape protection, binary/size limits,
 * excluded paths, and integrates open/dirty buffers from DocumentService.
 *
 * @param {string} workspaceRoot
 * @param {{
 *   priorityPaths?: string[],
 *   maxFiles?: number,
 *   documentService?: import('@perkilo/documents').DocumentService,
 *   policyContext?: import('@perkilo/policy').BrokerPolicyContext,
 *   excludePatterns?: string[],
 *   dirtyPolicy?: 'include_buffer' | 'disk_only' | 'reject_dirty',
 * }} [options]
 * @returns {Promise<SelectionPlan>}
 */
export async function prepareProjectSelectionPlan(workspaceRoot, options = {}) {
  const maxFiles = Math.max(1, Math.min(options.maxFiles ?? DEFAULT_MAX_FILES, MAX_PERPLEXITY_ATTACHMENTS));
  const rawRoot = path.resolve(workspaceRoot);
  const realRoot = resolveRealPathSafe(rawRoot) || rawRoot;
  const dirtyPolicy = options.dirtyPolicy ?? 'include_buffer';

  /** @type {RegExp[]} */
  const excludeMatchers = loadWorkspaceExcludeMatchers(realRoot);
  for (const pat of options.excludePatterns || []) {
    if (typeof pat === 'string' && pat.trim()) {
      const cleaned = pat.trim().replace(/^\/+/, '').replace(/\/+$/, '');
      excludeMatchers.push(pathGlobToRegex(cleaned));
      excludeMatchers.push(pathGlobToRegex(`${cleaned}/**`));
    }
  }

  /** @type {Map<string, { content: string, dirty: boolean, version: number }>} */
  const openTabsByRel = new Map();
  /** @type {string[]} */
  const docPriorityPaths = [];
  if (options.documentService) {
    const snap = options.documentService.getStateSnapshot();
    for (const tab of snap.tabs) {
      const rel = tab.relativePath || toPosixRelative(realRoot, tab.path);
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        openTabsByRel.set(rel, {
          content: tab.content,
          dirty: Boolean(tab.dirty),
          version: tab.version,
        });
        docPriorityPaths.push(rel);
      }
    }
  }

  const allPriorityPaths = [...(options.priorityPaths || []), ...docPriorityPaths];

  /** @type {SelectedProjectFile[]} */
  const selected = [];
  /** @type {RejectedProjectFile[]} */
  const rejected = [];
  /** @type {string[]} */
  const dirtyIncluded = [];
  const seen = new Set();
  /** @param {string} rel */
  const seenKey = (rel) => (process.platform === 'win32' ? rel.toLowerCase() : rel);
  let truncatedByLimit = false;

  /**
   * @param {string} candidate
   * @param {SelectionPriority} priority
   */
  const tryAdd = async (candidate, priority) => {
    const resolved = resolveWorkspaceUploadRelative(realRoot, candidate);
    if (!resolved) {
      rejected.push({ relPath: String(candidate), reason: 'outside_workspace' });
      return;
    }
    const { abs, rel } = resolved;
    const key = seenKey(rel);
    if (seen.has(key)) {
      return;
    }

    if (selected.length >= maxFiles) {
      truncatedByLimit = true;
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'limit_exceeded' });
      return;
    }

    const segments = rel.split('/');
    if (segments.some((seg) => isIgnoredUploadDir(seg))) {
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'ignored_dir' });
      return;
    }

    if (isExcludedByPattern(rel, excludeMatchers)) {
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'excluded' });
      return;
    }

    if (isSecretUploadPath(rel)) {
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'secret_path' });
      return;
    }

    const policyCheck = checkPolicyReadAccess(realRoot, rel, options.policyContext);
    if (!policyCheck.allowed) {
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'policy_denied', detail: policyCheck.reason });
      return;
    }

    // Symlink / workspace escape check via lstat + realpath
    try {
      const lstat = await fs.promises.lstat(abs);
      if (lstat.isSymbolicLink()) {
        const realTarget = resolveRealPathSafe(abs);
        if (!realTarget || !isInsideWorkspace(realRoot, realTarget)) {
          seen.add(key);
          rejected.push({ relPath: rel, reason: 'symlink_escape' });
          return;
        }
      }
    } catch {
      // If file does not exist on disk (e.g. unsaved or removed), check open tab below.
    }

    if (isBinaryExtension(abs)) {
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'binary' });
      return;
    }

    const openTab = openTabsByRel.get(rel);
    if (openTab && openTab.dirty && dirtyPolicy === 'reject_dirty') {
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'dirty_rejected' });
      return;
    }

    /** @type {Buffer} */
    let content;
    /** @type {SelectionSource} */
    let source = 'disk';
    let dirty = false;
    /** @type {number | undefined} */
    let version;

    if (openTab && (openTab.dirty ? dirtyPolicy === 'include_buffer' : true)) {
      content = Buffer.from(openTab.content, 'utf8');
      source = 'document_buffer';
      dirty = openTab.dirty;
      version = openTab.version;
    } else {
      try {
        const stat = await fs.promises.stat(abs);
        if (!stat.isFile()) {
          return;
        }
        if (stat.size === 0) {
          seen.add(key);
          rejected.push({ relPath: rel, reason: 'empty' });
          return;
        }
        if (stat.size > MAX_UPLOAD_FILE_BYTES) {
          seen.add(key);
          rejected.push({ relPath: rel, reason: 'too_large' });
          return;
        }
        content = await fs.promises.readFile(abs);
      } catch {
        return;
      }
    }

    if (content.length === 0) {
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'empty' });
      return;
    }
    if (content.length > MAX_UPLOAD_FILE_BYTES) {
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'too_large' });
      return;
    }
    if (containsNullByte(content)) {
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'binary' });
      return;
    }

    const text = content.toString('utf8');
    if (containsSecretLeak(text)) {
      seen.add(key);
      rejected.push({ relPath: rel, reason: 'secret_content' });
      return;
    }

    seen.add(key);
    selected.push({
      relPath: rel,
      absPath: abs,
      size: content.length,
      sha256: sha256Buffer(content),
      content,
      dirty,
      version,
      source,
      priority,
    });
    if (dirty) {
      dirtyIncluded.push(rel);
    }
  };

  for (const p of allPriorityPaths) {
    await tryAdd(p, 'open_tab');
  }

  for (const manifest of MANIFEST_CANDIDATES) {
    await tryAdd(manifest, 'manifest');
  }

  // Breadth-first walk of source files
  const queue = [realRoot];
  let scannedDirs = 0;
  /** @type {Array<{ rel: string, priority: number }>} */
  const discovered = [];

  while (queue.length > 0 && scannedDirs < MAX_SCANNED_DIRS && discovered.length < maxFiles * 8) {
    const dir = queue.shift();
    if (!dir) break;
    scannedDirs += 1;
    /** @type {fs.Dirent[]} */
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (entry.name.startsWith('.') && entry.name !== '.github') {
        continue;
      }
      const abs = path.join(dir, entry.name);
      if (entry.isSymbolicLink()) {
        const realTarget = resolveRealPathSafe(abs);
        if (!realTarget || !isInsideWorkspace(realRoot, realTarget)) {
          const relLink = toPosixRelative(realRoot, abs);
          rejected.push({ relPath: relLink, reason: 'symlink_escape' });
          continue;
        }
      }
      if (entry.isDirectory()) {
        if (!isIgnoredUploadDir(entry.name)) {
          const relDir = toPosixRelative(realRoot, abs);
          if (!isExcludedByPattern(relDir, excludeMatchers)) {
            queue.push(abs);
          }
        }
        continue;
      }
      if (!entry.isFile()) {
        continue;
      }
      const rel = toPosixRelative(realRoot, abs);
      if (seen.has(seenKey(rel))) {
        continue;
      }
      if (isExcludedByPattern(rel, excludeMatchers)) {
        seen.add(seenKey(rel));
        rejected.push({ relPath: rel, reason: 'excluded' });
        continue;
      }
      if (isSecretUploadPath(rel)) {
        seen.add(seenKey(rel));
        rejected.push({ relPath: rel, reason: 'secret_path' });
        continue;
      }
      if (isBinaryExtension(abs)) {
        seen.add(seenKey(rel));
        rejected.push({ relPath: rel, reason: 'binary' });
        continue;
      }
      const ext = path.extname(entry.name).toLowerCase();
      if (!CODE_PRIORITY_EXTENSIONS.has(ext)) {
        continue;
      }
      if (LOCKFILE_REGEX.test(rel)) {
        continue;
      }
      const isSourceDir = /^(src|lib|app|pkg|cmd|internal)\//.test(rel);
      discovered.push({ rel, priority: isSourceDir ? 0 : 1 });
    }
  }

  discovered.sort(
    (a, b) =>
      a.priority - b.priority ||
      a.rel.split('/').length - b.rel.split('/').length ||
      a.rel.localeCompare(b.rel)
  );
  for (const item of discovered) {
    await tryAdd(item.rel, 'source');
  }

  return {
    selected,
    rejected,
    truncatedByLimit,
    maxFiles,
    dirtyIncluded,
  };
}
