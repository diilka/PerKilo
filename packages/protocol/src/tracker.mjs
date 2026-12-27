import { DEFAULT_APPROVAL_TTL_MS, ERROR_CODES } from './constants.mjs';
import { ProtocolValidationError, validateEnvelope } from './schemas.mjs';

export class ApprovalRegistry {
  constructor({ now = () => Date.now() } = {}) {
    this.now = now;
    this.pending = new Map();
    this.consumed = new Set();
  }

  register(requestPayload) {
    if (this.pending.has(requestPayload.approvalId) || this.consumed.has(requestPayload.approvalId)) {
      throw new ProtocolValidationError(
        ERROR_CODES.ERR_DUPLICATE_MESSAGE,
        `Duplicate approvalId "${requestPayload.approvalId}"`,
      );
    }
    this.pending.set(requestPayload.approvalId, { ...requestPayload });
  }

  consume(responsePayload) {
    if (this.consumed.has(responsePayload.approvalId)) {
      throw new ProtocolValidationError(
        ERROR_CODES.ERR_APPROVAL_ALREADY_USED,
        `Approval "${responsePayload.approvalId}" was already consumed`,
      );
    }
    const pending = this.pending.get(responsePayload.approvalId);
    if (!pending) {
      throw new ProtocolValidationError(
        ERROR_CODES.ERR_INVALID_APPROVAL,
        `Unknown or invalidated approval "${responsePayload.approvalId}"`,
      );
    }
    if (this.now() > pending.expiresAt) {
      this.pending.delete(pending.approvalId);
      throw new ProtocolValidationError(
        ERROR_CODES.ERR_APPROVAL_EXPIRED,
        `Approval "${responsePayload.approvalId}" expired`,
      );
    }
    if (pending.sessionId !== responsePayload.sessionId) {
      throw new ProtocolValidationError(
        ERROR_CODES.ERR_APPROVAL_MISMATCH,
        'Approval sessionId mismatch',
      );
    }
    if (pending.canonicalProjectRoot !== responsePayload.canonicalProjectRoot) {
      throw new ProtocolValidationError(
        ERROR_CODES.ERR_PROJECT_CHANGED,
        'Approval canonicalProjectRoot mismatch',
      );
    }
    if (pending.operation !== responsePayload.operation) {
      throw new ProtocolValidationError(
        ERROR_CODES.ERR_APPROVAL_MISMATCH,
        'Approval operation mismatch',
      );
    }
    if (pending.argsHash !== responsePayload.argsHash) {
      throw new ProtocolValidationError(
        ERROR_CODES.ERR_APPROVAL_MISMATCH,
        'Approval argsHash mismatch (arguments changed after preview)',
      );
    }

    this.pending.delete(pending.approvalId);
    this.consumed.add(pending.approvalId);
    return {
      approved: responsePayload.decision === 'yes',
      decision: responsePayload.decision,
      message: responsePayload.message,
      request: pending,
    };
  }

  invalidateProject(canonicalProjectRoot) {
    let removed = 0;
    for (const [id, item] of this.pending.entries()) {
      if (item.canonicalProjectRoot === canonicalProjectRoot) {
        this.pending.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  invalidateAll() {
    const count = this.pending.size;
    this.pending.clear();
    return count;
  }

  get defaultTtlMs() {
    return DEFAULT_APPROVAL_TTL_MS;
  }
}

export class ProtocolSessionTracker {
  constructor({ now = () => Date.now() } = {}) {
    this.approvals = new ApprovalRegistry({ now });
    this.runs = new Map();
    this.activeProjectRoot = null;
    this.handshakeCompleted = false;
  }

  process(rawEnvelope) {
    const env = validateEnvelope(rawEnvelope);
    const { type, requestId, sessionId, payload } = env;

    if (type === 'handshake.init') {
      this.activeProjectRoot = payload.canonicalProjectRoot;
      this.handshakeCompleted = false;
      return { envelope: env, idempotent: false };
    }

    if (type === 'handshake.ack') {
      this.handshakeCompleted = true;
      return { envelope: env, idempotent: false };
    }

    if (type === 'run.start') {
      if (this.runs.has(requestId)) {
        throw new ProtocolValidationError(
          ERROR_CODES.ERR_DUPLICATE_MESSAGE,
          `Duplicate run.start for requestId "${requestId}"`,
        );
      }
      if (this.activeProjectRoot && payload.canonicalProjectRoot !== this.activeProjectRoot) {
        throw new ProtocolValidationError(
          ERROR_CODES.ERR_PROJECT_CHANGED,
          'run.start canonicalProjectRoot does not match active project root',
        );
      }
      this.runs.set(requestId, {
        sessionId,
        lastSeq: 0,
        cancelRequested: false,
        terminalOutcome: null,
      });
      return { envelope: env, idempotent: false };
    }

    if (type === 'run.cancel') {
      const state = this.runs.get(requestId);
      if (!state) {
        throw new ProtocolValidationError(
          ERROR_CODES.ERR_INVALID_TRANSITION,
          `Cannot cancel unknown requestId "${requestId}"`,
        );
      }
      const alreadyRequested = state.cancelRequested || state.terminalOutcome !== null;
      state.cancelRequested = true;
      return { envelope: env, idempotent: alreadyRequested };
    }

    if (type === 'stream.event') {
      const state = this.runs.get(requestId);
      if (!state) {
        throw new ProtocolValidationError(
          ERROR_CODES.ERR_INVALID_TRANSITION,
          `Stream event for unknown requestId "${requestId}"`,
        );
      }
      if (state.terminalOutcome !== null) {
        throw new ProtocolValidationError(
          ERROR_CODES.ERR_INVALID_TRANSITION,
          `Stream event received after terminal outcome "${state.terminalOutcome}"`,
        );
      }
      const expectedSeq = state.lastSeq + 1;
      if (payload.seq !== expectedSeq) {
        throw new ProtocolValidationError(
          ERROR_CODES.ERR_REORDERED_STREAM,
          `Expected stream seq ${expectedSeq}, got ${payload.seq}`,
        );
      }
      state.lastSeq = payload.seq;
      return { envelope: env, idempotent: false };
    }

    if (type === 'run.terminal') {
      const state = this.runs.get(requestId);
      if (!state) {
        throw new ProtocolValidationError(
          ERROR_CODES.ERR_INVALID_TRANSITION,
          `Terminal outcome for unknown requestId "${requestId}"`,
        );
      }
      if (state.terminalOutcome !== null) {
        throw new ProtocolValidationError(
          ERROR_CODES.ERR_DUPLICATE_MESSAGE,
          `Duplicate terminal outcome for requestId "${requestId}" (already "${state.terminalOutcome}")`,
        );
      }
      state.terminalOutcome = payload.outcome;
      return { envelope: env, idempotent: false };
    }

    if (type === 'approval.request') {
      this.approvals.register(payload);
      return { envelope: env, idempotent: false };
    }

    if (type === 'approval.response') {
      const result = this.approvals.consume(payload);
      return { envelope: env, idempotent: false, approvalResult: result };
    }

    return { envelope: env, idempotent: false };
  }

  switchProject(newCanonicalRoot) {
    const previous = this.activeProjectRoot;
    this.activeProjectRoot = newCanonicalRoot;
    if (previous && previous !== newCanonicalRoot) {
      return this.approvals.invalidateProject(previous);
    }
    return 0;
  }
}
