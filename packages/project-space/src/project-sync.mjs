import * as crypto from 'node:crypto';
import * as path from 'node:path';
import { redactSecrets } from '@perkilo/protocol';
import {
  DEFAULT_MAX_FILES,
  EXPERIMENTAL_STATUS,
  MAX_PERPLEXITY_ATTACHMENTS,
  PROJECT_SPACE_ERROR_CODES,
} from './constants.mjs';
import { ProjectSpaceError } from './errors.mjs';
import {
  isSubscribedPlan,
  PerplexityProjectClient,
  projectUrlFor,
} from './project-client.mjs';
import {
  hashWorkspaceRoot,
  prepareProjectSelectionPlan,
} from './selection.mjs';
import {
  loadProjectSyncState,
  saveProjectSyncState,
} from './state-store.mjs';

/**
 * @typedef {{
 *   id: string,
 *   alias?: string,
 *   status?: string,
 *   plan?: string,
 *   capabilities?: { plan?: string },
 * }} ProjectAccountDescriptor
 *
 * @typedef {{
 *   granted: boolean,
 *   planHash?: string,
 *   accountId?: string,
 * }} ProjectSyncConsent
 *
 * @typedef {{
 *   experimental: true,
 *   accountId: string,
 *   accountAlias?: string,
 *   projectTitle: string,
 *   existingProjectUuid?: string,
 *   willCreateProject: boolean,
 *   toUpload: Array<{ relPath: string, size: number, sha256: string, dirty: boolean, source: string }>,
 *   reusedCached: string[],
 *   dirtyFiles: string[],
 *   rejectedFiles: import('./selection.mjs').RejectedProjectFile[],
 *   truncatedByLimit: boolean,
 *   planHash: string,
 *   consentRequired: true,
 *   forceResync: boolean,
 * }} ProjectSyncPreview
 *
 * @typedef {{
 *   experimental: true,
 *   collectionUuid: string,
 *   projectTitle: string,
 *   projectUrl?: string,
 *   accountId: string,
 *   createdProject: boolean,
 *   uploadedNow: string[],
 *   reusedCached: string[],
 *   attachments: string[],
 *   attachedPaths: string[],
 *   dirtyFiles: string[],
 *   rejectedFiles: import('./selection.mjs').RejectedProjectFile[],
 *   skippedReason?: string,
 * }} ProjectSyncResult
 */

/**
 * @param {string} accountId
 * @param {string} projectTitle
 * @param {import('./selection.mjs').SelectedProjectFile[]} selected
 * @param {boolean} forceResync
 * @returns {string}
 */
function computePreviewPlanHash(accountId, projectTitle, selected, forceResync) {
  const payload = JSON.stringify({
    accountId,
    projectTitle,
    forceResync,
    files: selected.map((f) => ({ relPath: f.relPath, sha256: f.sha256, dirty: f.dirty })),
  });
  return crypto.createHash('sha256').update(payload).digest('hex');
}

/**
 * @param {ProjectAccountDescriptor | undefined} account
 * @param {import('./state-store.mjs').ProjectSyncState | undefined} existingState
 * @param {{ expectedAccountId?: string, allowAccountSwitch?: boolean, subscriptionOverride?: 'auto' | 'pro' | 'max' }} options
 */
function assertAccountAndPlan(account, existingState, options) {
  if (!account || !account.id) {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_ACCOUNT_UNAVAILABLE,
      'Project Mode skipped: no active Perplexity account is connected.'
    );
  }
  if (account.status === 'disabled' || account.status === 'expired') {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_ACCOUNT_UNAVAILABLE,
      `Account "${account.alias || account.id}" is ${account.status} and cannot be used for Project sync.`
    );
  }
  if (options.expectedAccountId && account.id !== options.expectedAccountId) {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_ACCOUNT_MISMATCH,
      `Account mismatch: expected "${options.expectedAccountId}", got "${account.id}". Hidden account switching is forbidden.`
    );
  }
  if (existingState && existingState.accountId !== account.id && !options.allowAccountSwitch) {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_ACCOUNT_MISMATCH,
      `Workspace is linked to account "${existingState.accountId}", not "${account.id}". Confirm account switch or reset local link first.`
    );
  }
  const plan = account.capabilities?.plan ?? account.plan;
  if (!isSubscribedPlan(plan, options.subscriptionOverride)) {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_UNSUPPORTED_PLAN,
      `Perplexity Project mode requires a Pro or Max subscription (account "${account.alias || account.id}" is on ${plan || 'free'}).`
    );
  }
}

