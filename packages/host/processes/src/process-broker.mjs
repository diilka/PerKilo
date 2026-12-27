import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import {
  evaluateBrokerPolicy,
  resolveRealPathSafe,
  resolveWorkspacePath,
} from '@perkilo/policy';
import { ApprovalRegistry, computeArgsHash } from '@perkilo/protocol';
import {
  DEFAULT_CANCEL_GRACE_MS,
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_RETAINED_TAIL_BYTES,
  PROCESS_ERROR_CODES,
} from './constants.mjs';
import { ProcessBrokerError } from './errors.mjs';
import { spawnShellProcess } from './shell-runner.mjs';

/**
 * @typedef {{
 *   runId: string,
 *   command: string,
 *   cwd: string,
 *   handle: import('./shell-runner.mjs').ShellProcessHandle,
 *   startedAt: number,
 * }} ActiveProcessRun
 */

export class ProcessBroker {
  /**
   * @param {{
   *   canonicalProjectRoot: string,
   *   sessionId?: string,
   *   approvalRegistry?: ApprovalRegistry,
   *   journal?: import('@perkilo/storage').SessionJournal | null,
   *   getPolicyContext?: () => import('@perkilo/policy').BrokerPolicyContext,
   *   onApprovalRequest?: (requestPayload: {
   *     approvalId: string,
   *     sessionId: string,
   *     canonicalProjectRoot: string,
   *     operation: 'execute_command',
   *     argsHash: string,
   *     expiresAt: number,
   *     command: string,
   *     cwd: string,
   *     reason?: string,
   *     source: string,
   *   }) => Promise<{
   *     approvalId: string,
   *     sessionId: string,
   *     canonicalProjectRoot: string,
   *     operation: 'execute_command',
   *     argsHash: string,
   *     decision: 'yes' | 'no',
   *     message?: string,
   *   }>,
   *   defaultTimeoutMs?: number,
   *   cancelGraceMs?: number,
   *   maxOutputBytes?: number,
   *   retainedTailBytes?: number,
   *   now?: () => number,
   *   spawnFn?: (file: string, args: string[], options: import('node:child_process').SpawnOptions) => import('node:child_process').ChildProcess,
   *   shellPath?: string,
   * }} options
   */
  constructor(options) {
    if (!options || !options.canonicalProjectRoot) {
      throw new ProcessBrokerError(
        PROCESS_ERROR_CODES.ERR_INVALID_CWD,
        'canonicalProjectRoot is required for ProcessBroker.'
      );
    }
    this.now = options.now ?? (() => Date.now());
    this.canonicalProjectRoot = resolveRealPathSafe(options.canonicalProjectRoot) || options.canonicalProjectRoot;
    this.sessionId = options.sessionId ?? `sess-${randomUUID()}`;
    this.approvals = options.approvalRegistry ?? new ApprovalRegistry({ now: this.now });
    this.journal = options.journal ?? null;
    /** @type {() => import('@perkilo/policy').BrokerPolicyContext} */
    this.getPolicyContext =
      options.getPolicyContext ??
      (() => ({
        mode: 'code',
        permissionMode: 'default',
        autoApprove: {
          enabled: false,
          read: false,
          readOutsideWorkspace: false,
          write: false,
          execute: false,
          modeSwitch: false,
          subtasks: false,
          todo: false,
          retry: false,
          mcp: false,
          web: false,
        },
        fullAuto: false,
      }));
    this.onApprovalRequest = options.onApprovalRequest;
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
    this.cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
    this.maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
    this.retainedTailBytes = options.retainedTailBytes ?? DEFAULT_RETAINED_TAIL_BYTES;
    this.spawnFn = options.spawnFn;
    this.shellPath = options.shellPath;

    /** @type {Map<string, ActiveProcessRun>} */
    this.activeRuns = new Map();
    this.disposed = false;
  }

  /**
   * Resolves and validates working directory for a command.
   * @param {string | undefined} rawCwd
   * @returns {string}
   */
  resolveCommandCwd(rawCwd) {
    const policy = this.getPolicyContext();
    const candidate = rawCwd && rawCwd.trim()
      ? resolveWorkspacePath(this.canonicalProjectRoot, rawCwd.trim(), policy.home)
      : this.canonicalProjectRoot;
    const real = resolveRealPathSafe(candidate) || candidate;
    let stat;
    try {
      stat = fs.statSync(real);
    } catch {
      throw new ProcessBrokerError(
        PROCESS_ERROR_CODES.ERR_INVALID_CWD,
        `Working directory does not exist: '${candidate}'.`
      );
    }
    if (!stat.isDirectory()) {
      throw new ProcessBrokerError(
        PROCESS_ERROR_CODES.ERR_INVALID_CWD,
        `Working directory is not a directory: '${candidate}'.`
      );
    }
    return real;
  }

