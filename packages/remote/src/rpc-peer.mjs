import { REMOTE_ERROR_CODES, RemoteError, RemoteSecurityViolationError } from './errors.mjs';
import { assertNoSessionSecretsOnWire, DEFAULT_MAX_REMOTE_MESSAGE_BYTES } from './validation.mjs';

/**
 * Bidirectional JSON-RPC 2.0 channel with strict secret boundary checks,
 * request timeouts, and late/duplicate response deduplication.
 * Adapted from PerplexiCode-Kilo `src/core/remoteCore.ts` (`BidirectionalRpcPeer`).
 */
export class BidirectionalRpcPeer {
  /**
   * @param {(jsonText: string) => void} sendRaw
   * @param {() => void} closeTransport
   * @param {(method: string, params: unknown) => Promise<unknown>} onRequest
   * @param {(method: string, params: unknown) => void} [onNotification]
   * @param {{
   *   maxMessageBytes?: number,
   *   onLateOrDuplicateResponse?: (id: number | string) => void,
   * }} [options]
   */
  constructor(sendRaw, closeTransport, onRequest, onNotification, options = {}) {
    this.sendRaw = sendRaw;
    this.closeTransport = closeTransport;
    this.onRequest = onRequest;
    this.onNotification = onNotification;
    this.maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_REMOTE_MESSAGE_BYTES;
    this.onLateOrDuplicateResponse = options.onLateOrDuplicateResponse;

    this.nextId = 1;
    /** @type {Map<number | string, { resolve: (res: any) => void, reject: (err: Error) => void, timer?: ReturnType<typeof setTimeout>, method: string }>} */
    this.pending = new Map();
    /** @type {Set<number | string>} */
    this.completedIds = new Set();
    this.closed = false;
    this.lateOrDuplicateResponses = 0;
  }

  /**
   * @template T
   * @param {string} method
   * @param {unknown} [params]
   * @param {{ timeoutMs?: number, onSent?: () => void }} [callOptions]
   * @returns {Promise<T>}
   */
  call(method, params, callOptions = {}) {
    if (this.closed) {
      return Promise.reject(
        new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_DISCONNECTED, `Remote core connection is closed (calling ${method}).`)
      );
    }
    if (method !== 'auth') {
      assertNoSessionSecretsOnWire(params, `${method}.params`);
    }
    const id = this.nextId++;
    const msg = { jsonrpc: '2.0', id, method, params };
    const serialized = JSON.stringify(msg);
    if (Buffer.byteLength(serialized, 'utf8') > this.maxMessageBytes) {
      return Promise.reject(
        new RemoteError(
          REMOTE_ERROR_CODES.ERR_REMOTE_MESSAGE_TOO_LARGE,
          `RPC request "${method}" exceeds max message size.`
        )
      );
    }

    return new Promise((resolve, reject) => {
      /** @type {ReturnType<typeof setTimeout> | undefined} */
      let timer;
      if (typeof callOptions.timeoutMs === 'number' && callOptions.timeoutMs > 0) {
        timer = setTimeout(() => {
          const entry = this.pending.get(id);
          if (!entry) return;
          this.pending.delete(id);
          this.#recordCompletedId(id);
          entry.reject(
            new RemoteError(
              REMOTE_ERROR_CODES.ERR_REMOTE_TIMEOUT,
              `Remote RPC "${method}" timed out after ${callOptions.timeoutMs}ms.`,
              { retriable: false }
            )
          );
        }, callOptions.timeoutMs);
        timer.unref?.();
      }

      this.pending.set(id, { resolve, reject, timer, method });
      try {
        this.sendRaw(serialized);
        callOptions.onSent?.();
      } catch (err) {
        if (timer) clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  /**
   * @param {string} method
   * @param {unknown} [params]
   */
  notify(method, params) {
    if (this.closed) return;
    assertNoSessionSecretsOnWire(params, `${method}.params`);
    const msg = { jsonrpc: '2.0', method, params };
    try {
      this.sendRaw(JSON.stringify(msg));
    } catch {
      // ignore transport write error on notification
    }
  }

  /**
   * @param {number | string} id
   */
  #recordCompletedId(id) {
    this.completedIds.add(id);
    if (this.completedIds.size > 2000) {
      const oldest = this.completedIds.values().next().value;
      if (oldest !== undefined) {
        this.completedIds.delete(oldest);
      }
    }
  }

  /**
   * @param {string} rawText
   */
  async handleIncomingText(rawText) {
    if (Buffer.byteLength(rawText, 'utf8') > this.maxMessageBytes) {
      this.close();
      return;
    }
    /** @type {any} */
    let msg;
    try {
      msg = JSON.parse(rawText);
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return;
    if (msg.jsonrpc !== '2.0') return;

    // Notification
    if (msg.id === undefined && typeof msg.method === 'string') {
      assertNoSessionSecretsOnWire(msg.params, `${msg.method}.params`);
      this.onNotification?.(msg.method, msg.params);
      return;
    }

    // Request
    if (msg.id !== undefined && typeof msg.method === 'string') {
      const reqId = msg.id;
      try {
        if (msg.method !== 'auth') {
          assertNoSessionSecretsOnWire(msg.params, `${msg.method}.params`);
        }
        const result = await this.onRequest(msg.method, msg.params);
        assertNoSessionSecretsOnWire(result, `${msg.method}.result`);
        if (!this.closed) {
          this.sendRaw(JSON.stringify({ jsonrpc: '2.0', id: reqId, result: result ?? null }));
        }
      } catch (err) {
        const errorMessage = err instanceof Error ? err.message : String(err);
        const code = err instanceof RemoteSecurityViolationError ? -32001 : -32000;
        if (!this.closed) {
          this.sendRaw(
            JSON.stringify({
              jsonrpc: '2.0',
              id: reqId,
              error: { code, message: errorMessage },
            })
          );
        }
      }
      return;
    }

    // Response
    if (msg.id !== undefined) {
      const waiter = this.pending.get(msg.id);
      if (!waiter) {
        // Late response after timeout/disconnect or duplicate response for an already-settled ID
        this.lateOrDuplicateResponses += 1;
        this.onLateOrDuplicateResponse?.(msg.id);
        return;
      }
      this.pending.delete(msg.id);
      if (waiter.timer) clearTimeout(waiter.timer);
      this.#recordCompletedId(msg.id);

      if (msg.error) {
        waiter.reject(
          new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_RPC, msg.error.message || 'Remote core RPC error')
        );
      } else {
        try {
          assertNoSessionSecretsOnWire(msg.result, 'rpc.result');
          waiter.resolve(msg.result);
        } catch (secErr) {
          waiter.reject(secErr instanceof Error ? secErr : new Error(String(secErr)));
        }
      }
    }
  }

  handleTransportClosed() {
    if (this.closed) return;
    this.closed = true;
    const err = new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_DISCONNECTED, 'Remote core connection closed.', {
      retriable: true,
    });
    for (const [id, p] of this.pending) {
      if (p.timer) clearTimeout(p.timer);
      this.#recordCompletedId(id);
      p.reject(err);
    }
    this.pending.clear();
  }

  close() {
    this.handleTransportClosed();
    this.closeTransport();
  }
}
