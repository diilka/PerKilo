import { randomUUID } from 'node:crypto';
import { ApprovalRegistry, computeArgsHash, DEFAULT_APPROVAL_TTL_MS } from '@perkilo/protocol';
import { REMOTE_ERROR_CODES, RemoteError } from './errors.mjs';

/**
 * Manages remote operation approvals on top of `@perkilo/protocol`'s `ApprovalRegistry`.
 * Every approval is strictly bound to `(nodeId, connectionId, endpoint, canonicalProjectRoot, sessionId, operation, argsHash)`
 * and is invalidated on node change, project switch, disconnect, reconnect, or app close.
 */
export class RemoteApprovalManager {
  /**
   * @param {{ now?: () => number }} [options]
   */
  constructor(options = {}) {
    this.now = options.now ?? (() => Date.now());
    this.registry = new ApprovalRegistry({ now: this.now });
    /** @type {Map<string, { nodeId: string, connectionId: string, endpoint: string, sessionId: string, canonicalProjectRoot: string, operation: string, argsHash: string }>} */
    this.bindings = new Map();
  }

  /**
   * Registers a pending remote approval request.
   * @param {{
   *   approvalId?: string,
   *   nodeId: string,
   *   connectionId: string,
   *   endpoint: string,
   *   sessionId: string,
   *   canonicalProjectRoot: string,
   *   operation: string,
   *   args: unknown,
   *   argsSummary?: string,
   *   ttlMs?: number,
   * }} params
   */
  register(params) {
    const approvalId = params.approvalId || `appr_${randomUUID()}`;
    const ttlMs = params.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
    const argsHash = computeArgsHash(params.operation, {
      nodeId: params.nodeId,
      connectionId: params.connectionId,
      endpoint: params.endpoint,
      args: params.args ?? {},
    });

    const requestPayload = {
      approvalId,
      sessionId: params.sessionId,
      canonicalProjectRoot: params.canonicalProjectRoot,
      operation: params.operation,
      argsHash,
      argsSummary: params.argsSummary || params.operation,
      expiresAt: this.now() + ttlMs,
    };

    this.registry.register(requestPayload);
    this.bindings.set(approvalId, {
      nodeId: params.nodeId,
      connectionId: params.connectionId,
      endpoint: params.endpoint,
      sessionId: params.sessionId,
      canonicalProjectRoot: params.canonicalProjectRoot,
      operation: params.operation,
      argsHash,
    });

    return {
      ...requestPayload,
      nodeId: params.nodeId,
      connectionId: params.connectionId,
      endpoint: params.endpoint,
    };
  }

  /**
   * Consumes an approval, verifying exact nodeId, connectionId, endpoint, sessionId, project, operation, and args.
   * @param {{
   *   approvalId: string,
   *   nodeId: string,
   *   connectionId: string,
   *   endpoint: string,
   *   sessionId: string,
   *   canonicalProjectRoot: string,
   *   operation: string,
   *   args: unknown,
   *   decision: 'yes' | 'no' | 'message',
   *   message?: string,
   * }} params
   */
  consume(params) {
    const binding = this.bindings.get(params.approvalId);
    if (!binding) {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_APPROVAL_INVALID,
        `Unknown or invalidated remote approval "${params.approvalId}".`
      );
    }

    if (
      binding.nodeId !== params.nodeId ||
      binding.connectionId !== params.connectionId ||
      binding.endpoint !== params.endpoint
    ) {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_APPROVAL_INVALID,
        'Remote approval node/connection binding mismatch.'
      );
    }

    const argsHash = computeArgsHash(params.operation, {
      nodeId: params.nodeId,
      connectionId: params.connectionId,
      endpoint: params.endpoint,
      args: params.args ?? {},
    });

    try {
      const result = this.registry.consume({
        approvalId: params.approvalId,
        sessionId: params.sessionId,
        canonicalProjectRoot: params.canonicalProjectRoot,
        operation: params.operation,
        argsHash,
        decision: params.decision,
        message: params.message,
      });
      this.bindings.delete(params.approvalId);
      return result;
    } catch (err) {
      this.bindings.delete(params.approvalId);
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_APPROVAL_INVALID,
        err instanceof Error ? err.message : String(err),
        { cause: err }
      );
    }
  }

  /**
   * Invalidates all pending approvals bound to a specific connectionId.
   * @param {string} connectionId
   * @returns {number}
   */
  invalidateConnection(connectionId) {
    let removed = 0;
    for (const [id, b] of this.bindings.entries()) {
      if (b.connectionId === connectionId) {
        this.bindings.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * Invalidates all pending approvals bound to a specific nodeId.
   * @param {string} nodeId
   * @returns {number}
   */
  invalidateNode(nodeId) {
    let removed = 0;
    for (const [id, b] of this.bindings.entries()) {
      if (b.nodeId === nodeId) {
        this.bindings.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  /**
   * Invalidates all pending approvals for a specific canonicalProjectRoot.
   * @param {string} canonicalProjectRoot
   * @returns {number}
   */
  invalidateProject(canonicalProjectRoot) {
    let removed = 0;
    for (const [id, b] of this.bindings.entries()) {
      if (b.canonicalProjectRoot === canonicalProjectRoot) {
        this.bindings.delete(id);
        removed += 1;
      }
    }
    this.registry.invalidateProject(canonicalProjectRoot);
    return removed;
  }

  /**
   * Invalidates every pending remote approval.
   * @returns {number}
   */
  invalidateAll() {
    this.bindings.clear();
    return this.registry.invalidateAll();
  }

  get pendingCount() {
    return this.bindings.size;
  }
}