  /**
   * Evaluates policy for the exact command, cwd, and session context without spawning anything.
   * @param {string} command
   * @param {string} resolvedCwd
   * @returns {import('@perkilo/policy').BrokerPolicyDecision}
   */
  evaluateCommandPolicy(command, resolvedCwd) {
    const policyContext = this.getPolicyContext();
    return evaluateBrokerPolicy(
      policyContext,
      { name: 'execute_command', params: { command, cwd: resolvedCwd } },
      this.canonicalProjectRoot
    );
  }

  /**
   * Executes a shell command after policy evaluation and (if required) single-use approval.
   * Never spawns a process on `deny`, `Full Auto` refusal, or rejected/missing/mismatched approval.
   *
   * @param {{
   *   runId?: string,
   *   command: string,
   *   cwd?: string,
   *   timeoutMs?: number,
   *   signal?: AbortSignal,
   *   env?: NodeJS.ProcessEnv,
   *   onOutput?: import('./shell-runner.mjs').ProcessOutputHandler,
   *   onTerminal?: import('./shell-runner.mjs').ProcessTerminalHandler,
   * }} request
   * @returns {Promise<import('./shell-runner.mjs').ShellProcessResult & {
   *   runId: string,
   *   policyDecision: import('@perkilo/policy').BrokerPolicyDecision,
   *   autoApproved: boolean,
   *   approvalMessage?: string,
   * }>}
   */
  async executeCommand(request) {
    if (this.disposed) {
      throw new ProcessBrokerError(
        PROCESS_ERROR_CODES.ERR_WORKER_LOST,
        'ProcessBroker has been disposed; cannot execute new commands.'
      );
    }
    const command = typeof request?.command === 'string' ? request.command.trim() : '';
    if (!command) {
      throw new ProcessBrokerError(
        PROCESS_ERROR_CODES.ERR_INVALID_COMMAND,
        'Command must be a non-empty string.'
      );
    }
    if (request.signal?.aborted) {
      throw new ProcessBrokerError(
        PROCESS_ERROR_CODES.ERR_COMMAND_CANCELLED,
        'Command was cancelled before execution.',
        { requestId: request.runId }
      );
    }

    const runId = request.runId ?? `cmd-${randomUUID()}`;
    const resolvedCwd = this.resolveCommandCwd(request.cwd);
    const policyDecision = this.evaluateCommandPolicy(command, resolvedCwd);

    if (policyDecision.decision === 'deny') {
      throw new ProcessBrokerError(
        policyDecision.fullAutoRefused
          ? PROCESS_ERROR_CODES.ERR_FULL_AUTO_REFUSED
          : PROCESS_ERROR_CODES.ERR_COMMAND_DENIED,
        policyDecision.reason || `Command denied by policy (${policyDecision.source}).`,
        {
          requestId: runId,
          details: {
            source: policyDecision.source,
            fullAutoRefused: policyDecision.fullAutoRefused,
          },
        }
      );
    }

    let autoApproved = policyDecision.decision === 'allow';
    /** @type {string | undefined} */
    let approvalMessage;

    if (policyDecision.decision === 'ask') {
      if (!this.onApprovalRequest) {
        throw new ProcessBrokerError(
          PROCESS_ERROR_CODES.ERR_APPROVAL_REQUIRED,
          `Command requires user approval (${policyDecision.source}), but no approval handler is registered.`,
          { requestId: runId, details: { source: policyDecision.source } }
        );
      }

      const approvalId = `apr-${randomUUID()}`;
      const argsHash = computeArgsHash('execute_command', {
        canonicalProjectRoot: this.canonicalProjectRoot,
        command,
        cwd: resolvedCwd,
      });
      const expiresAt = this.now() + this.approvals.defaultTtlMs;
      const approvalPayload = {
        approvalId,
        sessionId: this.sessionId,
        canonicalProjectRoot: this.canonicalProjectRoot,
        operation: /** @type {const} */ ('execute_command'),
        argsHash,
        expiresAt,
      };
      this.approvals.register(approvalPayload);

      const response = await this.onApprovalRequest({
        ...approvalPayload,
        command,
        cwd: resolvedCwd,
        reason: policyDecision.reason,
        source: policyDecision.source,
      });

      if (request.signal?.aborted || this.disposed) {
        throw new ProcessBrokerError(
          PROCESS_ERROR_CODES.ERR_COMMAND_CANCELLED,
          'Command was cancelled while waiting for approval.',
          { requestId: runId }
        );
      }

      let consumed;
      try {
        consumed = this.approvals.consume(response);
      } catch (err) {
        throw new ProcessBrokerError(
          PROCESS_ERROR_CODES.ERR_APPROVAL_DENIED,
          err instanceof Error ? err.message : 'Approval validation failed.',
          { requestId: runId, cause: err }
        );
      }

      if (!consumed.approved) {
        throw new ProcessBrokerError(
          PROCESS_ERROR_CODES.ERR_APPROVAL_DENIED,
          consumed.message || 'User denied command execution.',
          { requestId: runId }
        );
      }
      approvalMessage = consumed.message;
      autoApproved = false;
    }

    this.journal?.append({
      type: 'command_start',
      runId,
      command,
      cwd: resolvedCwd,
    });

    const handle = spawnShellProcess(command, resolvedCwd, {
      signal: request.signal,
      timeoutMs: request.timeoutMs ?? this.defaultTimeoutMs,
      cancelGraceMs: this.cancelGraceMs,
      maxOutputBytes: this.maxOutputBytes,
      retainedTailBytes: this.retainedTailBytes,
      env: request.env,
      onOutput: request.onOutput,
      onTerminal: request.onTerminal,
      spawnFn: this.spawnFn,
      shellPath: this.shellPath,
    });

    this.activeRuns.set(runId, {
      runId,
      command,
      cwd: resolvedCwd,
      handle,
      startedAt: this.now(),
    });

    try {
      const result = await handle.promise;
      if (!this.disposed) {
        this.journal?.append({
          type: 'command_end',
          runId,
          command,
          cwd: resolvedCwd,
          exitCode: result.exitCode,
          timedOut: result.timedOut,
          aborted: result.aborted,
          truncated: result.truncated,
          terminalOutcome: result.terminalOutcome,
        });
      }
      return {
        ...result,
        runId,
        policyDecision,
        autoApproved,
        approvalMessage,
      };
    } finally {
      this.activeRuns.delete(runId);
    }
  }

