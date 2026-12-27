import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FileBroker } from '@perkilo/host-files';
import { ProcessBroker } from '@perkilo/host-processes';
import { applyCoreGateHook, evaluateBrokerPolicy } from '@perkilo/policy';
import {
  ApprovalRegistry,
  computeArgsHash,
  redactSecrets,
} from '@perkilo/protocol';
import {
  SessionJournal,
  restoreInterruptedSession,
} from '@perkilo/storage';
import { BrokerAgentHost } from './agent-host.mjs';
import {
  normalizeHookAdapter,
  normalizeMcpAdapter,
  normalizeWorktreeAdapter,
} from './contracts.mjs';
import { mapProviderError, safeLogLine } from './provider-errors.mjs';
import { TaskCoordinator } from './task-coordinator.mjs';

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CORE_BUNDLE_PATH = path.resolve(__dirname, '../../../spikes/core-portability/dist/core.cjs');

/**
 * Loads CoreSession lazily from the portability bundle.
 * @returns {any}
 */
function loadCoreSessionClass() {
  const mod = require(CORE_BUNDLE_PATH);
  if (!mod || typeof mod.CoreSession !== 'function') {
    throw new Error(`CoreSession not found in ${CORE_BUNDLE_PATH}`);
  }
  return mod.CoreSession;
}

/**
 * Default policy flags (fail-closed, no auto-approve).
 * @returns {import('@perkilo/protocol').AutoApproveFlags}
 */
export function createDefaultAutoApprove() {
  return {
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
  };
}

/**
 * Determines whether a CoreSession `onAsk` message corresponds to a broker-owned
 * file or command operation whose real approval is enforced by FileBroker/ProcessBroker.
 * @param {any} uiMessage
 * @returns {boolean}
 */
