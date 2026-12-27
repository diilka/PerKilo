import { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import {
  ProtocolSessionTracker,
  ProtocolValidationError,
  createSafeErrorPayload,
  validateEnvelope
} from '@perkilo/protocol';
import {
  CANCEL_TIMEOUT_MS,
  FORCE_KILL_GRACE_MS,
  HANDSHAKE_TIMEOUT_MS,
  PROTOCOL_VERSION,
  SHUTDOWN_GRACE_MS
} from './constants.mjs';

/**
 * @typedef {'stopped' | 'starting' | 'ready' | 'running' | 'crashed' | 'stopping'} WorkerStatus
 */

/**
 * Builds a minimal sanitized environment for the worker process.
 * @param {Record<string, string | undefined>} [extraEnv]
 * @returns {Record<string, string>}
 */
function buildWorkerEnv(extraEnv = {}) {
  /** @type {Record<string, string>} */
  const env = {};
  const allowKeys = ['PATH', 'HOME', 'USER', 'LOGNAME', 'TMPDIR', 'LANG', 'LC_ALL', 'NODE_ENV'];
  for (const key of allowKeys) {
    const val = process.env[key];
    if (typeof val === 'string' && val.length > 0) {
      env[key] = val;
    }
  }
  for (const [k, v] of Object.entries(extraEnv)) {
    if (typeof v === 'string') {
      env[k] = v;
    }
  }
  return env;
}

/**
 * Manages the Electron utilityProcess agent worker lifecycle, handshake, and protocol validation.
 */
export class WorkerManager extends EventEmitter {
  /**
   * @param {{
   *   workerPath: string,
   *   canonicalProjectRoot: string,
   *   forkProcess?: (modulePath: string, args: string[], options: Record<string, unknown>) => any,
   *   workerEnv?: Record<string, string | undefined>,
   *   handshakeTimeoutMs?: number,
   *   cancelTimeoutMs?: number,
   *   shutdownGraceMs?: number,
   *   forceKillGraceMs?: number
   * }} options
   */
  constructor(options) {
    super();
    this.workerPath = options.workerPath;
    this.canonicalProjectRoot = options.canonicalProjectRoot;
    this.forkProcess = options.forkProcess;
    this.workerEnv = options.workerEnv ?? {};
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? HANDSHAKE_TIMEOUT_MS;
    this.cancelTimeoutMs = options.cancelTimeoutMs ?? CANCEL_TIMEOUT_MS;
    this.shutdownGraceMs = options.shutdownGraceMs ?? SHUTDOWN_GRACE_MS;
    this.forceKillGraceMs = options.forceKillGraceMs ?? FORCE_KILL_GRACE_MS;

    /** @type {WorkerStatus} */
    this.status = 'stopped';
    this.sessionId = `sess-${randomUUID()}`;
    /** @type {number | null} */
    this.workerPid = null;
    /** @type {string | null} */
    this.activeRequestId = null;
    /** @type {string | null} */
    this.lastError = null;
    /** @type {any} */
    this.child = null;
    /** @type {ProtocolSessionTracker} */
    this.tracker = new ProtocolSessionTracker();
    /** @type {ReturnType<typeof setTimeout> | null} */
    this.handshakeTimer = null;
    /** @type {ReturnType<typeof setTimeout> | null} */
    this.cancelTimer = null;
    /** @type {boolean} */
    this.shuttingDown = false;
    /** @type {((value: void) => void) | null} */
    this.handshakeResolve = null;
    /** @type {((reason?: unknown) => void) | null} */
    this.handshakeReject = null;
    /** @type {string | null} */
    this.pendingHandshakeRequestId = null;
    /** @type {Promise<void> | null} */
    this.shutdownPromise = null;
    /** @type {((code: number) => void) | null} */
    this.exitWaiter = null;
    /** @type {Map<string, Record<string, unknown>>} */
    this.pendingApprovals = new Map();
  }

  /**
   * Returns a safe serializable snapshot for the renderer.
   */
  getState() {
    return {
      protocolVersion: PROTOCOL_VERSION,
      status: this.status,
      sessionId: this.sessionId,
      workerPid: this.workerPid,
      canonicalProjectRoot: this.canonicalProjectRoot,
      activeRequestId: this.activeRequestId,
      pendingApprovalsCount: this.pendingApprovals.size,
      lastError: this.lastError
    };
  }

  /**
   * Starts the worker process and completes the protocol handshake.
   * @returns {Promise<void>}
   */
  async start() {
    if (this.status === 'ready' || this.status === 'running') {
      return;
    }
    if (this.status === 'starting' && this.handshakeResolve) {
      throw new Error('Worker is already starting');
    }
    if (!this.forkProcess) {
      throw new Error('forkProcess implementation is required');
    }

    this.shuttingDown = false;
    this.lastError = null;
    this.activeRequestId = null;
    this.workerPid = null;
    this.tracker = new ProtocolSessionTracker();
    this.status = 'starting';
    this.#emitState();

    const child = this.forkProcess(this.workerPath, [], {
      serviceName: 'perkilo-agent-worker',
      stdio: 'pipe',
      env: buildWorkerEnv(this.workerEnv)
    });
    this.child = child;
    if (typeof child.pid === 'number') {
      this.workerPid = child.pid;
    }

    child.on('spawn', () => {
      if (typeof child.pid === 'number') {
        this.workerPid = child.pid;
      }
      this.#emitState();
    });

    child.on('message', (/** @type {unknown} */ rawMessage) => {
      this.#handleWorkerMessage(rawMessage);
    });

    child.on('exit', (/** @type {number} */ code) => {
      this.#handleWorkerExit(code);
    });

    const handshakeRequestId = `req-hs-${randomUUID()}`;
    this.pendingHandshakeRequestId = handshakeRequestId;

    return new Promise((resolve, reject) => {
      this.handshakeResolve = resolve;
      this.handshakeReject = reject;

      this.handshakeTimer = setTimeout(() => {
        this.#failHandshake('Worker handshake timed out', handshakeRequestId);
      }, this.handshakeTimeoutMs);

      try {
        const initEnvelope = validateEnvelope({
          version: PROTOCOL_VERSION,
          requestId: handshakeRequestId,
          sessionId: this.sessionId,
          type: 'handshake.init',
          payload: {
            protocolVersion: PROTOCOL_VERSION,
            canonicalProjectRoot: this.canonicalProjectRoot
          }
        });
        this.tracker.process(initEnvelope);
        this.#postToWorker(initEnvelope);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        this.#failHandshake(`Handshake init failed: ${msg}`, handshakeRequestId);
      }
    });
  }

  /**
   * Starts a run on the worker after protocol validation.
   * @param {{
   *   prompt: string,
   *   mode?: 'code' | 'architect' | 'ask' | 'debug' | 'orchestrator' | 'review',
   *   permissionMode?: 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions',
   *   fullAuto?: boolean,
   *   autoApprove?: Record<string, boolean>
   * }} params
   * @returns {string} requestId
   */
  startRun(params) {
    if (this.status !== 'ready') {
      throw new Error(`Cannot start run when worker status is "${this.status}"`);
    }
    if (this.activeRequestId !== null) {
      throw new Error(`Another run is already active: ${this.activeRequestId}`);
    }

    const aa = params.autoApprove ?? {};
    const requestId = `req-run-${randomUUID()}`;
    const envelope = validateEnvelope({
      version: PROTOCOL_VERSION,
      requestId,
      sessionId: this.sessionId,
      type: 'run.start',
      payload: {
        canonicalProjectRoot: this.canonicalProjectRoot,
        prompt: params.prompt,
        mode: params.mode ?? 'code',
        permissionMode: params.permissionMode ?? 'default',
        autoApprove: {
          enabled: Boolean(aa.enabled),
          read: Boolean(aa.read),
          readOutsideWorkspace: Boolean(aa.readOutsideWorkspace),
          write: Boolean(aa.write),
          execute: Boolean(aa.execute),
          modeSwitch: Boolean(aa.modeSwitch),
          subtasks: Boolean(aa.subtasks),
          todo: Boolean(aa.todo),
          retry: Boolean(aa.retry),
          mcp: Boolean(aa.mcp),
          web: Boolean(aa.web)
        },
        fullAuto: Boolean(params.fullAuto),
        selection: {
          baseModelId: 'turbo',
          thinking: false,
          webSearch: false
        },
        attachments: []
      }
    });

    this.tracker.process(envelope);
    this.activeRequestId = requestId;
    this.status = 'running';
    this.#postToWorker(envelope);
    this.#emitState();
    return requestId;
  }

  /**
   * Requests cancellation of an active run. Idempotent per protocol.
   * @param {string} requestId
   * @param {string} [reason]
   * @returns {{ accepted: boolean, idempotent: boolean }}
   */
  cancelRun(requestId, reason = 'User requested cancel') {
    if (!this.child || (this.status !== 'running' && this.status !== 'ready')) {
      return { accepted: false, idempotent: true };
    }

    const envelope = validateEnvelope({
      version: PROTOCOL_VERSION,
      requestId,
      sessionId: this.sessionId,
      type: 'run.cancel',
      payload: { reason }
    });

    const result = this.tracker.process(envelope);
    this.#postToWorker(envelope);

    if (!this.cancelTimer && this.activeRequestId === requestId) {
      this.cancelTimer = setTimeout(() => {
        this.#handleCancelTimeout(requestId);
      }, this.cancelTimeoutMs);
    }

    return { accepted: true, idempotent: result.idempotent };
  }

  /**
   * Gracefully shuts down the worker, falling back to SIGTERM and SIGKILL.
   * @param {'app_exit' | 'window_close' | 'project_switch' | 'restart'} [reason]
   * @returns {Promise<void>}
   */
  async shutdown(reason = 'app_exit') {
    if (this.shutdownPromise) {
      return this.shutdownPromise;
    }
    if (!this.child || this.status === 'stopped') {
      this.status = 'stopped';
      this.workerPid = null;
      this.#emitState();
      return;
    }

    this.shutdownPromise = this.#performShutdown(reason).finally(() => {
      this.shutdownPromise = null;
    });
    return this.shutdownPromise;
  }

  /**
   * Validates and forwards a one-time approval response to the worker.
   * Rejects stale, expired, mismatched, or already-used approvals.
   * @param {{
   *   approvalId: string,
   *   sessionId?: string,
   *   canonicalProjectRoot?: string,
   *   operation: string,
   *   argsHash: string,
   *   decision: 'yes' | 'no' | 'message',
   *   message?: string
   * }} input
   */
  submitApprovalResponse(input) {
    if (!this.child || this.status !== 'running' || !this.activeRequestId) {
      throw new ProtocolValidationError('ERR_INVALID_APPROVAL', 'No active run for approval response.');
    }
    const pending = this.pendingApprovals.get(input.approvalId);
    if (!pending) {
      throw new ProtocolValidationError('ERR_APPROVAL_ALREADY_USED', 'Approval request is missing, stale, or already resolved.');
    }
    if (pending.sessionId !== this.sessionId || pending.canonicalProjectRoot !== this.canonicalProjectRoot) {
      this.pendingApprovals.delete(input.approvalId);
      throw new ProtocolValidationError('ERR_PROJECT_CHANGED', 'Approval belongs to a previous project or session.');
    }
    if (input.sessionId && input.sessionId !== pending.sessionId) {
      throw new ProtocolValidationError('ERR_INVALID_APPROVAL', 'Approval sessionId mismatch.');
    }
    if (input.canonicalProjectRoot && input.canonicalProjectRoot !== pending.canonicalProjectRoot) {
      throw new ProtocolValidationError('ERR_PROJECT_CHANGED', 'Approval canonicalProjectRoot mismatch.');
    }
    if (typeof pending.expiresAt === 'number' && Date.now() > pending.expiresAt) {
      this.pendingApprovals.delete(input.approvalId);
      throw new ProtocolValidationError('ERR_APPROVAL_EXPIRED', 'Approval request has expired.');
    }
    if (input.operation !== pending.operation || input.argsHash !== pending.argsHash) {
      throw new ProtocolValidationError('ERR_APPROVAL_MISMATCH', 'Approval operation or argsHash mismatch.');
    }

    const envelope = validateEnvelope({
      version: PROTOCOL_VERSION,
      requestId: String(pending.requestId ?? this.activeRequestId),
      sessionId: this.sessionId,
      type: 'approval.response',
      payload: {
        approvalId: input.approvalId,
        sessionId: this.sessionId,
        canonicalProjectRoot: this.canonicalProjectRoot,
        operation: input.operation,
        argsHash: input.argsHash,
        decision: input.decision,
        ...(input.decision === 'message' && typeof input.message === 'string' ? { message: input.message } : {})
      }
    });

    this.pendingApprovals.delete(input.approvalId);
    this.tracker.process(envelope);
    this.#postToWorker(envelope);
    this.#emitState();
    return { accepted: true, approvalId: input.approvalId };
  }

  /**
   * Switches canonical project root, invalidating pending approvals and restarting the worker.
   * @param {string} nextProjectRoot
   * @returns {Promise<void>}
   */
  async switchProject(nextProjectRoot) {
    if (typeof nextProjectRoot !== 'string' || nextProjectRoot.trim().length === 0) {
      throw new Error('Project root path must be a non-empty string');
    }
    const canonical = realpathSync(nextProjectRoot.trim());
    const st = statSync(canonical);
    if (!st.isDirectory()) {
      throw new Error('Project root must be an existing directory');
    }

    this.#invalidatePendingApprovals('project_switch');
    await this.shutdown('project_switch');
    this.canonicalProjectRoot = canonical;
    this.sessionId = `sess-${randomUUID()}`;
    await this.start();
  }

  /**
   * Restarts the worker after a crash or stop (never replays interrupted runs).
   * @returns {Promise<void>}
   */
  async restart() {
    this.#invalidatePendingApprovals('restart');
    await this.shutdown('restart');
    this.sessionId = `sess-${randomUUID()}`;
    await this.start();
  }

  /**
   * @param {'app_exit' | 'window_close' | 'project_switch' | 'restart'} reason
   */
  async #performShutdown(reason) {
    this.shuttingDown = true;
    this.status = 'stopping';
    this.#clearTimers();
    this.#emitState();

    const child = this.child;
    const pid = this.workerPid;
    if (!child) {
      this.status = 'stopped';
      this.#emitState();
      return;
    }

    const exitPromise = new Promise((resolve) => {
      this.exitWaiter = () => resolve(undefined);
    });

    try {
      if (this.activeRequestId) {
        const cancelEnv = validateEnvelope({
          version: PROTOCOL_VERSION,
          requestId: this.activeRequestId,
          sessionId: this.sessionId,
          type: 'run.cancel',
          payload: { reason: `Shutdown: ${reason}` }
        });
        this.tracker.process(cancelEnv);
        this.#postToWorker(cancelEnv);
      }

      const shutdownEnv = validateEnvelope({
        version: PROTOCOL_VERSION,
        requestId: `req-sd-${randomUUID()}`,
        sessionId: this.sessionId,
        type: 'worker.shutdown',
        payload: { reason }
      });
      this.tracker.process(shutdownEnv);
      this.#postToWorker(shutdownEnv);
    } catch {
      // If posting fails, proceed straight to kill escalation.
    }

    const exitedGracefully = await this.#waitWithTimeout(exitPromise, this.shutdownGraceMs);
    if (!exitedGracefully && this.child) {
      try {
        child.kill();
      } catch {
        // Ignore if already exited.
      }
      const exitedAfterTerm = await this.#waitWithTimeout(exitPromise, this.forceKillGraceMs);
      if (!exitedAfterTerm && typeof pid === 'number') {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // Process already dead.
        }
        await this.#waitWithTimeout(exitPromise, 500);
      }
    }

    this.child = null;
    this.workerPid = null;
    this.activeRequestId = null;
    this.status = 'stopped';
    this.exitWaiter = null;
    this.#emitState();
  }

  /**
   * @param {Promise<unknown>} promise
   * @param {number} timeoutMs
   * @returns {Promise<boolean>}
   */
  #waitWithTimeout(promise, timeoutMs) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(false);
        }
      }, timeoutMs);
      promise.then(() => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(true);
        }
      });
    });
  }

  /**
   * @param {unknown} rawMessage
   */
  #handleWorkerMessage(rawMessage) {
    let processed;
    try {
      processed = this.tracker.process(rawMessage);
    } catch (err) {
      const code = err instanceof ProtocolValidationError ? err.code : 'ERR_MALFORMED_MESSAGE';
      const safeError = createSafeErrorPayload({
        code,
        message: err instanceof Error ? err.message : 'Invalid message from worker',
        retriable: false,
        requestId: this.activeRequestId ?? this.pendingHandshakeRequestId ?? 'unknown'
      });
      this.lastError = safeError.message;
      this.emit('protocol-error', safeError);
      if (this.status === 'starting') {
        this.#failHandshake(safeError.message, safeError.requestId);
      }
      return;
    }

    const { envelope } = processed;

    if (envelope.type === 'handshake.ack') {
      const payload = /** @type {{ protocolVersion: string, workerPid: number }} */ (envelope.payload);
      if (payload.protocolVersion !== PROTOCOL_VERSION) {
        this.#failHandshake('Incompatible protocol version from worker', envelope.requestId);
        return;
      }
      if (this.handshakeTimer) {
        clearTimeout(this.handshakeTimer);
        this.handshakeTimer = null;
      }
      this.workerPid = payload.workerPid;
      this.status = 'ready';
      this.pendingHandshakeRequestId = null;
      const resolve = this.handshakeResolve;
      this.handshakeResolve = null;
      this.handshakeReject = null;
      this.#emitState();
      resolve?.();
      return;
    }

    if (envelope.type === 'stream.event') {
      this.emit('protocol-event', envelope);
      return;
    }

    if (envelope.type === 'approval.request') {
      const payload = /** @type {Record<string, unknown>} */ (envelope.payload);
      const approvalId = String(payload.approvalId);
      this.pendingApprovals.set(approvalId, {
        ...payload,
        requestId: envelope.requestId
      });
      this.emit('protocol-event', envelope);
      this.#emitState();
      return;
    }

    if (envelope.type === 'run.terminal') {
      if (this.cancelTimer) {
        clearTimeout(this.cancelTimer);
        this.cancelTimer = null;
      }
      if (this.activeRequestId === envelope.requestId) {
        this.activeRequestId = null;
      }
      this.#invalidatePendingApprovals('run_terminal');
      if (!this.shuttingDown && this.status === 'running') {
        this.status = 'ready';
      }
      this.emit('protocol-event', envelope);
      this.#emitState();
      return;
    }

    if (envelope.type === 'error') {
      const payload = /** @type {{ message: string }} */ (envelope.payload);
      this.lastError = payload.message;
      this.emit('protocol-event', envelope);
      this.#emitState();
    }
  }

  /**
   * @param {string} reason
   * @param {string} requestId
   */
  #failHandshake(reason, requestId) {
    this.#clearTimers();
    const safeError = createSafeErrorPayload({
      code: 'ERR_WORKER_HANDSHAKE_FAILED',
      message: reason,
      retriable: true,
      requestId
    });
    this.lastError = safeError.message;
    this.status = 'crashed';
    const reject = this.handshakeReject;
    this.handshakeResolve = null;
    this.handshakeReject = null;

    if (this.child) {
      try {
        this.child.kill();
      } catch {
        // Ignore.
      }
      if (typeof this.workerPid === 'number') {
        try {
          process.kill(this.workerPid, 'SIGKILL');
        } catch {
          // Ignore.
        }
      }
    }

    this.child = null;
    this.workerPid = null;
    this.#emitState();
    reject?.(new ProtocolValidationError('ERR_WORKER_HANDSHAKE_FAILED', safeError.message));
  }

  /**
   * @param {string} requestId
   */
  #handleCancelTimeout(requestId) {
    this.cancelTimer = null;
    if (this.activeRequestId !== requestId) return;

    const pid = this.workerPid;
    try {
      this.child?.kill();
    } catch {
      // Ignore.
    }
    if (typeof pid === 'number') {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Ignore.
      }
    }
  }

  /**
   * @param {number} code
   */
  #handleWorkerExit(code) {
    this.#clearTimers();
    if (this.exitWaiter) {
      const waiter = this.exitWaiter;
      this.exitWaiter = null;
      waiter(code);
    }

    if (this.shuttingDown) {
      this.child = null;
      this.workerPid = null;
      this.activeRequestId = null;
      this.status = 'stopped';
      this.#emitState();
      return;
    }

    if (this.status === 'starting') {
      this.#failHandshake(
        `Worker exited before handshake completed (code ${code})`,
        this.pendingHandshakeRequestId ?? 'unknown'
      );
      return;
    }

    const crashedRequestId = this.activeRequestId;
    this.child = null;
    this.workerPid = null;
    this.activeRequestId = null;
    this.#invalidatePendingApprovals('worker_crashed');
    this.status = 'crashed';
    this.lastError = `Worker exited unexpectedly (code ${code}). Outcome not confirmed; automatic replay disabled.`;

    if (crashedRequestId) {
      const terminalEnvelope = validateEnvelope({
        version: PROTOCOL_VERSION,
        requestId: crashedRequestId,
        sessionId: this.sessionId,
        type: 'run.terminal',
        payload: {
          outcome: 'failed',
          error: createSafeErrorPayload({
            code: 'ERR_WORKER_CRASHED',
            message: 'Agent worker crashed; incomplete actions were not replayed.',
            retriable: false,
            requestId: crashedRequestId
          })
        }
      });
      try {
        this.tracker.process(terminalEnvelope);
      } catch {
        // Tracker already has terminal state if race occurred.
      }
      this.emit('protocol-event', terminalEnvelope);
    }

    this.emit('worker-crashed', { code, requestId: crashedRequestId });
    this.#emitState();
  }

  /**
   * @param {unknown} envelope
   */
  #postToWorker(envelope) {
    if (!this.child) {
      throw new Error('Worker process is not running');
    }
    this.child.postMessage(envelope);
  }

  #clearTimers() {
    if (this.handshakeTimer) {
      clearTimeout(this.handshakeTimer);
      this.handshakeTimer = null;
    }
    if (this.cancelTimer) {
      clearTimeout(this.cancelTimer);
      this.cancelTimer = null;
    }
  }

  /**
   * @param {string} reason
   */
  #invalidatePendingApprovals(reason) {
    if (this.pendingApprovals.size === 0) return;
    const invalidatedIds = [...this.pendingApprovals.keys()];
    this.pendingApprovals.clear();
    this.emit('approvals-invalidated', { reason, approvalIds: invalidatedIds });
  }

  #emitState() {
    this.emit('state-change', this.getState());
  }
}
