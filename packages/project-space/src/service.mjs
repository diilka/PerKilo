import * as path from 'node:path';
import { sanitizeErrorMessage } from '@perkilo/protocol';
import {
  DEFAULT_MAX_FILES,
  EXPERIMENTAL_STATUS,
  PROJECT_SPACE_ERROR_CODES,
} from './constants.mjs';
import { ProjectSpaceError } from './errors.mjs';
import { projectUrlFor } from './project-client.mjs';
import { previewProjectSync, syncWorkspaceToProject } from './project-sync.mjs';
import {
  clearProjectSyncState,
  loadProjectSyncState,
  saveProjectSyncState,
} from './state-store.mjs';

/**
 * High-level coordinator for Experimental Project/Space Mode (P-019).
 * Enforces explicit enablement (never from repo instructions), explicit user consent,
 * no hidden account switching, unknown-outcome guards, and clear local-vs-remote reset semantics.
 */
export class ProjectSpaceService {
  /** @type {string} */
  #workspaceRoot;
  /** @type {string | undefined} */
  #stateDir;
  /** @type {boolean} */
  #enabled;
  /** @type {boolean} */
  #autoUpload;
  /** @type {number} */
  #maxFiles;
  /** @type {'auto' | 'pro' | 'max'} */
  #subscriptionOverride;
  /** @type {string[]} */
  #excludePatterns;
  /** @type {'include_buffer' | 'disk_only' | 'reject_dirty'} */
  #dirtyPolicy;
  /** @type {import('@perkilo/documents').DocumentService | undefined} */
  #documentService;
  /** @type {import('@perkilo/policy').BrokerPolicyContext | undefined} */
  #policyContext;
  /** @type {import('./project-client.mjs').ProjectHttpFn | undefined} */
  #httpFn;
  /** @type {string | undefined} */
  #lastError;

  /**
   * @param {{
   *   workspaceRoot: string,
   *   stateDir?: string,
   *   enabled?: boolean,
   *   autoUpload?: boolean,
   *   maxFiles?: number,
   *   subscriptionOverride?: 'auto' | 'pro' | 'max',
   *   excludePatterns?: string[],
   *   dirtyPolicy?: 'include_buffer' | 'disk_only' | 'reject_dirty',
   *   documentService?: import('@perkilo/documents').DocumentService,
   *   policyContext?: import('@perkilo/policy').BrokerPolicyContext,
   *   httpFn?: import('./project-client.mjs').ProjectHttpFn,
   * }} options
   */
  constructor(options) {
    if (!options?.workspaceRoot) {
      throw new ProjectSpaceError(
        PROJECT_SPACE_ERROR_CODES.ERR_INVALID_WORKSPACE,
        'ProjectSpaceService requires workspaceRoot.'
      );
    }
    this.#workspaceRoot = path.resolve(options.workspaceRoot);
    this.#stateDir = options.stateDir;
    this.#enabled = Boolean(options.enabled);
    this.#autoUpload = options.autoUpload !== false;
    this.#maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
    this.#subscriptionOverride = options.subscriptionOverride ?? 'auto';
    this.#excludePatterns = options.excludePatterns ? [...options.excludePatterns] : [];
    this.#dirtyPolicy = options.dirtyPolicy ?? 'include_buffer';
    this.#documentService = options.documentService;
    this.#policyContext = options.policyContext;
    this.#httpFn = options.httpFn;
  }

  get enabled() {
    return this.#enabled;
  }

  /**
   * @param {boolean} enabled
   */
  setEnabled(enabled) {
    this.#enabled = Boolean(enabled);
  }

  /**
   * Security invariant: repository instructions (AGENTS.md, CLAUDE.md, etc.)
   * can NEVER enable Project/Space mode or grant upload consent.
   *
   * @param {unknown} _instructions
   * @returns {{ applied: false, reason: string }}
   */
  applyUntrustedInstructions(_instructions) {
    return {
      applied: false,
      reason: 'Experimental Project/Space mode cannot be enabled or configured by untrusted repository instructions.',
    };
  }