  /**
   * Idempotently cancels an active command run and kills its process group.
   * @param {string} runId
   * @param {string} [reason]
   * @returns {Promise<boolean>}
   */
  async cancelRun(runId, reason) {
    const active = this.activeRuns.get(runId);
    if (!active) {
      return false;
    }
    await active.handle.cancel(reason);
    return true;
  }

  /**
   * Cancels all active commands and cleans up all child process groups.
   * @param {string} [reason]
   * @returns {Promise<string[]>} List of cancelled commands.
   */
  async cancelAll(reason = 'cancelled') {
    const entries = Array.from(this.activeRuns.values());
    if (entries.length === 0) {
      return [];
    }
    const commands = entries.map((entry) => entry.command);
    await Promise.all(entries.map((entry) => entry.handle.cancel(reason)));
    return commands;
  }

  /**
   * Handles window close or worker crash/loss:
   * - kills all active process groups (`pgid` SIGTERM -> SIGKILL)
   * - records all in-flight commands in SessionJournal as `outcome not confirmed`
   *   without automatic replay.
   *
   * @param {string} [reason]
   * @returns {Promise<string[]>} Commands marked as `outcome not confirmed`.
   */
  async handleInterruption(reason = 'worker_lost') {
    this.disposed = true;
    this.approvals.invalidateAll();
    const entries = Array.from(this.activeRuns.values());
    const unconfirmedCommands = entries.map((entry) => entry.command);
    if (unconfirmedCommands.length > 0 && this.journal) {
      this.journal.recordUnconfirmedCommands(unconfirmedCommands);
    }
    await Promise.all(entries.map((entry) => entry.handle.cancel(reason)));
    this.activeRuns.clear();
    return unconfirmedCommands;
  }

  /**
   * Switches active project root and invalidates pending approvals from the previous project.
   * @param {string} newProjectRoot
   * @returns {Promise<{ invalidatedApprovals: number, cancelledRuns: string[] }>}
   */
  async switchProject(newProjectRoot) {
    const previous = this.canonicalProjectRoot;
    const next = resolveRealPathSafe(newProjectRoot) || newProjectRoot;
    let invalidatedApprovals = 0;
    /** @type {string[]} */
    let cancelledRuns = [];
    if (previous !== next) {
      invalidatedApprovals = this.approvals.invalidateProject(previous);
      cancelledRuns = await this.cancelAll('project_switched');
      this.canonicalProjectRoot = next;
    }
    return { invalidatedApprovals, cancelledRuns };
  }

  /**
   * Disposes the broker (e.g. on window close).
   */
  async dispose() {
    return this.handleInterruption('window_closed');
  }
}
