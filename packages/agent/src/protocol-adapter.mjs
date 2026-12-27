import {
  PROTOCOL_VERSION,
  ProtocolSessionTracker,
  ProtocolValidationError,
  createSafeErrorPayload,
  validateEnvelope,
} from '@perkilo/protocol';
import { mapProviderError } from './provider-errors.mjs';

/**
 * Connects an AgentSessionRuntime to `@perkilo/protocol` envelopes for WorkerManager / utilityProcess transport.
 * Handles `handshake.init`, `run.start`, `run.cancel`, `approval.response`, and `worker.shutdown`,
 * emitting validated `handshake.ack`, `stream.event`, `approval.request`, `run.terminal`, and `error`.
 */
export class AgentProtocolAdapter {
  /**
   * @param {{
   *   runtimeFactory: (initPayload: { canonicalProjectRoot: string, additionalDirectories?: string[] }, sessionId: string, emit: {
   *     onStreamEvent: (event: any) => void,
   *     onApprovalRequest: (req: any) => void,
   *   }) => import('./session-runtime.mjs').AgentSessionRuntime,
   *   postEnvelope: (envelope: import('@perkilo/protocol').Envelope) => void,
   *   capabilities?: string[],
   * }} options
   */
  constructor(options) {
    this.runtimeFactory = options.runtimeFactory;
    this.postEnvelope = options.postEnvelope;
    this.capabilities = options.capabilities ?? ['core.run', 'core.cancel', 'core.approval'];
    this.tracker = new ProtocolSessionTracker();
    /** @type {import('./session-runtime.mjs').AgentSessionRuntime | null} */
    this.runtime = null;
    this.sessionId = 'sess-unknown';
    /** @type {string | null} */
    this.activeRequestId = null;
  }

  /**
   * @param {string} requestId
   * @param {import('@perkilo/protocol').MessageType} type
   * @param {unknown} payload
   */
  #send(requestId, type, payload) {
    const envelope = validateEnvelope({
      version: PROTOCOL_VERSION,
      requestId,
      sessionId: this.sessionId,
      type,
      payload,
    });
    this.tracker.process(envelope);
    this.postEnvelope(envelope);
  }

  /**
   * Handles an incoming raw protocol envelope from WorkerManager / main process.
   * @param {unknown} rawMessage
   */
  async handleMessage(rawMessage) {
    let processed;
    try {
      processed = this.tracker.process(rawMessage);
    } catch (err) {
      const code = err instanceof ProtocolValidationError ? err.code : 'ERR_MALFORMED_MESSAGE';
      const fallbackReqId =
        rawMessage && typeof rawMessage === 'object' && typeof /** @type {any} */ (rawMessage).requestId === 'string'
          ? /** @type {any} */ (rawMessage).requestId
          : 'unknown';
      this.#send(
        fallbackReqId,
        'error',
        createSafeErrorPayload({
          code,
          message: err instanceof Error ? err.message : 'Invalid protocol message',
          retriable: false,
          requestId: fallbackReqId,
        })
      );
      return;
    }

    const { envelope, idempotent } = processed;
    if (envelope.type === 'handshake.init') {
      this.sessionId = envelope.sessionId;
      const payload = /** @type {{ canonicalProjectRoot: string, additionalDirectories?: string[] }} */ (envelope.payload);
      this.runtime = this.runtimeFactory(payload, this.sessionId, {
        onStreamEvent: (ev) => {
          this.#send(ev.requestId, 'stream.event', {
            seq: ev.seq,
            kind: ev.kind,
            ...(ev.text !== undefined ? { text: ev.text } : {}),
            ...(ev.delta !== undefined ? { delta: ev.delta } : {}),
            ...(ev.partial !== undefined ? { partial: ev.partial } : {}),
            ...(ev.data !== undefined ? { data: ev.data } : {}),
          });
        },
        onApprovalRequest: (req) => {
          const reqId = this.activeRequestId ?? envelope.requestId;
          this.#send(reqId, 'approval.request', req);
        },
      });
      this.#send(envelope.requestId, 'handshake.ack', {
        protocolVersion: PROTOCOL_VERSION,
        workerPid: process.pid,
        capabilities: this.capabilities,
      });
      return;
    }

    if (!this.runtime) {
      this.#send(
        envelope.requestId,
        'error',
        createSafeErrorPayload({
          code: 'ERR_INVALID_TRANSITION',
          message: 'Received message before handshake.init',
          retriable: false,
          requestId: envelope.requestId,
        })
      );
      return;
    }

    if (envelope.type === 'run.start') {
      const payload = /** @type {any} */ (envelope.payload);
      this.activeRequestId = envelope.requestId;
      void this.runtime
        .run({
          requestId: envelope.requestId,
          prompt: payload.prompt,
          mode: payload.mode,
          permissionMode: payload.permissionMode,
          autoApprove: payload.autoApprove,
          fullAuto: payload.fullAuto,
          selection: payload.selection,
        })
        .then((terminal) => {
          if (this.activeRequestId === envelope.requestId) {
            this.activeRequestId = null;
          }
          this.#send(envelope.requestId, 'run.terminal', {
            outcome: terminal.outcome,
            ...(terminal.summary ? { summary: terminal.summary } : {}),
            ...(terminal.error ? { error: terminal.error } : {}),
          });
        })
        .catch((err) => {
          if (this.activeRequestId === envelope.requestId) {
            this.activeRequestId = null;
          }
          this.#send(envelope.requestId, 'run.terminal', {
            outcome: 'failed',
            error: mapProviderError(err, envelope.requestId),
          });
        });
      return;
    }

    if (envelope.type === 'run.cancel') {
      if (!idempotent || this.activeRequestId === envelope.requestId) {
        const payload = /** @type {{ reason?: string }} */ (envelope.payload);
        await this.runtime.cancelRun(envelope.requestId, payload.reason);
      }
      return;
    }

    if (envelope.type === 'approval.response') {
      this.runtime.submitApprovalResponse(/** @type {Record<string, unknown>} */ (envelope.payload));
      return;
    }

    if (envelope.type === 'worker.shutdown') {
      if (this.activeRequestId) {
        await this.runtime.cancelRun(this.activeRequestId, 'Worker shutdown');
      }
      await this.runtime.dispose();
    }
  }
}