  /**
   * @returns {Promise<{
   *   experimental: true,
   *   featureId: string,
   *   enabled: boolean,
   *   remoteDeletionSupported: false,
   *   projectUuid?: string,
   *   projectSlug?: string,
   *   projectTitle?: string,
   *   projectUrl?: string,
   *   accountId?: string,
   *   syncedFileCount: number,
   *   syncedFiles: string[],
   *   lastSyncedAt?: number,
   *   unknownOutcome?: import('./state-store.mjs').UnknownOutcomeRecord,
   *   lastError?: string,
   * }>}
   */
  async getStatus() {
    const state = await loadProjectSyncState(this.#workspaceRoot, this.#stateDir);
    const syncedFiles = state ? Object.keys(state.files) : [];
    return {
      experimental: EXPERIMENTAL_STATUS.experimental,
      featureId: EXPERIMENTAL_STATUS.featureId,
      enabled: this.#enabled,
      remoteDeletionSupported: EXPERIMENTAL_STATUS.remoteDeletionSupported,
      projectUuid: state?.projectUuid || undefined,
      projectSlug: state?.projectSlug,
      projectTitle: state?.projectTitle || undefined,
      projectUrl: state?.projectUuid ? projectUrlFor(state.projectUuid, state.projectSlug) : undefined,
      accountId: state?.accountId,
      syncedFileCount: syncedFiles.length,
      syncedFiles,
      lastSyncedAt: state?.lastSyncedAt || undefined,
      unknownOutcome: state?.unknownOutcome,
      lastError: this.#lastError,
    };
  }

  /**
   * @param {{
   *   account: import('./project-sync.mjs').ProjectAccountDescriptor,
   *   expectedAccountId?: string,
   *   allowAccountSwitch?: boolean,
   *   priorityPaths?: string[],
   *   forceResync?: boolean,
   * }} options
   */
  async previewSync(options) {
    const { preview } = await previewProjectSync({
      workspaceRoot: this.#workspaceRoot,
      stateDir: this.#stateDir,
      account: options.account,
      subscriptionOverride: this.#subscriptionOverride,
      expectedAccountId: options.expectedAccountId,
      allowAccountSwitch: options.allowAccountSwitch,
      priorityPaths: options.priorityPaths,
      autoUpload: this.#autoUpload,
      maxFiles: this.#maxFiles,
      forceResync: options.forceResync,
      documentService: this.#documentService,
      policyContext: this.#policyContext,
      excludePatterns: this.#excludePatterns,
      dirtyPolicy: this.#dirtyPolicy,
    });
    return preview;
  }

  /**
   * @param {{
   *   account: import('./project-sync.mjs').ProjectAccountDescriptor,
   *   withCredentials: import('./project-client.mjs').CredentialLeaseFn,
   *   expectedAccountId?: string,
   *   allowAccountSwitch?: boolean,
   *   priorityPaths?: string[],
   *   forceResync?: boolean,
   *   consent?: import('./project-sync.mjs').ProjectSyncConsent,
   *   onRequestConsent?: (preview: import('./project-sync.mjs').ProjectSyncPreview) => Promise<import('./project-sync.mjs').ProjectSyncConsent>,
   *   signal?: AbortSignal,
   *   timeoutMs?: number,
   *   instructions?: string,
   * }} options
   */
  async syncNow(options) {
    try {
      const result = await syncWorkspaceToProject({
        enabled: this.#enabled,
        workspaceRoot: this.#workspaceRoot,
        stateDir: this.#stateDir,
        account: options.account,
        withCredentials: options.withCredentials,
        subscriptionOverride: this.#subscriptionOverride,
        expectedAccountId: options.expectedAccountId,
        allowAccountSwitch: options.allowAccountSwitch,
        priorityPaths: options.priorityPaths,
        autoUpload: this.#autoUpload,
        maxFiles: this.#maxFiles,
        forceResync: options.forceResync,
        consent: options.consent,
        onRequestConsent: options.onRequestConsent,
        httpFn: this.#httpFn,
        documentService: this.#documentService,
        policyContext: this.#policyContext,
        excludePatterns: this.#excludePatterns,
        dirtyPolicy: this.#dirtyPolicy,
        signal: options.signal,
        timeoutMs: options.timeoutMs,
        instructions: options.instructions,
      });
      this.#lastError = result.skippedReason;
      return result;
    } catch (err) {
      this.#lastError = sanitizeErrorMessage(err instanceof Error ? err.message : String(err));
      throw err;
    }
  }

  /**
   * Clears a pending unknownOutcome flag after the user has verified remote state.
   * @param {string} operationId
   * @returns {Promise<boolean>}
   */
  async acknowledgeUnknownOutcome(operationId) {
    const state = await loadProjectSyncState(this.#workspaceRoot, this.#stateDir);
    if (!state?.unknownOutcome || state.unknownOutcome.operationId !== operationId) {
      return false;
    }
    const { unknownOutcome: _cleared, ...rest } = state;
    await saveProjectSyncState(this.#workspaceRoot, rest, this.#stateDir);
    this.#lastError = undefined;
    return true;
  }

  /**
   * Clears ONLY the local Project/Space link. Remote Space and uploaded files remain untouched.
   * @returns {Promise<import('./state-store.mjs').ProjectResetResult>}
   */
  async resetLocalLink() {
    this.#lastError = undefined;
    return clearProjectSyncState(this.#workspaceRoot, this.#stateDir);
  }
}
