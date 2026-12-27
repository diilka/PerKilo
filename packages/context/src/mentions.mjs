import * as path from 'node:path';
import { isInsideWorkspace, resolveWorkspacePath, toPosixRelative } from '@perkilo/policy';
import { redactSecrets } from '@perkilo/protocol';

export const DEFAULT_MAX_MENTION_CHARS = 24_000;
export const MAX_IMAGE_ATTACHMENTS = 8;
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

/**
 * @typedef {{
 *   raw: string,
 *   target: string,
 *   kind: 'file' | 'folder' | 'problems' | 'git-changes' | 'url',
 * }} ParsedMention
 *
 * @typedef {{
 *   id: string,
 *   raw: string,
 *   target: string,
 *   kind: ParsedMention['kind'],
 *   status: 'included' | 'omitted' | 'denied',
 *   reason: string,
 *   source: 'document_buffer' | 'file_broker' | 'diagnostics' | 'none',
 *   content: string,
 *   chars: number,
 * }} ExpandedMention
 *
 * @typedef {{
 *   id: string,
 *   name: string,
 *   mimeType: string,
 *   dataBase64: string,
 *   sizeBytes: number,
 *   status: 'included' | 'rejected',
 *   reason?: string,
 * }} NormalizedAttachment
 */

/**
 * Extracts `@mentions` from user text, supporting quoted paths with spaces and Unicode.
 * Examples:
 * - `@src/main.mjs`
 * - `@"docs/Мой файл с пробелами.md"`
 * - `@'path with spaces/index.ts'`
 * - `@problems`, `@git-changes`, `@url:https://example.com`
 *
 * @param {string} text
 * @returns {ParsedMention[]}
 */
export function parseMentions(text) {
  if (typeof text !== 'string' || !text.includes('@')) {
    return [];
  }
  /** @type {ParsedMention[]} */
  const results = [];
  const seen = new Set();
  const re = /(?:^|[\s(])@(?:"([^"\r\n]+)"|'([^'\r\n]+)'|([^\s,;!?()[\]{}<>]+))/gu;
  let match;
  while ((match = re.exec(text)) !== null) {
    const rawTarget = (match[1] ?? match[2] ?? match[3] ?? '').trim();
    if (!rawTarget) continue;
    // Ignore email-like tokens where '@' was preceded by word char (handled by regex, double check)
    const fullMatch = match[0];
    const target = rawTarget.replace(/[.:]+$/, (tail) => (tail === '.' && rawTarget.endsWith('..') ? tail : ''));
    if (!target || seen.has(target)) continue;
    seen.add(target);

    /** @type {ParsedMention['kind']} */
    let kind = 'file';
    if (target === 'problems') {
      kind = 'problems';
    } else if (target === 'git-changes') {
      kind = 'git-changes';
    } else if (target.startsWith('url:')) {
      kind = 'url';
    } else if (target.endsWith('/')) {
      kind = 'folder';
    }

    results.push({
      raw: fullMatch.trim(),
      target,
      kind,
    });
  }
  return results;
}

/**
 * Expands parsed mentions using DocumentService (for dirty open buffers) and FileBroker (for disk files).
 * Never reads files directly via fs, respecting workspace boundaries and broker permissions.
 *
 * @param {{
 *   text: string,
 *   projectRoot: string,
 *   documentService?: import('@perkilo/documents').DocumentService | null,
 *   fileBroker?: import('@perkilo/host-files').FileBroker | null,
 *   problemsProvider?: (() => Array<{ file: string, line: number, severity: string, message: string }>) | null,
 *   gitChangesProvider?: (() => string) | null,
 *   maxFileChars?: number,
 * }} params
 * @returns {Promise<{
 *   mentions: ExpandedMention[],
 *   contextBlock: string,
 * }>}
 */