/**
 * Builds a local preview of what would be uploaded/reused without making any network requests.
 *
 * @param {{
 *   workspaceRoot: string,
 *   account: ProjectAccountDescriptor,
 *   stateDir?: string,
 *   subscriptionOverride?: 'auto' | 'pro' | 'max',
 *   expectedAccountId?: string,
 *   allowAccountSwitch?: boolean,
 *   priorityPaths?: string[],
 *   autoUpload?: boolean,
 *   maxFiles?: number,
 *   forceResync?: boolean,
 *   documentService?: import('@perkilo/documents').DocumentService,
 *   policyContext?: import('@perkilo/policy').BrokerPolicyContext,
 *   excludePatterns?: string[],
 *   dirtyPolicy?: 'include_buffer' | 'disk_only' | 'reject_dirty',
 * }} options
 * @returns {Promise<{
 *   preview: ProjectSyncPreview,
 *   selection: import('./selection.mjs').SelectionPlan,
 *   existingState: import('./state-store.mjs').ProjectSyncState | undefined,
 *   sameAccountState: import('./state-store.mjs').ProjectSyncState | undefined,
 * }>}
 */
export async function previewProjectSync(options) {
  const root = path.resolve(options.workspaceRoot);
  const existingState = await loadProjectSyncState(root, options.stateDir);
  assertAccountAndPlan(options.account, existingState, options);

  const sameAccountState =
    existingState && existingState.accountId === options.account.id ? existingState : undefined;
  const workspaceName = path.basename(root) || 'workspace';
  const projectTitle = `PerplexiCode: ${workspaceName}`.slice(0, 80);
  const forceResync = Boolean(options.forceResync);

  const selection =
    options.autoUpload === false
      ? {
          selected: [],
          rejected: [],
          truncatedByLimit: false,
          maxFiles: Math.max(1, Math.min(options.maxFiles ?? DEFAULT_MAX_FILES, MAX_PERPLEXITY_ATTACHMENTS)),
          dirtyIncluded: [],
        }
      : await prepareProjectSelectionPlan(root, {
          priorityPaths: options.priorityPaths,
          maxFiles: options.maxFiles,
          documentService: options.documentService,
          policyContext: options.policyContext,
          excludePatterns: options.excludePatterns,
          dirtyPolicy: options.dirtyPolicy,
        });

  const cachedFiles = sameAccountState?.files || {};
  /** @type {Array<{ relPath: string, size: number, sha256: string, dirty: boolean, source: string }>} */
  const toUpload = [];
  /** @type {string[]} */
  const reusedCached = [];

  for (const file of selection.selected) {
    const cached = cachedFiles[file.relPath];
    if (!forceResync && cached && cached.sha256 === file.sha256 && cached.s3ObjectUrl) {
      reusedCached.push(file.relPath);
    } else {
      toUpload.push({
        relPath: file.relPath,
        size: file.size,
        sha256: file.sha256,
        dirty: file.dirty,
        source: file.source,
      });
    }
  }

  /** @type {ProjectSyncPreview} */
  const preview = {
    experimental: true,
    accountId: options.account.id,
    accountAlias: options.account.alias,
    projectTitle,
    existingProjectUuid: sameAccountState?.projectUuid,
    willCreateProject: !sameAccountState?.projectUuid,
    toUpload,
    reusedCached,
    dirtyFiles: selection.dirtyIncluded,
    rejectedFiles: selection.rejected,
    truncatedByLimit: selection.truncatedByLimit,
    planHash: computePreviewPlanHash(options.account.id, projectTitle, selection.selected, forceResync),
    consentRequired: true,
    forceResync,
  };

  return { preview, selection, existingState, sameAccountState };
}