function isBrokerEnforcedAsk(uiMessage) {
  if (!uiMessage || typeof uiMessage !== 'object') return false;
  const askKind = typeof uiMessage.ask === 'string' ? uiMessage.ask : uiMessage.ask?.kind;
  if (askKind === 'command') return true;
  if (askKind === 'tool') {
    const toolName = uiMessage.tool?.name;
    if (
      toolName === 'read_file' ||
      toolName === 'write_to_file' ||
      toolName === 'apply_diff' ||
      toolName === 'replace_in_file'
    ) {
      return true;
    }
    try {
      const parsed = JSON.parse(String(uiMessage.text || '{}'));
      const tool = parsed?.tool;
      return (
        tool === 'readFile' ||
        tool === 'editedExistingFile' ||
        tool === 'newFileCreated' ||
        tool === 'write_to_file' ||
        tool === 'apply_diff' ||
        tool === 'replace_in_file'
      );
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Integrated product agent runtime connecting CoreSession, FileBroker, ProcessBroker,
 * unified @perkilo/policy, SessionJournal, KeychainSecretStore/SessionLease,
 * TaskCoordinator, and typed extension points (hooks, MCP, worktree).
 */
export class AgentSessionRuntime {
  /**
   * @param {{
   *   sessionId?: string,
   *   projectRoot: string,
   *   additionalDirectories?: string[],
   *   home?: string,
   *   storageBaseDir?: string,
   *   provider: import('./contracts.mjs').CompletionProvider,
   *   secretStore?: import('@perkilo/secrets').KeychainSecretStore | null,
   *   accountAlias?: string,
   *   policyContext?: Partial<import('@perkilo/policy').BrokerPolicyContext>,
   *   hooks?: import('./contracts.mjs').HookAdapter | null,
   *   mcp?: import('./contracts.mjs').McpAdapter | null,
   *   worktree?: import('./contracts.mjs').WorktreeAdapter | null,
   *   onStreamEvent?: (event: {
   *     requestId: string,
   *     seq: number,
   *     kind: 'text' | 'reasoning' | 'ui' | 'core_event',
   *     text?: string,
   *     delta?: string,
   *     partial?: boolean,
   *     data?: unknown,
   *   }) => void,
   *   onApprovalRequest?: (requestPayload: Record<string, unknown>) => void,
   *   onLog?: (line: string) => void,
   *   journalEnabled?: boolean,
   *   now?: () => number,
   *   coreSessionFactory?: (opts: any) => any,
   * }} options
   */
  constructor(options) {
    if (!options || !options.projectRoot) {
      throw new Error('AgentSessionRuntime requires projectRoot.');
    }
    if (!options.provider || typeof options.provider.complete !== 'function') {
      throw new Error('AgentSessionRuntime requires a CompletionProvider.');
    }

    this.now = options.now ?? (() => Date.now());
    this.sessionId = options.sessionId ?? `sess-${randomUUID()}`;
    this.canonicalProjectRoot = fs.realpathSync(path.resolve(options.projectRoot));
    this.home = options.home;
    this.storageBaseDir = options.storageBaseDir;
    this.provider = options.provider;
    this.secretStore = options.secretStore ?? null;
    this.defaultAccountAlias = options.accountAlias;
    this.onStreamEvent = options.onStreamEvent;
    this.onApprovalRequest = options.onApprovalRequest;
    this.onLog = options.onLog;
    this.coreSessionFactory = options.coreSessionFactory;

    this.hooks = normalizeHookAdapter(options.hooks);
    this.mcp = normalizeMcpAdapter(options.mcp);
    this.worktree = normalizeWorktreeAdapter(options.worktree);

    /** @type {import('@perkilo/policy').BrokerPolicyContext} */
    this.policyContext = {
      ...options.policyContext,
      mode: options.policyContext?.mode ?? 'code',
      permissionMode: options.policyContext?.permissionMode ?? 'default',
      autoApprove: options.policyContext?.autoApprove ?? createDefaultAutoApprove(),
      fullAuto: Boolean(options.policyContext?.fullAuto),
      allowedCommands: options.policyContext?.allowedCommands,
      deniedCommands: options.policyContext?.deniedCommands,
      home: this.home,
      worktreeIsolation: options.policyContext?.worktreeIsolation,
    };

    this.approvals = new ApprovalRegistry({ now: this.now });
    this.journal = options.journalEnabled === false
      ? null
      : new SessionJournal(this.sessionId, {
          baseDir: this.storageBaseDir,
        });

    /** @type {Map<string, { resolve: (res: any) => void, reject: (err: any) => void }>} */
    this.pendingApprovals = new Map();
    this.taskCoordinator = new TaskCoordinator({ now: this.now });

    this.fileBroker = new FileBroker({
      sessionId: this.sessionId,
      projectRoot: this.canonicalProjectRoot,
      additionalDirectories: options.additionalDirectories ?? [],
      policyContext: this.policyContext,
      approvals: this.approvals,
      now: this.now,
    });

    this.processBroker = new ProcessBroker({
      canonicalProjectRoot: this.canonicalProjectRoot,
      sessionId: this.sessionId,
      approvalRegistry: this.approvals,
      journal: this.journal,
      getPolicyContext: () => ({
        ...this.policyContext,
        additionalDirectories: this.fileBroker.canonicalAdditionalDirectories,
      }),
      onApprovalRequest: (req) => /** @type {Promise<any>} */ (this.requestApproval(req)),
      now: this.now,
    });

    this.host = new BrokerAgentHost({
      fileBroker: this.fileBroker,
      processBroker: this.processBroker,
      onApprovalRequest: (req) => this.requestApproval(req),
      onFileEdited: (edit) => {
        this.journal?.append({
          type: 'file_edit',
          path: edit.path,
          realPath: edit.realPath,
          hash: edit.hash,
          added: edit.stats.added,
          removed: edit.stats.removed,
        });
      },
    });

    /** @type {string | null} */
    this.activeRequestId = null;
    this.activeCancelled = false;
    this.seqCounter = 0;
    /** @type {any} */
    this.activeCoreSession = null;
    /** @type {unknown} */
    this.lastProviderError = null;
    /** @type {unknown} */
    this.lastHostError = null;
    /** @type {Set<string>} */
    this.cancelledRequestIds = new Set();
  }

  /**
   * Emits a safely redacted log line.
   * @param {string} line
   */
  log(line) {
    this.onLog?.(safeLogLine(line));
  }

  /**
   * Requests user approval for a broker-verified action and waits for `submitApprovalResponse`.
   * Rejects immediately if cancelled or if the project switches.
   *
   * @param {Record<string, unknown>} requestPayload
   * @returns {Promise<Record<string, unknown>>}
   */
  requestApproval(requestPayload) {
    const approvalId = String(requestPayload.approvalId || '');
    if (!approvalId) {
      return Promise.reject(new Error('approvalId is required'));
    }

    if (this.activeCancelled) {
      return Promise.reject(Object.assign(new Error('Run cancelled before approval.'), { code: 'ERR_CANCELLED' }));
    }

    /** @type {Record<string, unknown>} */
    const enriched = {
      ...requestPayload,
      sessionId: this.sessionId,
      canonicalProjectRoot: this.canonicalProjectRoot,
      argsSummary: String(
        requestPayload.argsSummary ??
        requestPayload.summary ??
        requestPayload.command ??
        requestPayload.targetPath ??
        requestPayload.operation ??
        'Approval required'
      ),
    };

    this.journal?.append({
      type: 'approval_request',
      approvalId,
      operation: enriched.operation,
      argsHash: enriched.argsHash,
      targetPath: enriched.targetPath,
      command: enriched.command,
      cwd: enriched.cwd,
    });

    return new Promise((resolve, reject) => {
      this.pendingApprovals.set(approvalId, { resolve, reject });
      this.onApprovalRequest?.(enriched);
    });
  }

  /**
   * Delivers an `approval.response` payload to the waiting broker operation.
   * @param {Record<string, unknown>} responsePayload
   * @returns {boolean}
   */
  submitApprovalResponse(responsePayload) {
    const approvalId = String(responsePayload?.approvalId || '');
    const waiter = this.pendingApprovals.get(approvalId);
    if (!waiter) {
      return false;
    }
    this.pendingApprovals.delete(approvalId);
    this.journal?.append({
      type: 'approval_response',
      approvalId,
      decision: responsePayload.decision,
    });
    if (responsePayload.decision === 'no') {
      this.lastHostError = Object.assign(
        new Error(`User denied ${String(responsePayload.operation || 'operation')}.`),
        { code: 'ERR_PERMISSION_DENIED' }
      );
    }
    waiter.resolve(responsePayload);
    return true;
  }

  /**
   * Rejects all pending approvals (e.g. on cancel or project switch).
   * @param {string} code
   * @param {string} message
   */
  #rejectPendingApprovals(code, message) {
    for (const [approvalId, waiter] of this.pendingApprovals.entries()) {
      this.pendingApprovals.delete(approvalId);
      waiter.reject(Object.assign(new Error(message), { code }));
    }
  }

  /**
   * Emits a monotonically sequenced `stream.event`.
   * @param {string} requestId
   * @param {'text' | 'reasoning' | 'ui' | 'core_event'} kind
   * @param {{ text?: string, delta?: string, partial?: boolean, data?: unknown }} payload
   */
  #emitStream(requestId, kind, payload) {
    if (this.activeRequestId !== requestId || this.activeCancelled) {
      return;
    }
    this.seqCounter += 1;
    this.onStreamEvent?.({
      requestId,
      seq: this.seqCounter,
      kind,
      ...payload,
    });
  }

  /**
   * Wraps the completion provider with Keychain SessionLease handling and safe error mapping.
   * @param {string} requestId
   * @param {string | undefined} accountAlias
   * @returns {import('./contracts.mjs').CompletionProvider}
   */
  #createGuardedProvider(requestId, accountAlias) {
    const provider = this.provider;
    const secretStore = this.secretStore;

    return {
      complete: async (req) => {
        const invoke = async (/** @type {string | Buffer | undefined} */ secret) => {
          const wrappedReq = {
            ...req,
            secret,
            onText: (/** @type {string} */ delta, /** @type {string} */ full) => {
              if (this.activeRequestId !== requestId || this.activeCancelled) return;
              this.#emitStream(requestId, 'text', { delta, text: full, partial: true });
              req.onText?.(delta, full);
            },
            onReasoning: (/** @type {string} */ delta, /** @type {string} */ full) => {
              if (this.activeRequestId !== requestId || this.activeCancelled) return;
              this.#emitStream(requestId, 'reasoning', { delta, text: full, partial: true });
              req.onReasoning?.(delta, full);
            },
          };
          return provider.complete(wrappedReq);
        };

        try {
          if (secretStore && accountAlias) {
            const lease = await secretStore.getSecretLease(accountAlias);
            if (!lease) {
              throw Object.assign(new Error(`No secret found for account '${accountAlias}'.`), {
                code: 'ERR_AUTH_REQUIRED',
              });
            }
            return await lease.use(async (secret) => invoke(/** @type {string | Buffer} */ (secret)));
          }
          return await invoke(undefined);
        } catch (err) {
          this.lastProviderError = err;
          throw err;
        }
      },
    };
  }

  /**
   * Runs a single prompt turn through CoreSession + BrokerAgentHost.
   *
   * @param {{
   *   requestId?: string,
   *   prompt: string,
   *   mode?: import('@perkilo/protocol').AgentMode,
   *   permissionMode?: import('@perkilo/protocol').PermissionMode,
   *   autoApprove?: import('@perkilo/protocol').AutoApproveFlags,
   *   fullAuto?: boolean,
   *   selection?: { baseModelId: string, thinking: boolean, webSearch: boolean },
   *   accountAlias?: string,
   *   maxRequests?: number,
   *   diffEnabled?: boolean,
   * }} params
   * @returns {Promise<{
   *   outcome: import('@perkilo/protocol').TerminalOutcome,
   *   requestId: string,
   *   taskId: string,
   *   summary?: string,
   *   error?: import('@perkilo/protocol').ErrorPayload,
   *   result?: any,
   * }>}
   */
  async run(params) {
    if (this.activeRequestId !== null) {
      throw new Error(`Another run is already active: ${this.activeRequestId}`);
    }

    const requestId = params.requestId ?? `req-${randomUUID()}`;
    this.activeRequestId = requestId;
    this.activeCancelled = false;
    this.seqCounter = 0;
    this.lastProviderError = null;
    this.lastHostError = null;

    this.policyContext = {
      ...this.policyContext,
      mode: params.mode ?? this.policyContext.mode,
      permissionMode: params.permissionMode ?? this.policyContext.permissionMode,
      autoApprove: params.autoApprove ?? this.policyContext.autoApprove,
      fullAuto: params.fullAuto ?? this.policyContext.fullAuto,
    };
    this.fileBroker.updatePolicyContext(this.policyContext);

    const rootTask = this.taskCoordinator.registerRootTask({
      ownerId: 'root-agent',
      resourceScope: this.canonicalProjectRoot,
    });

    this.journal?.append({
      type: 'session_start',
      sessionId: this.sessionId,
      requestId,
      taskId: rootTask.taskId,
      mode: this.policyContext.mode,
      permissionMode: this.policyContext.permissionMode,
    });

    const CoreSessionClass = this.coreSessionFactory ? null : loadCoreSessionClass();
    const guardedProvider = this.#createGuardedProvider(
      requestId,
      params.accountAlias ?? this.defaultAccountAlias
    );

    try {
      await this.runHook('SessionStart', {
        taskId: rootTask.taskId,
        cwd: this.canonicalProjectRoot,
      });

      const sessionOpts = {
        cwd: this.canonicalProjectRoot,
        home: this.home ?? this.canonicalProjectRoot,
        host: this.host,
        provider: guardedProvider,
        mode: this.policyContext.mode,
        permissionMode: this.policyContext.permissionMode,
        selection: params.selection ?? { baseModelId: 'turbo', thinking: false, webSearch: false },
        journal: false,
        trustProjectHooks: false,
        agentSettings: {
          autoApprove: this.policyContext.autoApprove,
          allowedCommands: this.policyContext.allowedCommands ?? [],
          deniedCommands: this.policyContext.deniedCommands ?? [],
          maxRequests: params.maxRequests ?? 8,
          maxReadLines: 500,
          commandTimeoutSec: 120,
          terminalOutputLines: 200,
          webSearch: 'never',
          contextStrategy: 'auto',
          maxPromptChars: 60000,
          language: 'ru',
          customInstructions: '',
          modeInstructions: {},
          diffEnabled: params.diffEnabled ?? true,
          includeFileListOnStart: false,
        },
        onAsk: async (/** @type {any} */ _task, /** @type {any} */ uiMessage) => {
          if (this.activeCancelled) {
            return { response: 'no' };
          }
          if (isBrokerEnforcedAsk(uiMessage)) {
            return { response: 'yes' };
          }
          const askKind = typeof uiMessage?.ask === 'string' ? uiMessage.ask : uiMessage?.ask?.kind;
          if (askKind === 'api_req_failed' || askKind === 'api_failed') {
            return { response: 'no' };
          }
          const approvalId = `apr-${randomUUID()}`;
          const operation = String(askKind || 'prompt_question');
          const argsHash = computeArgsHash(operation, {
            id: uiMessage?.id ?? approvalId,
            text: String(uiMessage?.text ?? '').slice(0, 500),
          });
          const reqPayload = {
            approvalId,
            operation,
            argsHash,
            summary: String(uiMessage?.text ?? 'Agent requires confirmation').slice(0, 240),
            expiresAt: this.now() + this.approvals.defaultTtlMs,
          };
          this.approvals.register({
            ...reqPayload,
            sessionId: this.sessionId,
            canonicalProjectRoot: this.canonicalProjectRoot,
          });
          const resp = await this.requestApproval(reqPayload);
          const consumed = this.approvals.consume(resp);
          return {
            response: consumed.decision === 'yes' ? 'yes' : 'no',
            text: consumed.message,
          };
        },
        onMessage: (/** @type {any} */ _task, /** @type {any} */ ui) => {
          this.#emitStream(requestId, 'ui', { data: ui });
        },
        onEvent: (/** @type {any} */ _task, /** @type {any} */ event) => {
          this.journal?.append(event);
          this.#emitStream(requestId, 'core_event', { data: event });
        },
        log: (/** @type {string} */ line) => this.log(line),
      };

      this.activeCoreSession = this.coreSessionFactory
        ? this.coreSessionFactory(sessionOpts)
        : new CoreSessionClass(sessionOpts);

      const result = await this.activeCoreSession.run(params.prompt);

      if (this.activeCancelled || result?.status === 'aborted') {
        this.taskCoordinator.completeTask(rootTask.taskId, 'cancelled');
        this.journal?.append({ type: 'run_terminal', requestId, outcome: 'cancelled' });
        return {
          outcome: 'cancelled',
          requestId,
          taskId: rootTask.taskId,
          result,
        };
      }

      if (result?.status === 'error' || result?.status === 'failed' || this.lastProviderError) {
        const safeErr = mapProviderError(
          this.lastProviderError ?? this.lastHostError ?? new Error(result?.stopReason || 'Agent run failed'),
          requestId
        );
        this.taskCoordinator.completeTask(rootTask.taskId, 'failed');
        this.journal?.append({ type: 'run_terminal', requestId, outcome: 'failed', error: safeErr });
        return {
          outcome: 'failed',
          requestId,
          taskId: rootTask.taskId,
          error: safeErr,
          result,
        };
      }

      this.taskCoordinator.completeTask(rootTask.taskId, 'completed');
      const summary = redactSecrets(
        String(result?.result ?? result?.lastText ?? 'Completed')
      );
      this.journal?.append({ type: 'run_terminal', requestId, outcome: 'completed', summary });

      await this.runHook('SessionEnd', {
        taskId: rootTask.taskId,
        cwd: this.canonicalProjectRoot,
      }).catch(() => undefined);

      return {
        outcome: 'completed',
        requestId,
        taskId: rootTask.taskId,
        summary,
        result,
      };
    } catch (err) {
      if (this.activeCancelled || /** @type {any} */ (err)?.code === 'ERR_CANCELLED') {
        this.taskCoordinator.completeTask(rootTask.taskId, 'cancelled');
        this.journal?.append({ type: 'run_terminal', requestId, outcome: 'cancelled' });
        return {
          outcome: 'cancelled',
          requestId,
          taskId: rootTask.taskId,
        };
      }

      const safeErr = mapProviderError(err, requestId);
      this.taskCoordinator.completeTask(rootTask.taskId, 'failed');
      this.log(`Run ${requestId} failed: ${safeErr.message}`);
      this.journal?.append({ type: 'run_terminal', requestId, outcome: 'failed', error: safeErr });

      return {
        outcome: 'failed',
        requestId,
        taskId: rootTask.taskId,
        error: safeErr,
      };
    } finally {
      if (this.activeRequestId === requestId) {
        this.activeRequestId = null;
        this.activeCoreSession = null;
      }
    }
  }

  /**
   * Idempotently cancels the active run, active tasks, running shell processes, and pending approvals.
   * @param {string} requestId
   * @param {string} [reason]
   * @returns {Promise<{ accepted: boolean, idempotent: boolean }>}
   */
  async cancelRun(requestId, reason = 'User requested cancel') {
    if (this.cancelledRequestIds.has(requestId)) {
      return { accepted: true, idempotent: true };
    }
    if (this.activeRequestId !== requestId) {
      return { accepted: false, idempotent: true };
    }

    this.cancelledRequestIds.add(requestId);
    this.activeCancelled = true;
    this.taskCoordinator.cancelAll(reason);
    this.activeCoreSession?.abort?.();
    this.#rejectPendingApprovals('ERR_CANCELLED', reason);
    await this.processBroker.cancelAll(reason);
    return { accepted: true, idempotent: false };
  }

  /**
   * Switches active project root and invalidates all pending approvals, previews, and active runs.
   * @param {string} newProjectRoot
   * @param {string[]} [newAdditionalDirs]
   */
  async switchProject(newProjectRoot, newAdditionalDirs = []) {
    if (this.activeRequestId) {
      await this.cancelRun(this.activeRequestId, 'Project switched');
    }
    this.#rejectPendingApprovals('ERR_PROJECT_CHANGED', 'Active project changed; pending approvals invalidated.');
    const fileRes = this.fileBroker.switchProject(newProjectRoot, newAdditionalDirs);
    const procRes = await this.processBroker.switchProject(newProjectRoot);
    this.canonicalProjectRoot = fileRes.currentRoot;
    return {
      previousRoot: fileRes.previousRoot,
      currentRoot: fileRes.currentRoot,
      invalidatedApprovals: fileRes.invalidatedApprovals + procRes.invalidatedApprovals,
      invalidatedPreviews: fileRes.invalidatedPreviews,
    };
  }

  /**
   * Restores interrupted session state from SessionJournal without replaying any unconfirmed commands
   * or side effects.
   */
  recoverInterrupted() {
    const restored = restoreInterruptedSession(this.sessionId, {
      baseDir: this.storageBaseDir,
    });
    return {
      ...restored,
      restored: restored.interrupted,
      unconfirmedCommands: restored.interruptedWork.unknownCommands.map((command) => ({
        command,
        status: 'outcome not confirmed',
      })),
      autoReplayed: false,
    };
  }

  /**
   * Typed hook execution point. For `PreToolUse`, enforces `applyCoreGateHook` so hooks
   * can never downgrade mandatory `ask` (`protected-config:`, `shell.unparseable`) to `allow`.
   *
   * @param {import('./contracts.mjs').HookInvocationContext['event']} event
   * @param {{ taskId: string, toolName?: string, params?: Record<string, unknown>, cwd: string, baseVerdict?: any }} ctx
   */
  async runHook(event, ctx) {
    if (!this.hooks) return undefined;
    const hookResult = await this.hooks.runHook({
      event,
      sessionId: this.sessionId,
      taskId: ctx.taskId,
      toolName: ctx.toolName,
      params: ctx.params,
      cwd: ctx.cwd,
    });
    if (event === 'PreToolUse' && ctx.baseVerdict && hookResult) {
      return applyCoreGateHook(ctx.baseVerdict, hookResult);
    }
    return hookResult;
  }

  /**
   * Typed MCP tool invocation point under unified @perkilo/policy.
   *
   * @param {string} serverName
   * @param {string} toolName
   * @param {Record<string, unknown>} args
   * @param {AbortSignal} [signal]
   */
  async invokeMcpTool(serverName, toolName, args, signal) {
    if (!this.mcp) {
      throw new Error('No MCP adapter configured in AgentSessionRuntime.');
    }

    const decision = evaluateBrokerPolicy(
      {
        ...this.policyContext,
        additionalDirectories: this.fileBroker.canonicalAdditionalDirectories,
      },
      { name: 'use_mcp_tool', params: { server_name: serverName, tool_name: toolName, ...args } },
      this.canonicalProjectRoot
    );

    if (decision.decision === 'deny') {
      throw Object.assign(
        new Error(decision.reason || `MCP tool ${serverName}/${toolName} denied by policy.`),
        { code: 'ERR_PERMISSION_DENIED' }
      );
    }

    if (decision.decision === 'ask') {
      const approvalId = `apr-${randomUUID()}`;
      const argsHash = computeArgsHash('use_mcp_tool', { serverName, toolName, args });
      const req = {
        approvalId,
        sessionId: this.sessionId,
        canonicalProjectRoot: this.canonicalProjectRoot,
        operation: 'use_mcp_tool',
        argsHash,
        summary: `Call MCP ${serverName}/${toolName}`,
        expiresAt: this.now() + this.approvals.defaultTtlMs,
      };
      this.approvals.register(req);
      const resp = await this.requestApproval(req);
      const consumed = this.approvals.consume(resp);
      if (!consumed.approved) {
        throw Object.assign(new Error('User denied MCP tool call.'), { code: 'ERR_PERMISSION_DENIED' });
      }
    }

    return this.mcp.callTool({ serverName, toolName, args, signal });
  }

  /**
   * Disposes host, process broker, and MCP connections cleanly.
   */
  async dispose() {
    this.#rejectPendingApprovals('ERR_CANCELLED', 'Runtime disposed.');
    await this.host.dispose();
    await this.mcp?.closeAll?.().catch(() => undefined);
  }
}
