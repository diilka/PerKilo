import * as fs from 'node:fs';
import * as path from 'node:path';
import { redactSecrets } from '@perkilo/protocol';
import { atomicWriteFileSync, FILE_MODE } from '@perkilo/storage';

/**
 * @typedef {{
 *   relPath: string,
 *   sha256: string,
 *   fileUuid: string,
 *   s3ObjectUrl: string,
 *   size: number,
 *   uploadedAt: number,
 *   dirtyAtUpload?: boolean,
 * }} SyncedProjectFileRecord
 *
 * @typedef {{
 *   operationId: string,
 *   phase: string,
 *   startedAt: number,
 *   reason: string,
 *   targetPaths: string[],
 *   accountId: string,
 * }} UnknownOutcomeRecord
 *
 * @typedef {{
 *   accountId: string,
 *   workspaceRoot: string,
 *   projectUuid: string,
 *   projectSlug?: string,
 *   projectTitle: string,
 *   createdAt: number,
 *   lastSyncedAt: number,
 *   files: Record<string, SyncedProjectFileRecord>,
 *   unknownOutcome?: UnknownOutcomeRecord,
 * }} ProjectSyncState
 *
 * @typedef {{
 *   localCleared: boolean,
 *   remoteDeleted: false,
 *   remoteDeletionSupported: false,
 *   previousProjectUuid?: string,
 *   previousProjectTitle?: string,
 *   previousAccountId?: string,
 *   warning: string,
 * }} ProjectResetResult
 */

const FORBIDDEN_CREDENTIAL_KEYS = new Set([
  'sessiontoken',
  'csrftoken',
  'fullcookies',
  'cookie',
  'cookies',
  'authorization',
  'password',
  'secret',
]);

/**
 * @param {string} workspaceRoot
 * @param {string} [stateDir]
 * @returns {string}
 */
export function projectSyncStateFilePath(workspaceRoot, stateDir) {
  if (stateDir) {
    return path.join(stateDir, 'project-sync.json');
  }
  return path.join(workspaceRoot, '.perkilo', 'project-sync.json');
}

/**
 * Strips any accidental credential-like keys and redacts secret patterns before persisting.
 * @param {ProjectSyncState} state
 * @returns {ProjectSyncState}
 */
function sanitizeStateForStorage(state) {
  /** @type {Record<string, SyncedProjectFileRecord>} */
  const safeFiles = {};
  for (const [relPath, rec] of Object.entries(state.files || {})) {
    if (!rec || typeof rec !== 'object') continue;
    safeFiles[relPath] = {
      relPath: String(rec.relPath || relPath),
      sha256: String(rec.sha256 || ''),
      fileUuid: String(rec.fileUuid || ''),
      s3ObjectUrl: redactSecrets(String(rec.s3ObjectUrl || '')),
      size: Number(rec.size || 0),
      uploadedAt: Number(rec.uploadedAt || 0),
      ...(rec.dirtyAtUpload ? { dirtyAtUpload: true } : {}),
    };
  }

  /** @type {ProjectSyncState} */
  const clean = {
    accountId: String(state.accountId),
    workspaceRoot: String(state.workspaceRoot),
    projectUuid: String(state.projectUuid || ''),
    ...(state.projectSlug ? { projectSlug: String(state.projectSlug) } : {}),
    projectTitle: redactSecrets(String(state.projectTitle || '')),
    createdAt: Number(state.createdAt || Date.now()),
    lastSyncedAt: Number(state.lastSyncedAt || Date.now()),
    files: safeFiles,
  };

  if (state.unknownOutcome) {
    clean.unknownOutcome = {
      operationId: String(state.unknownOutcome.operationId),
      phase: String(state.unknownOutcome.phase),
      startedAt: Number(state.unknownOutcome.startedAt),
      reason: redactSecrets(String(state.unknownOutcome.reason)),
      targetPaths: Array.isArray(state.unknownOutcome.targetPaths)
        ? state.unknownOutcome.targetPaths.map((p) => String(p))
        : [],
      accountId: String(state.unknownOutcome.accountId),
    };
  }

  return clean;
}

/**
 * @param {string} workspaceRoot
 * @param {string} [stateDir]
 * @returns {Promise<ProjectSyncState | undefined>}
 */
export async function loadProjectSyncState(workspaceRoot, stateDir) {
  const target = projectSyncStateFilePath(workspaceRoot, stateDir);
  try {
    const raw = await fs.promises.readFile(target, 'utf8');
    const parsed = /** @type {Record<string, unknown>} */ (JSON.parse(raw));
    if (!parsed || typeof parsed !== 'object') {
      return undefined;
    }
    if (typeof parsed.accountId !== 'string' || typeof parsed.projectUuid !== 'string') {
      return undefined;
    }
    for (const key of Object.keys(parsed)) {
      if (FORBIDDEN_CREDENTIAL_KEYS.has(key.toLowerCase())) {
        delete parsed[key];
      }
    }
    const files = parsed.files && typeof parsed.files === 'object'
      ? /** @type {Record<string, SyncedProjectFileRecord>} */ (parsed.files)
      : {};
    return {
      accountId: parsed.accountId,
      workspaceRoot: typeof parsed.workspaceRoot === 'string' ? parsed.workspaceRoot : path.resolve(workspaceRoot),
      projectUuid: parsed.projectUuid,
      projectSlug: typeof parsed.projectSlug === 'string' ? parsed.projectSlug : undefined,
      projectTitle: typeof parsed.projectTitle === 'string' ? parsed.projectTitle : '',
      createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : 0,
      lastSyncedAt: typeof parsed.lastSyncedAt === 'number' ? parsed.lastSyncedAt : 0,
      files,
      unknownOutcome: parsed.unknownOutcome && typeof parsed.unknownOutcome === 'object'
        ? /** @type {UnknownOutcomeRecord} */ (parsed.unknownOutcome)
        : undefined,
    };
  } catch {
    return undefined;
  }
}

/**
 * @param {string} workspaceRoot
 * @param {ProjectSyncState} state
 * @param {string} [stateDir]
 * @returns {Promise<void>}
 */
export async function saveProjectSyncState(workspaceRoot, state, stateDir) {
  const target = projectSyncStateFilePath(workspaceRoot, stateDir);
  const sanitized = sanitizeStateForStorage(state);
  atomicWriteFileSync(target, JSON.stringify(sanitized, null, 2), { mode: FILE_MODE });
}

/**
 * Clears ONLY the local Project/Space link cache.
 * Does NOT delete the remote Perplexity Space or previously uploaded files.
 *
 * @param {string} workspaceRoot
 * @param {string} [stateDir]
 * @returns {Promise<ProjectResetResult>}
 */
export async function clearProjectSyncState(workspaceRoot, stateDir) {
  const existing = await loadProjectSyncState(workspaceRoot, stateDir);
  const target = projectSyncStateFilePath(workspaceRoot, stateDir);
  await fs.promises.rm(target, { force: true }).catch(() => undefined);
  return {
    localCleared: true,
    remoteDeleted: false,
    remoteDeletionSupported: false,
    previousProjectUuid: existing?.projectUuid || undefined,
    previousProjectTitle: existing?.projectTitle || undefined,
    previousAccountId: existing?.accountId || undefined,
    warning:
      'Локальная привязка Project/Space и кэш файлов очищены. Удалённый Space и ранее загруженные файлы на сервере Perplexity НЕ удалены (API удаления не предусмотрено).',
  };
}