/**
 * Ensures the workspace has a Perplexity Project (Space) on the selected account
 * and incrementally uploads new/modified code files with explicit user consent.
 *
 * @param {{
 *   enabled: boolean,
 *   workspaceRoot: string,
 *   account: ProjectAccountDescriptor,
 *   withCredentials: import('./project-client.mjs').CredentialLeaseFn,
 *   stateDir?: string,
 *   subscriptionOverride?: 'auto' | 'pro' | 'max',
 *   expectedAccountId?: string,
 *   allowAccountSwitch?: boolean,
 *   priorityPaths?: string[],
 *   autoUpload?: boolean,
 *   maxFiles?: number,
 *   forceResync?: boolean,
 *   consent?: ProjectSyncConsent,
 *   onRequestConsent?: (preview: ProjectSyncPreview) => Promise<ProjectSyncConsent>,
 *   httpFn?: import('./project-client.mjs').ProjectHttpFn,
 *   documentService?: import('@perkilo/documents').DocumentService,
 *   policyContext?: import('@perkilo/policy').BrokerPolicyContext,
 *   excludePatterns?: string[],
 *   dirtyPolicy?: 'include_buffer' | 'disk_only' | 'reject_dirty',
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   instructions?: string,
 * }} options
 * @returns {Promise<ProjectSyncResult>}
 */
