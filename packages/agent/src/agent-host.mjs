import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import {
  evaluateBrokerPolicy,
  resolveRealPathSafe,
  resolveWorkspacePath,
} from '@perkilo/policy';
import { computeArgsHash } from '@perkilo/protocol';
import { FILE_ERROR_CODES, FileBrokerError } from '@perkilo/host-files';

/**
 * Explicit AgentHost implementation that routes every file operation through FileBroker
 * and every command execution through ProcessBroker under unified @perkilo/policy.
 */
export class BrokerAgentHost {
  /**
   * @param {{
   *   fileBroker: import('@perkilo/host-files').FileBroker,
   *   processBroker: import('@perkilo/host-processes').ProcessBroker,
   *   onApprovalRequest?: (requestPayload: Record<string, unknown>) => Promise<Record<string, unknown>>,
   *   onFileEdited?: (event: {
   *     path: string,
   *     realPath: string,
   *     hash: string,
   *     stats: { added: number, removed: number },
   *     checkpoint: unknown,
   *   }) => void,
   *   getDiagnostics?: (absPath: string) => Promise<string>,
   * }} options
   */
  constructor(options) {
    this.fileBroker = options.fileBroker;
    this.processBroker = options.processBroker;
    this.onApprovalRequest = options.onApprovalRequest;
    this.onFileEdited = options.onFileEdited;
    this.getDiagnosticsFn = options.getDiagnostics;
  }

  /** @returns {string} */
  get cwd() {
    return this.fileBroker.canonicalProjectRoot;
  }