export async function expandMentions(params) {
  const {
    text,
    projectRoot,
    documentService = null,
    fileBroker = null,
    problemsProvider = null,
    gitChangesProvider = null,
    maxFileChars = DEFAULT_MAX_MENTION_CHARS,
  } = params;

  const parsed = parseMentions(text);
  if (parsed.length === 0) {
    return { mentions: [], contextBlock: '' };
  }

  const docSnapshot = documentService ? documentService.getStateSnapshot() : { activePath: null, tabs: [] };
  /** @type {Map<string, any>} */
  const openTabsByPath = new Map();
  for (const tab of docSnapshot.tabs) {
    openTabsByPath.set(tab.path, tab);
    openTabsByPath.set(tab.relativePath, tab);
  }

  /** @type {ExpandedMention[]} */
  const mentions = [];

  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i];
    const id = `mention:${i}:${item.target}`;

    if (item.kind === 'problems') {
      const diags = problemsProvider ? problemsProvider() : [];
      const formatted = diags.length > 0
        ? diags.slice(0, 50).map((d) => `- [${d.severity}] ${d.file}:${d.line} ${d.message}`).join('\n')
        : '(no active diagnostics)';
      mentions.push({
        id,
        raw: item.raw,
        target: item.target,
        kind: item.kind,
        status: 'included',
        reason: 'Workspace diagnostics',
        source: 'diagnostics',
        content: formatted,
        chars: formatted.length,
      });
      continue;
    }

    if (item.kind === 'git-changes') {
      const diff = gitChangesProvider ? gitChangesProvider() : '';
      const clipped = diff.slice(0, maxFileChars);
      mentions.push({
        id,
        raw: item.raw,
        target: item.target,
        kind: item.kind,
        status: clipped ? 'included' : 'omitted',
        reason: clipped ? 'Git working tree changes' : 'No git changes available',
        source: 'none',
        content: clipped,
        chars: clipped.length,
      });
      continue;
    }

    if (item.kind === 'url') {
      const urlVal = item.target.slice(4).trim();
      mentions.push({
        id,
        raw: item.raw,
        target: item.target,
        kind: 'url',
        status: 'included',
        reason: 'Referenced URL (not auto-fetched without web policy)',
        source: 'none',
        content: `[Referenced URL: ${urlVal}]`,
        chars: urlVal.length + 20,
      });
      continue;
    }

    // File or folder mention: resolve safely against projectRoot
    const cleanedTarget = item.target.replace(/^[/\\]+/, '');
    const resolved = path.isAbsolute(item.target)
      ? path.resolve(item.target)
      : resolveWorkspacePath(projectRoot, cleanedTarget);

    if (!isInsideWorkspace(projectRoot, resolved)) {
      mentions.push({
        id,
        raw: item.raw,
        target: item.target,
        kind: item.kind,
        status: 'denied',
        reason: 'Path is outside workspace root',
        source: 'none',
        content: '',
        chars: 0,
      });
      continue;
    }

    const rel = toPosixRelative(projectRoot, resolved);
    const openTab = openTabsByPath.get(resolved) || openTabsByPath.get(rel);
    if (openTab) {
      const clipped = redactSecrets(openTab.content).slice(0, maxFileChars);
      mentions.push({
        id,
        raw: item.raw,
        target: item.target,
        kind: item.kind,
        status: 'included',
        reason: openTab.dirty ? 'Active dirty buffer from DocumentService' : 'Open buffer from DocumentService',
        source: 'document_buffer',
        content: clipped,
        chars: clipped.length,
      });
      continue;
    }

    if (!fileBroker) {
      mentions.push({
        id,
        raw: item.raw,
        target: item.target,
        kind: item.kind,
        status: 'omitted',
        reason: 'FileBroker unavailable',
        source: 'none',
        content: '',
        chars: 0,
      });
      continue;
    }

    try {
      if (item.kind === 'folder') {
        const listed = await fileBroker.listFiles({ path: rel || '.' });
        const entries = listed && 'entries' in listed && Array.isArray(listed.entries)
          ? listed.entries.slice(0, 120).map((/** @type {any} */ e) => (typeof e === 'string' ? e : e?.path || String(e)))
          : [];
        const body = entries.join('\n');
        mentions.push({
          id,
          raw: item.raw,
          target: item.target,
          kind: 'folder',
          status: 'included',
          reason: `Directory listing (${entries.length} entries)`,
          source: 'file_broker',
          content: body,
          chars: body.length,
        });
      } else {
        const readRes = await fileBroker.readFile({ path: rel });
        const rawText = readRes && 'content' in readRes && typeof readRes.content === 'string' ? readRes.content : '';
        const clipped = redactSecrets(rawText).slice(0, maxFileChars);
        mentions.push({
          id,
          raw: item.raw,
          target: item.target,
          kind: 'file',
          status: 'included',
          reason: 'Read via FileBroker',
          source: 'file_broker',
          content: clipped,
          chars: clipped.length,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isDenied = /denied|forbidden|outside|protected|secret/i.test(msg);
      mentions.push({
        id,
        raw: item.raw,
        target: item.target,
        kind: item.kind,
        status: isDenied ? 'denied' : 'omitted',
        reason: msg,
        source: 'none',
        content: '',
        chars: 0,
      });
    }
  }

  const blocks = mentions
    .filter((m) => m.status === 'included' && m.content.length > 0)
    .map((m) => `<mention target="${m.target}" source="${m.source}">\n${m.content}\n</mention>`);

  return {
    mentions,
    contextBlock: blocks.join('\n\n'),
  };
}

/**
 * Validates and normalizes image/file attachments from the Composer.
 * Invalid MIME types, oversized payloads, or malformed base64 are marked rejected without throwing.
 *
 * @param {Array<{ id?: string, name?: string, mimeType?: string, dataBase64?: string }>} rawAttachments
 * @returns {{ included: NormalizedAttachment[], rejected: NormalizedAttachment[] }}
 */
export function normalizeAttachments(rawAttachments) {
  /** @type {NormalizedAttachment[]} */
  const included = [];
  /** @type {NormalizedAttachment[]} */
  const rejected = [];

  if (!Array.isArray(rawAttachments)) {
    return { included, rejected };
  }

  for (let i = 0; i < rawAttachments.length; i += 1) {
    const raw = rawAttachments[i];
    const id = typeof raw?.id === 'string' && raw.id ? raw.id : `att-${i}`;
    const name = typeof raw?.name === 'string' && raw.name ? raw.name.slice(0, 160) : `attachment-${i}`;
    const mimeType = typeof raw?.mimeType === 'string' ? raw.mimeType.toLowerCase().trim() : '';
    const dataBase64 = typeof raw?.dataBase64 === 'string' ? raw.dataBase64.trim() : '';

    if (included.length >= MAX_IMAGE_ATTACHMENTS) {
      rejected.push({ id, name, mimeType, dataBase64: '', sizeBytes: 0, status: 'rejected', reason: 'Attachment limit exceeded' });
      continue;
    }
    if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
      rejected.push({ id, name, mimeType, dataBase64: '', sizeBytes: 0, status: 'rejected', reason: `Unsupported MIME type: ${mimeType || 'unknown'}` });
      continue;
    }
    if (!dataBase64 || !/^[A-Za-z0-9+/=]+$/.test(dataBase64)) {
      rejected.push({ id, name, mimeType, dataBase64: '', sizeBytes: 0, status: 'rejected', reason: 'Invalid base64 payload' });
      continue;
    }
    const sizeBytes = Math.floor((dataBase64.length * 3) / 4);
    if (sizeBytes > MAX_IMAGE_BYTES) {
      rejected.push({ id, name, mimeType, dataBase64: '', sizeBytes, status: 'rejected', reason: 'Attachment exceeds 8 MB limit' });
      continue;
    }
    included.push({
      id,
      name,
      mimeType,
      dataBase64,
      sizeBytes,
      status: 'included',
    });
  }

  return { included, rejected };
}