export async function syncWorkspaceToProject(options) {
  if (!options.enabled) {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_PROJECT_DISABLED,
      'Experimental Project/Space mode is disabled. Enable it explicitly in settings before syncing.'
    );
  }

  const root = path.resolve(options.workspaceRoot);
  const existingState = await loadProjectSyncState(root, options.stateDir);
  if (existingState?.unknownOutcome) {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_UNKNOWN_OUTCOME_PENDING,
      `Previous operation "${existingState.unknownOutcome.operationId}" (${existingState.unknownOutcome.phase}) has an unknown outcome. Acknowledge it before retrying.`,
      { unknownOutcome: true, phase: existingState.unknownOutcome.phase }
    );
  }

  const { preview, selection, sameAccountState } = await previewProjectSync(options);

  if (options.autoUpload !== false && selection.selected.length === 0) {
    return {
      experimental: true,
      collectionUuid: sameAccountState?.projectUuid || '',
      projectTitle: preview.projectTitle,
      projectUrl: sameAccountState?.projectUuid
        ? projectUrlFor(sameAccountState.projectUuid, sameAccountState.projectSlug)
        : undefined,
      accountId: options.account.id,
      createdProject: false,
      uploadedNow: [],
      reusedCached: [],
      attachments: [],
      attachedPaths: [],
      dirtyFiles: [],
      rejectedFiles: selection.rejected,
      skippedReason: 'No eligible workspace files selected for upload.',
    };
  }

  // Explicit consent gate (never bypassed by forceResync)
  let consent = options.consent;
  if (!consent && options.onRequestConsent) {
    consent = await options.onRequestConsent(preview);
  }
  if (!consent) {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_CONSENT_REQUIRED,
      'Explicit user consent is required before uploading workspace files to Perplexity Space.'
    );
  }
  if (!consent.granted) {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_CONSENT_DENIED,
      'Project/Space upload cancelled: user declined consent.'
    );
  }
  if (consent.planHash && consent.planHash !== preview.planHash) {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_CONSENT_REQUIRED,
      'Selection changed after consent was granted; new consent is required.'
    );
  }
  if (consent.accountId && consent.accountId !== options.account.id) {
    throw new ProjectSpaceError(
      PROJECT_SPACE_ERROR_CODES.ERR_ACCOUNT_MISMATCH,
      'Consent was granted for a different account.'
    );
  }

  const workspaceName = path.basename(root) || 'workspace';
  const workspaceHash = hashWorkspaceRoot(root);
  const client = new PerplexityProjectClient(options.withCredentials, options.httpFn);
  const safeInstructions = options.instructions ? redactSecrets(options.instructions) : undefined;

  let ensured;
  try {
    ensured = await client.ensureWorkspaceCollection({
      workspaceName,
      workspaceHash,
      existingUuid: options.forceResync ? undefined : sameAccountState?.projectUuid,
      instructions: safeInstructions,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });
  } catch (err) {
    if (err instanceof ProjectSpaceError && err.unknownOutcome) {
      await saveProjectSyncState(
        root,
        {
          accountId: options.account.id,
          workspaceRoot: root,
          projectUuid: sameAccountState?.projectUuid || '',
          projectSlug: sameAccountState?.projectSlug,
          projectTitle: sameAccountState?.projectTitle || preview.projectTitle,
          createdAt: sameAccountState?.createdAt || Date.now(),
          lastSyncedAt: sameAccountState?.lastSyncedAt || 0,
          files: sameAccountState?.files || {},
          unknownOutcome: {
            operationId: crypto.randomUUID(),
            phase: err.phase || 'create_collection',
            startedAt: Date.now(),
            reason: err.message,
            targetPaths: [],
            accountId: options.account.id,
          },
        },
        options.stateDir
      );
    }
    throw err;
  }

  /** @type {Record<string, import('./state-store.mjs').SyncedProjectFileRecord>} */
  const cachedFiles =
    sameAccountState?.projectUuid === ensured.collection.uuid ? { ...sameAccountState.files } : {};

  /** @type {string[]} */
  const uploadedNow = [];
  /** @type {string[]} */
  const reusedCached = [];
  /** @type {Array<{ selected: import('./selection.mjs').SelectedProjectFile, input: { filename: string, content: Buffer } }>} */
  const toUpload = [];

  for (const file of selection.selected) {
    const cached = cachedFiles[file.relPath];
    if (!options.forceResync && cached && cached.sha256 === file.sha256 && cached.s3ObjectUrl) {
      reusedCached.push(file.relPath);
      continue;
    }
    toUpload.push({
      selected: file,
      input: { filename: file.relPath, content: file.content },
    });
  }

  const createdAt = sameAccountState?.createdAt || Date.now();
  /** @param {import('./state-store.mjs').UnknownOutcomeRecord | undefined} unknownOutcome */
  const persistState = async (unknownOutcome) => {
    await saveProjectSyncState(
      root,
      {
        accountId: options.account.id,
        workspaceRoot: root,
        projectUuid: ensured.collection.uuid,
        projectSlug: ensured.collection.slug,
        projectTitle: ensured.collection.title,
        createdAt,
        lastSyncedAt: Date.now(),
        files: cachedFiles,
        ...(unknownOutcome ? { unknownOutcome } : {}),
      },
      options.stateDir
    );
  };

  if (toUpload.length > 0) {
    const byRel = new Map(toUpload.map((item) => [item.selected.relPath, item.selected]));
    try {
      await client.uploadFiles(
        toUpload.map((item) => item.input),
        {
          signal: options.signal,
          timeoutMs: options.timeoutMs,
          onFileUploaded: async (uploadedFile) => {
            const sel = byRel.get(uploadedFile.filename);
            if (!sel) return;
            cachedFiles[sel.relPath] = {
              relPath: sel.relPath,
              sha256: sel.sha256,
              fileUuid: uploadedFile.fileUuid,
              s3ObjectUrl: uploadedFile.s3ObjectUrl,
              size: uploadedFile.size,
              uploadedAt: Date.now(),
              ...(sel.dirty ? { dirtyAtUpload: true } : {}),
            };
            uploadedNow.push(sel.relPath);
            await persistState(undefined);
          },
        }
      );
    } catch (err) {
      if (err instanceof ProjectSpaceError && err.unknownOutcome) {
        await persistState({
          operationId: crypto.randomUUID(),
          phase: err.phase || 's3_upload',
          startedAt: Date.now(),
          reason: err.message,
          targetPaths: toUpload
            .map((item) => item.selected.relPath)
            .filter((p) => !uploadedNow.includes(p)),
          accountId: options.account.id,
        });
      } else {
        await persistState(undefined);
      }
      throw err;
    }
  }

  await persistState(undefined);

  const attachedPaths = [...reusedCached, ...uploadedNow];
  const attachments = attachedPaths
    .map((relPath) => cachedFiles[relPath]?.s3ObjectUrl)
    .filter((url) => Boolean(url))
    .slice(0, MAX_PERPLEXITY_ATTACHMENTS);

  return {
    experimental: true,
    collectionUuid: ensured.collection.uuid,
    projectTitle: ensured.collection.title,
    projectUrl: projectUrlFor(ensured.collection.uuid, ensured.collection.slug),
    accountId: options.account.id,
    createdProject: ensured.created,
    uploadedNow,
    reusedCached,
    attachments,
    attachedPaths,
    dirtyFiles: selection.dirtyIncluded,
    rejectedFiles: selection.rejected,
  };
}

/**
 * @param {string} projectTitle
 * @param {string[]} attachedPaths
 * @returns {string}
 */
export function formatProjectFilesNote(projectTitle, attachedPaths) {
  if (!Array.isArray(attachedPaths) || attachedPaths.length === 0) {
    return '';
  }
  return [
    `<project_files project="${redactSecrets(projectTitle)}">`,
    'The following workspace code files are uploaded and attached directly to this Perplexity Project request:',
    ...attachedPaths.map((p) => `- ${p}`),
    '</project_files>',
  ].join('\n');
}

export { EXPERIMENTAL_STATUS };