  /**
   * Requests approval through the broker callback or fails closed if none is configured.
   * @param {Record<string, unknown>} requestPayload
   * @returns {Promise<Record<string, unknown>>}
   */
  async #requestApproval(requestPayload) {
    if (!this.onApprovalRequest) {
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_PERMISSION_DENIED,
        'Approval is required for this operation, but no approval handler is attached.'
      );
    }
    return this.onApprovalRequest(requestPayload);
  }

  /**
   * Reads a file after enforcing FileBroker policy, symlink/TOCTOU checks, and size/binary guards.
   * Returns raw text content expected by CoreSession tools.
   *
   * @param {string} absPath
   * @returns {Promise<string>}
   */
  async readFile(absPath) {
    let result = await this.fileBroker.readFile({
      path: absPath,
      maxLines: 1,
      maxChars: 0,
    });

    if (!result.ok && result.status === 'approval_required' && result.approvalRequest) {
      const approvalResponse = await this.#requestApproval({
        ...result.approvalRequest,
        targetPath: absPath,
      });
      result = await this.fileBroker.readFile({
        path: absPath,
        maxLines: 1,
        maxChars: 0,
        approvalResponse,
      });
    }

    if (!result.ok || !result.realPath) {
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_PERMISSION_DENIED,
        `Failed to read '${absPath}'.`
      );
    }

    const state = await this.fileBroker.documentStore.readCurrentState(absPath, result.realPath);
    if (!state.exists || state.content === null) {
      throw new FileBrokerError(FILE_ERROR_CODES.ERR_NOT_FOUND, `File not found: '${absPath}'.`);
    }
    return state.content;
  }

  /**
   * Writes a file via FileBroker previewEdit -> approval (if required) -> applyEdit (atomic rename + checkpoint).
   *
   * @param {string} absPath
   * @param {string} content
   * @returns {Promise<void>}
   */
  async writeFile(absPath, content) {
    const preview = await this.fileBroker.previewEdit({
      path: absPath,
      operation: 'write_to_file',
      content,
    });

    let approvalResponse;
    if (preview.status === 'approval_required' && preview.approvalRequest) {
      approvalResponse = await this.#requestApproval({
        ...preview.approvalRequest,
        targetPath: absPath,
        diff: preview.diff,
        stats: preview.stats,
      });
    }

    const applied = await this.fileBroker.applyEdit({
      previewId: preview.previewId,
      approvalResponse,
    });

    this.onFileEdited?.({
      path: applied.path,
      realPath: applied.realPath,
      hash: applied.hash,
      stats: applied.stats,
      checkpoint: applied.checkpoint,
    });
  }

  /**
   * Optional post-write diagnostics hook (P-012.2, parity with CoreSession `host.getDiagnostics`).
   * @param {string} absPath
   * @returns {Promise<string>}
   */
  async getDiagnostics(absPath) {
    if (!this.getDiagnosticsFn) return '';
    try {
      return (await this.getDiagnosticsFn(absPath)) || '';
    } catch {
      return '';
    }
  }

  /**
   * Writes a file via FileBroker and returns post-write diagnostics for tool-result enrichment.
   * @param {string} absPath
   * @param {string} content
   * @returns {Promise<{ path: string, diagnostics: string, toolResultLines: string[] }>}
   */
  async writeFileAndDiagnose(absPath, content) {
    await this.writeFile(absPath, content);
    const diagnostics = await this.getDiagnostics(absPath);
    const toolResultLines = [`The file changes were applied successfully: ${absPath}.`];
    if (diagnostics) {
      toolResultLines.push(`New problems detected after saving the file:\n${diagnostics}`);
    }
    return {
      path: absPath,
      diagnostics,
      toolResultLines,
    };
  }

  /**
   * Deletes a file after policy evaluation, approval (when required), and symlink/TOCTOU checks.
   *
   * @param {string} absPath
   * @returns {Promise<void>}
   */
  async deleteFile(absPath) {
    const resolved = resolveWorkspacePath(
      this.fileBroker.canonicalProjectRoot,
      absPath,
      this.fileBroker.policyContext.home
    );
    const realPath = resolveRealPathSafe(resolved);
    const targetPath = realPath || resolved;

    const decision = evaluateBrokerPolicy(
      {
        ...this.fileBroker.policyContext,
        additionalDirectories: this.fileBroker.canonicalAdditionalDirectories,
      },
      { name: 'delete_file', params: { path: absPath } },
      this.fileBroker.canonicalProjectRoot
    );

    if (decision.decision === 'deny') {
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_PERMISSION_DENIED,
        decision.reason || `Delete denied for '${absPath}'.`
      );
    }

    if (decision.decision === 'ask') {
      const argsHash = computeArgsHash('delete_file', {
        path: absPath,
        realPath: targetPath,
      });
      const approvalRequest = {
        approvalId: `apr-${randomUUID()}`,
        sessionId: this.fileBroker.sessionId,
        canonicalProjectRoot: this.fileBroker.canonicalProjectRoot,
        operation: 'delete_file',
        argsHash,
        summary: `Delete ${absPath}`,
        expiresAt: Date.now() + this.fileBroker.approvals.defaultTtlMs,
        targetPath: absPath,
      };
      this.fileBroker.approvals.register(approvalRequest);
      const approvalResponse = await this.#requestApproval(approvalRequest);
      const consumed = this.fileBroker.approvals.consume(approvalResponse);
      if (!consumed.approved) {
        throw new FileBrokerError(FILE_ERROR_CODES.ERR_PERMISSION_DENIED, 'User denied file deletion.');
      }
    }

    const currentReal = resolveRealPathSafe(resolved);
    if (realPath && currentReal !== realPath) {
      throw new FileBrokerError(
        FILE_ERROR_CODES.ERR_SYMLINK_ESCAPE,
        'Target path changed before delete (TOCTOU guard triggered).'
      );
    }

    await fs.promises.rm(targetPath, { force: true });
  }

  /**
   * Executes a shell command exclusively through ProcessBroker.
   *
   * @param {string} command
   * @param {string} cwd
   * @param {{ signal: AbortSignal, timeoutMs: number, onOutput?: (chunk: string) => void }} options
   */
  async runCommand(command, cwd, options) {
    const res = await this.processBroker.executeCommand({
      command,
      cwd,
      signal: options.signal,
      timeoutMs: options.timeoutMs,
      onOutput: options.onOutput,
    });
    return {
      exitCode: res.exitCode ?? (res.aborted ? 130 : 1),
      output: res.output,
      timedOut: res.timedOut,
      aborted: res.aborted,
    };
  }

  async dispose() {
    await this.processBroker.dispose();
  }
}
