import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import { redactSecrets } from '@perkilo/protocol';
import { RemoteApprovalManager } from './approvals.mjs';
import {
  REMOTE_ERROR_CODES,
  RemoteError,
  RemoteOperationUnknownError,
} from './errors.mjs';
import { BidirectionalRpcPeer } from './rpc-peer.mjs';
import {
  isProtocolVersionCompatible,
  REMOTE_PROTOCOL_VERSION,
  validateRemoteEndpoint,
} from './validation.mjs';
import { WsStreamAdapter } from './ws-codec.mjs';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

/**
 * Client connector to a remote `pcode serve` / `RemoteCoreServer` daemon.
 * Enforces endpoint validation, node identity & trust checks, protocol version compatibility,
 * strict Perplexity session locality, explicit `unknown` outcome tracking on disconnect/timeout/unconfirmed cancel,
 * and zero automatic replay of side effects.
 *
 * Adapted from PerplexiCode-Kilo `src/core/remoteCore.ts` (`RemoteCoreClient`).
 */
export class RemoteCoreClient {
  /**
   * @param {{
   *   endpoint: string,
   *   token?: string,
   *   credentialsStore?: import('./credentials.mjs').RemoteCredentialsStore,
   *   approvalManager?: RemoteApprovalManager,
   *   canonicalProjectRoot?: string,
   *   sessionId?: string,
   *   pinnedNodeId?: string,
   *   trustedNodeIds?: Set<string> | string[],
   *   onUntrustedNode?: (info: { nodeId: string, endpoint: string, protocolVersion: string, cwd: string }) => Promise<boolean> | boolean,
   *   tlsCa?: string | Buffer,
   *   connectTimeoutMs?: number,
   *   requestTimeoutMs?: number,
   *   localCompletionProvider?: { complete: (req: Record<string, unknown>) => Promise<Record<string, unknown>> },
   *   onSessionEvent?: (runId: string, event: unknown) => void,
   *   onSessionMessage?: (runId: string, message: unknown) => void,
   *   onAsk?: (runId: string, payload: Record<string, unknown>) => Promise<{ response: 'yes' | 'no' | 'message', text?: string }>,
   *   onStateChange?: (state: ReturnType<RemoteCoreClient['getState']>) => void,
   * }} options
   */
  constructor(options) {
    this.options = options;
    this.parsedEndpoint = validateRemoteEndpoint(options.endpoint);
    this.approvalManager = options.approvalManager ?? new RemoteApprovalManager();
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.sessionId = options.sessionId || `remote_sess_${randomUUID()}`;
    this.canonicalProjectRoot = options.canonicalProjectRoot || '';

    /** @type {BidirectionalRpcPeer | undefined} */
    this.peer = undefined;
    this.connectionId = '';
    this.remoteNodeId = '';
    this.remoteProtocolVersion = '';
    this.remoteServerVersion = '';
    this.remoteCwd = '';
    /** @type {string[]} */
    this.remoteCapabilities = [];
    this.status = /** @type {'disconnected' | 'connecting' | 'connected' | 'error'} */ ('disconnected');
    this.lastError = '';

    /** @type {Map<string, (chunk: string) => void>} */
    this.outputListeners = new Map();
    /** @type {Map<string, { operationId: string, method: string, sent: boolean, startedAt: number, cancelRequested: boolean, cancelConfirmed: boolean }>} */
    this.inFlightOperations = new Map();
    /** @type {Map<string, { operationId: string, method: string, nodeId: string, connectionId: string, startedAt: number, failedAt: number, reason: string, cancelConfirmed: boolean }>} */
    this.unknownOperations = new Map();
    /** @type {string[]} */
    this.logs = [];
  }

  get endpoint() {
    return this.parsedEndpoint.normalized;
  }

  get nodeId() {
    return this.remoteNodeId;
  }

  get cwd() {
    return this.remoteCwd;
  }

  get version() {
    return this.remoteServerVersion;
  }

  get protocolVersion() {
    return this.remoteProtocolVersion;
  }

  get capabilities() {
    return [...this.remoteCapabilities];
  }

  get connected() {
    return Boolean(this.peer) && this.status === 'connected';
  }

  /**
   * @param {string} line
   */
  #log(line) {
    const safe = redactSecrets(line);
    this.logs.push(safe);
    if (this.logs.length > 200) this.logs.shift();
  }

  #emitState() {
    this.options.onStateChange?.(this.getState());
  }

  getState() {
    return {
      executionMode: /** @type {'remote'} */ ('remote'),
      status: this.status,
      endpoint: this.endpoint,
      connectionId: this.connectionId,
      nodeId: this.remoteNodeId,
      protocolVersion: this.remoteProtocolVersion,
      serverVersion: this.remoteServerVersion,
      cwd: this.remoteCwd,
      capabilities: [...this.remoteCapabilities],
      inFlightCount: this.inFlightOperations.size,
      unknownOperations: [...this.unknownOperations.values()],
      pendingApprovals: this.approvalManager.pendingCount,
      lateOrDuplicateResponses: this.peer?.lateOrDuplicateResponses ?? 0,
      lastError: this.lastError,
    };
  }

  /**
   * @param {string} operationId
   */
  acknowledgeUnknownOperation(operationId) {
    const deleted = this.unknownOperations.delete(operationId);
    if (deleted) this.#emitState();
    return deleted;
  }

  /**
   * @returns {Promise<string>}
   */
  async #resolveToken() {
    if (typeof this.options.token === 'string' && this.options.token.trim().length > 0) {
      return this.options.token.trim();
    }
    if (this.options.credentialsStore) {
      const lease = await this.options.credentialsStore.getTokenLease(
        this.endpoint,
        this.options.pinnedNodeId || ''
      );
      if (lease) {
        return lease.use((buf) => (Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf)));
      }
    }
    throw new RemoteError(
      REMOTE_ERROR_CODES.ERR_REMOTE_AUTH_FAILED,
      'Missing bearer token for remote core endpoint.'
    );
  }

  /**
   * @param {{ nodeId: string, protocolVersion: string, serverVersion: string, cwd: string, pid: number, capabilities?: string[] }} info
   */
  async #verifyNodeIdentityAndVersion(info) {
    if (!isProtocolVersionCompatible(info?.protocolVersion)) {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_INCOMPATIBLE_VERSION,
        `Incompatible remote protocol version "${String(info?.protocolVersion || 'unknown')}". Expected ${REMOTE_PROTOCOL_VERSION}.`
      );
    }
    if (!info?.nodeId || typeof info.nodeId !== 'string') {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_UNTRUSTED_NODE,
        'Remote node did not provide a valid nodeId.'
      );
    }
    if (this.options.pinnedNodeId && this.options.pinnedNodeId !== info.nodeId) {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_NODE_IDENTITY_MISMATCH,
        `Remote node identity mismatch: expected "${this.options.pinnedNodeId}", got "${info.nodeId}".`
      );
    }

    const trustedSet = this.options.trustedNodeIds
      ? new Set(this.options.trustedNodeIds)
      : null;
    if (trustedSet && !trustedSet.has(info.nodeId)) {
      let allowed = false;
      if (this.options.onUntrustedNode) {
        allowed = Boolean(
          await this.options.onUntrustedNode({
            nodeId: info.nodeId,
            endpoint: this.endpoint,
            protocolVersion: info.protocolVersion,
            cwd: info.cwd,
          })
        );
      }
      if (!allowed) {
        throw new RemoteError(
          REMOTE_ERROR_CODES.ERR_REMOTE_UNTRUSTED_NODE,
          `Remote node "${info.nodeId}" is not in the trusted nodes list.`
        );
      }
    }
  }

  /**
   * Connects to the remote node, authenticates with bearer token, and validates protocol version & node trust.
   * @returns {Promise<{ nodeId: string, protocolVersion: string, serverVersion: string, cwd: string, pid: number, capabilities: string[] }>}
   */
  async connect() {
    if (this.connected) {
      return {
        nodeId: this.remoteNodeId,
        protocolVersion: this.remoteProtocolVersion,
        serverVersion: this.remoteServerVersion,
        cwd: this.remoteCwd,
        pid: 0,
        capabilities: [...this.remoteCapabilities],
      };
    }

    this.status = 'connecting';
    this.lastError = '';
    this.connectionId = `conn_${randomUUID()}`;
    this.#emitState();

    const token = await this.#resolveToken();

    /**
     * @param {string} method
     * @param {any} params
     */
    const handleServerRequest = async (method, params) => {
      if (method === 'llm/complete') {
        if (!this.options.localCompletionProvider) {
          throw new RemoteError(
            REMOTE_ERROR_CODES.ERR_REMOTE_RPC,
            'Local client has no localCompletionProvider configured for remote llm/complete.'
          );
        }
        const ac = new AbortController();
        const result = await this.options.localCompletionProvider.complete({
          fullPrompt: String(params?.fullPrompt || ''),
          followUpPrompt: typeof params?.followUpPrompt === 'string' ? params.followUpPrompt : undefined,
          thread: params?.thread,
          baseModelId: String(params?.baseModelId || 'turbo'),
          thinking: Boolean(params?.thinking),
          webSearch: Boolean(params?.webSearch),
          computeMode: params?.computeMode,
          stopOnFallback: Boolean(params?.stopOnFallback),
          signal: ac.signal,
        });
        // Strip everything except non-secret completion fields before sending over the wire
        return {
          text: result.text,
          meta: result.meta,
          accountAlias: result.accountAlias,
          modelLabel: result.modelLabel,
          citations: result.citations,
          thread: result.thread,
          usedFollowUp: result.usedFollowUp,
          promptChars: result.promptChars,
          route: result.route,
        };
      }

      if (method === 'session/ask') {
        const runId = String(params?.runId || '');
        const operation = String(params?.operation || params?.tool || params?.kind || 'remote_ask');
        const projectRoot = this.canonicalProjectRoot || this.remoteCwd || '/';
        const approvalReq = this.approvalManager.register({
          nodeId: this.remoteNodeId,
          connectionId: this.connectionId,
          endpoint: this.endpoint,
          sessionId: this.sessionId,
          canonicalProjectRoot: projectRoot,
          operation,
          args: { runId, tool: params?.tool, command: params?.command, text: params?.text },
          argsSummary: String(params?.text || params?.command || operation).slice(0, 200),
        });
        this.#emitState();

        if (!this.options.onAsk) {
          this.approvalManager.consume({
            approvalId: approvalReq.approvalId,
            nodeId: this.remoteNodeId,
            connectionId: this.connectionId,
            endpoint: this.endpoint,
            sessionId: this.sessionId,
            canonicalProjectRoot: projectRoot,
            operation,
            args: { runId, tool: params?.tool, command: params?.command, text: params?.text },
            decision: 'no',
          });
          return { response: 'no' };
        }

        const reply = await this.options.onAsk(runId, {
          ...params,
          approvalId: approvalReq.approvalId,
          nodeId: this.remoteNodeId,
          connectionId: this.connectionId,
        });

        const decision = reply?.response === 'yes' ? 'yes' : reply?.response === 'message' ? 'message' : 'no';
        this.approvalManager.consume({
          approvalId: approvalReq.approvalId,
          nodeId: this.remoteNodeId,
          connectionId: this.connectionId,
          endpoint: this.endpoint,
          sessionId: this.sessionId,
          canonicalProjectRoot: projectRoot,
          operation,
          args: { runId, tool: params?.tool, command: params?.command, text: params?.text },
          decision,
          message: reply?.text,
        });
        this.#emitState();
        return reply;
      }

      throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_RPC, `Unsupported reverse RPC '${method}'.`);
    };

    /**
     * @param {string} method
     * @param {any} params
     */
    const handleServerNotification = (method, params) => {
      if (method === 'command/output' && typeof params?.commandId === 'string') {
        this.outputListeners.get(params.commandId)?.(String(params.chunk ?? ''));
      } else if (method === 'session/event') {
        this.options.onSessionEvent?.(String(params?.runId || ''), params?.event);
      } else if (method === 'session/message') {
        this.options.onSessionMessage?.(String(params?.runId || ''), params?.message);
      }
    };

    /**
     * @param {string} reason
     */
    const handleDisconnect = (reason) => {
      this.approvalManager.invalidateConnection(this.connectionId);
      for (const [opId, op] of this.inFlightOperations.entries()) {
        if (op.sent && !op.cancelConfirmed) {
          this.unknownOperations.set(opId, {
            operationId: opId,
            method: op.method,
            nodeId: this.remoteNodeId,
            connectionId: this.connectionId,
            startedAt: op.startedAt,
            failedAt: Date.now(),
            reason,
            cancelConfirmed: false,
          });
        }
      }
      this.inFlightOperations.clear();
      this.status = 'disconnected';
      this.#emitState();
    };

    try {
      if (this.parsedEndpoint.kind === 'ws' || this.parsedEndpoint.kind === 'wss') {
        const parsed = /** @type {URL} */ (this.parsedEndpoint.url);
        const isTls = this.parsedEndpoint.kind === 'wss';
        const wsKey = randomBytes(16).toString('base64');

        /** @type {import('node:stream').Duplex} */
        const socket = await new Promise((resolve, reject) => {
          const reqOptions = {
            protocol: isTls ? 'https:' : 'http:',
            hostname: parsed.hostname,
            port: parsed.port || (isTls ? 443 : 80),
            path: `${parsed.pathname || '/'}${parsed.search || ''}`,
            method: 'GET',
            timeout: this.connectTimeoutMs,
            headers: {
              Connection: 'Upgrade',
              Upgrade: 'websocket',
              'Sec-WebSocket-Version': '13',
              'Sec-WebSocket-Key': wsKey,
              Authorization: `Bearer ${token}`,
            },
            ...(isTls
              ? {
                  rejectUnauthorized: true,
                  ...(this.options.tlsCa ? { ca: this.options.tlsCa } : {}),
                }
              : {}),
          };

          const req = isTls ? https.request(reqOptions) : http.request(reqOptions);
          req.once('timeout', () => {
            req.destroy();
            reject(
              new RemoteError(
                REMOTE_ERROR_CODES.ERR_REMOTE_TIMEOUT,
                `WebSocket connect timed out after ${this.connectTimeoutMs}ms.`
              )
            );
          });
          req.once('error', (err) => reject(err));
          req.once('response', (res) => {
            res.resume();
            if (res.statusCode === 401 || res.statusCode === 403) {
              reject(
                new RemoteError(
                  REMOTE_ERROR_CODES.ERR_REMOTE_AUTH_FAILED,
                  `Remote core authentication failed with HTTP ${res.statusCode}.`
                )
              );
            } else {
              reject(
                new RemoteError(
                  REMOTE_ERROR_CODES.ERR_REMOTE_RPC,
                  `Remote core WebSocket handshake failed with HTTP ${res.statusCode || 0}.`
                )
              );
            }
          });
          req.once('upgrade', (res, sock, head) => {
            const expectedAccept = createHash('sha1').update(wsKey + WS_MAGIC_GUID, 'ascii').digest('base64');
            if (res.headers['sec-websocket-accept'] !== expectedAccept) {
              sock.destroy();
              reject(
                new RemoteError(
                  REMOTE_ERROR_CODES.ERR_REMOTE_RPC,
                  'Invalid Sec-WebSocket-Accept from remote core daemon.'
                )
              );
              return;
            }
            if (head && head.length > 0) {
              sock.unshift(head);
            }
            resolve(sock);
          });
          req.end();
        });

        /** @type {{ current: WsStreamAdapter | undefined }} */
        const wsRef = { current: undefined };
        const peer = new BidirectionalRpcPeer(
          (jsonText) => wsRef.current?.sendText(jsonText),
          () => wsRef.current?.close(),
          handleServerRequest,
          handleServerNotification
        );
        wsRef.current = new WsStreamAdapter(
          socket,
          true,
          (text) => {
            void peer.handleIncomingText(text);
          },
          () => {
            peer.handleTransportClosed();
            if (this.peer === peer) {
              this.peer = undefined;
              handleDisconnect('WebSocket transport closed');
            }
          }
        );
        this.peer = peer;

        const info = await peer.call('daemon/info', {}, { timeoutMs: this.connectTimeoutMs });
        await this.#verifyNodeIdentityAndVersion(info);
        this.remoteNodeId = info.nodeId;
        this.remoteProtocolVersion = info.protocolVersion;
        this.remoteServerVersion = info.serverVersion || '';
        this.remoteCwd = info.cwd;
        this.remoteCapabilities = Array.isArray(info.capabilities) ? info.capabilities : [];
        this.status = 'connected';
        this.#log(`[remote-client] Connected via ${this.parsedEndpoint.kind} to node ${info.nodeId}`);
        this.#emitState();
        return info;
      }

      // Unix domain socket
      const socketPath = /** @type {string} */ (this.parsedEndpoint.socketPath);
      /** @type {net.Socket} */
      const socket = await new Promise((resolve, reject) => {
        const s = net.createConnection({ path: socketPath });
        const timer = setTimeout(() => {
          s.destroy();
          reject(
            new RemoteError(
              REMOTE_ERROR_CODES.ERR_REMOTE_TIMEOUT,
              `Unix socket connect timed out after ${this.connectTimeoutMs}ms.`
            )
          );
        }, this.connectTimeoutMs);
        timer.unref?.();
        s.once('error', (err) => {
          clearTimeout(timer);
          reject(err);
        });
        s.once('connect', () => {
          clearTimeout(timer);
          resolve(s);
        });
      });

      let buf = '';
      const peer = new BidirectionalRpcPeer(
        (jsonText) => {
          socket.write(`${jsonText}\n`, 'utf8');
        },
        () => {
          try {
            socket.destroy();
          } catch {
            // ignore
          }
        },
        handleServerRequest,
        handleServerNotification
      );

      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl = buf.indexOf('\n');
        while (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            void peer.handleIncomingText(line);
          }
          nl = buf.indexOf('\n');
        }
      });

      const onClosed = () => {
        peer.handleTransportClosed();
        if (this.peer === peer) {
          this.peer = undefined;
          handleDisconnect('Unix socket closed');
        }
      };
      socket.on('close', onClosed);
      socket.on('error', onClosed);

      this.peer = peer;
      let authInfo;
      try {
        authInfo = await peer.call('auth', { token }, { timeoutMs: this.connectTimeoutMs });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (/Unauthorized|invalid bearer token/i.test(msg)) {
          throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_AUTH_FAILED, msg, { cause: err });
        }
        throw err;
      }

      await this.#verifyNodeIdentityAndVersion(authInfo);
      this.remoteNodeId = authInfo.nodeId;
      this.remoteProtocolVersion = authInfo.protocolVersion;
      this.remoteServerVersion = authInfo.serverVersion || '';
      this.remoteCwd = authInfo.cwd;
      this.remoteCapabilities = Array.isArray(authInfo.capabilities) ? authInfo.capabilities : [];
      this.status = 'connected';
      this.#log(`[remote-client] Connected via unix socket to node ${authInfo.nodeId}`);
      this.#emitState();
      return authInfo;
    } catch (err) {
      this.peer?.close();
      this.peer = undefined;
      this.status = 'error';
      this.lastError = redactSecrets(err instanceof Error ? err.message : String(err));
      this.#emitState();
      throw err;
    }
  }

  /**
   * Executes a tracked RPC call with explicit `unknown` outcome handling on disconnect/timeout.
   * @template T
   * @param {string} method
   * @param {unknown} params
   * @param {{ timeoutMs?: number, trackUnknownOnLoss?: boolean }} [opts]
   * @returns {Promise<T>}
   */
  async #callTracked(method, params, opts = {}) {
    if (!this.peer || !this.connected) {
      throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_DISCONNECTED, 'RemoteCoreClient is not connected.');
    }
    const operationId = `op_${randomUUID()}`;
    const track = opts.trackUnknownOnLoss !== false;
    const opRecord = {
      operationId,
      method,
      sent: false,
      startedAt: Date.now(),
      cancelRequested: false,
      cancelConfirmed: false,
    };
    if (track) {
      this.inFlightOperations.set(operationId, opRecord);
    }

    try {
      const result = await this.peer.call(method, params, {
        timeoutMs: opts.timeoutMs ?? this.requestTimeoutMs,
        onSent: () => {
          opRecord.sent = true;
        },
      });
      this.inFlightOperations.delete(operationId);
      return result;
    } catch (err) {
      this.inFlightOperations.delete(operationId);
      const isLossOrTimeout =
        err instanceof RemoteError &&
        (err.code === REMOTE_ERROR_CODES.ERR_REMOTE_DISCONNECTED ||
          err.code === REMOTE_ERROR_CODES.ERR_REMOTE_TIMEOUT);

      if (track && opRecord.sent && isLossOrTimeout) {
        const reason = err instanceof Error ? err.message : String(err);
        this.unknownOperations.set(operationId, {
          operationId,
          method,
          nodeId: this.remoteNodeId,
          connectionId: this.connectionId,
          startedAt: opRecord.startedAt,
          failedAt: Date.now(),
          reason,
          cancelConfirmed: opRecord.cancelConfirmed,
        });
        this.#emitState();
        throw new RemoteOperationUnknownError(operationId, method, reason);
      }
      throw err;
    }
  }

  /**
   * @param {string} filePath
   * @returns {Promise<string>}
   */
  async readFile(filePath) {
    const res = await this.#callTracked('host/readFile', { path: filePath }, { trackUnknownOnLoss: false });
    return res.content;
  }

  /**
   * @param {string} filePath
   * @param {string} content
   * @returns {Promise<void>}
   */
  async writeFile(filePath, content) {
    await this.#callTracked('host/writeFile', { path: filePath, content }, { trackUnknownOnLoss: true });
  }

  /**
   * @param {string} filePath
   * @returns {Promise<void>}
   */
  async deleteFile(filePath) {
    await this.#callTracked('host/deleteFile', { path: filePath }, { trackUnknownOnLoss: true });
  }

  /**
   * @param {string} command
   * @param {string} cwd
   * @param {{ signal: AbortSignal, timeoutMs: number, onOutput?: (chunk: string) => void }} options
   */
  async runCommand(command, cwd, options) {
    if (!this.peer || !this.connected) {
      throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_DISCONNECTED, 'RemoteCoreClient is not connected.');
    }
    if (options.signal.aborted) {
      return { exitCode: null, output: '', timedOut: false, aborted: true, cancelConfirmed: true };
    }

    const commandId = randomBytes(8).toString('hex');
    const operationId = `op_cmd_${commandId}`;
    if (options.onOutput) {
      this.outputListeners.set(commandId, options.onOutput);
    }

    const opRecord = {
      operationId,
      method: 'host/runCommand',
      sent: false,
      startedAt: Date.now(),
      cancelRequested: false,
      cancelConfirmed: false,
    };
    this.inFlightOperations.set(operationId, opRecord);

    const onAbort = () => {
      opRecord.cancelRequested = true;
      if (!this.peer) return;
      void this.peer
        .call('host/abortCommand', { commandId }, { timeoutMs: 2000 })
        .then((res) => {
          if (res?.aborted) {
            opRecord.cancelConfirmed = true;
          }
        })
        .catch(() => undefined);
    };

    options.signal.addEventListener('abort', onAbort, { once: true });
    try {
      const res = await this.peer.call(
        'host/runCommand',
        { commandId, command, cwd, timeoutMs: options.timeoutMs },
        {
          timeoutMs: options.timeoutMs + 2000,
          onSent: () => {
            opRecord.sent = true;
          },
        }
      );
      this.inFlightOperations.delete(operationId);
      return res;
    } catch (err) {
      this.inFlightOperations.delete(operationId);
      const isLossOrTimeout =
        err instanceof RemoteError &&
        (err.code === REMOTE_ERROR_CODES.ERR_REMOTE_DISCONNECTED ||
          err.code === REMOTE_ERROR_CODES.ERR_REMOTE_TIMEOUT);

      if (opRecord.sent && isLossOrTimeout && !opRecord.cancelConfirmed) {
        const reason = opRecord.cancelRequested
          ? 'Connection lost before cancel confirmation'
          : err instanceof Error
            ? err.message
            : String(err);
        this.unknownOperations.set(operationId, {
          operationId,
          method: 'host/runCommand',
          nodeId: this.remoteNodeId,
          connectionId: this.connectionId,
          startedAt: opRecord.startedAt,
          failedAt: Date.now(),
          reason,
          cancelConfirmed: false,
        });
        this.#emitState();
        throw new RemoteOperationUnknownError(operationId, 'host/runCommand', reason);
      }
      throw err;
    } finally {
      options.signal.removeEventListener('abort', onAbort);
      this.outputListeners.delete(commandId);
    }
  }

  /**
   * @param {Record<string, unknown>} request
   * @returns {Promise<string>}
   */
  async lspQuery(request) {
    const res = await this.#callTracked('lsp/query', request, { trackUnknownOnLoss: false });
    return res.text;
  }

  /**
   * Runs a remote session where `llm/complete` is reverse-proxied to local `CompletionProvider`.
   * @param {{
   *   prompt: string,
   *   mode?: string,
   *   baseModelId?: string,
   *   thinking?: boolean,
   *   webSearch?: boolean,
   *   computeMode?: string,
   *   signal?: AbortSignal,
   * }} params
   */
  async runRemoteSession(params) {
    if (!this.peer || !this.connected) {
      throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_DISCONNECTED, 'RemoteCoreClient is not connected.');
    }
    const runId = randomBytes(8).toString('hex');
    const operationId = `op_sess_${runId}`;
    const opRecord = {
      operationId,
      method: 'session/run',
      sent: false,
      startedAt: Date.now(),
      cancelRequested: false,
      cancelConfirmed: false,
    };
    this.inFlightOperations.set(operationId, opRecord);

    const onAbort = () => {
      opRecord.cancelRequested = true;
      if (!this.peer) return;
      void this.peer
        .call('session/abort', { runId }, { timeoutMs: 2000 })
        .then((res) => {
          if (res?.aborted) {
            opRecord.cancelConfirmed = true;
          }
        })
        .catch(() => undefined);
    };
    params.signal?.addEventListener('abort', onAbort, { once: true });

    try {
      const { signal: _sig, ...wireParams } = params;
      const res = await this.peer.call(
        'session/run',
        { runId, ...wireParams },
        {
          timeoutMs: this.requestTimeoutMs,
          onSent: () => {
            opRecord.sent = true;
          },
        }
      );
      this.inFlightOperations.delete(operationId);
      return res;
    } catch (err) {
      this.inFlightOperations.delete(operationId);
      const isLossOrTimeout =
        err instanceof RemoteError &&
        (err.code === REMOTE_ERROR_CODES.ERR_REMOTE_DISCONNECTED ||
          err.code === REMOTE_ERROR_CODES.ERR_REMOTE_TIMEOUT);
      if (opRecord.sent && isLossOrTimeout && !opRecord.cancelConfirmed) {
        const reason = opRecord.cancelRequested
          ? 'Connection lost before session cancel confirmation'
          : err instanceof Error
            ? err.message
            : String(err);
        this.unknownOperations.set(operationId, {
          operationId,
          method: 'session/run',
          nodeId: this.remoteNodeId,
          connectionId: this.connectionId,
          startedAt: opRecord.startedAt,
          failedAt: Date.now(),
          reason,
          cancelConfirmed: false,
        });
        this.#emitState();
        throw new RemoteOperationUnknownError(operationId, 'session/run', reason);
      }
      throw err;
    } finally {
      params.signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * @returns {RemoteAgentHost}
   */
  createAgentHost() {
    return new RemoteAgentHost(this);
  }

  disconnect() {
    this.approvalManager.invalidateConnection(this.connectionId);
    this.peer?.close();
    this.peer = undefined;
    this.status = 'disconnected';
    this.#emitState();
  }

  close() {
    this.disconnect();
  }
}

/**
 * `AgentHost` adapter backed by a connected `RemoteCoreClient`.
 * Adapted from PerplexiCode-Kilo `src/core/remoteCore.ts` (`RemoteAgentHost`).
 */
export class RemoteAgentHost {
  /**
   * @param {RemoteCoreClient} client
   */
  constructor(client) {
    this.client = client;
  }

  get cwd() {
    return this.client.cwd;
  }

  /**
   * @param {string} absPath
   */
  readFile(absPath) {
    return this.client.readFile(absPath);
  }

  /**
   * @param {string} absPath
   * @param {string} content
   */
  writeFile(absPath, content) {
    return this.client.writeFile(absPath, content);
  }

  /**
   * @param {string} absPath
   */
  deleteFile(absPath) {
    return this.client.deleteFile(absPath);
  }

  /**
   * @param {string} absPath
   */
  async getDiagnostics(absPath) {
    const res = await this.client.lspQuery({ operation: 'diagnostics', path: absPath });
    if (/^No errors or warnings|^No LSP servers configured/i.test(res)) {
      return '';
    }
    return res;
  }

  getWorkspaceProblems() {
    return this.client.lspQuery({ operation: 'diagnostics' });
  }

  /**
   * @param {string} command
   * @param {string} cwd
   * @param {{ signal: AbortSignal, timeoutMs: number, onOutput?: (chunk: string) => void }} options
   */
  runCommand(command, cwd, options) {
    return this.client.runCommand(command, cwd, options);
  }

  /**
   * @param {Record<string, unknown>} request
   */
  lspQuery(request) {
    return this.client.lspQuery(request);
  }
}

/**
 * Coordinates remote connection lifecycle across project switches, reconnects (without side-effect replay),
 * and application shutdown.
 */
export class RemoteConnectionManager {
  /**
   * @param {{
   *   credentialsStore?: import('./credentials.mjs').RemoteCredentialsStore,
   *   approvalManager?: RemoteApprovalManager,
   * }} [options]
   */
  constructor(options = {}) {
    this.credentialsStore = options.credentialsStore;
    this.approvalManager = options.approvalManager ?? new RemoteApprovalManager();
    /** @type {RemoteCoreClient | null} */
    this.activeClient = null;
    /** @type {string} */
    this.activeProjectRoot = '';
  }

  /**
   * Connects to a remote endpoint, disconnecting any previous node and invalidating stale approvals.
   * @param {ConstructorParameters<typeof RemoteCoreClient>[0]} clientOptions
   * @returns {Promise<RemoteCoreClient>}
   */
  async connect(clientOptions) {
    if (this.activeClient) {
      this.activeClient.disconnect();
      this.activeClient = null;
    }
    this.approvalManager.invalidateAll();
    const client = new RemoteCoreClient({
      credentialsStore: this.credentialsStore,
      approvalManager: this.approvalManager,
      canonicalProjectRoot: this.activeProjectRoot || clientOptions.canonicalProjectRoot,
      ...clientOptions,
    });
    await client.connect();
    this.activeClient = client;
    return client;
  }

  /**
   * Reconnects the active client without replaying any `unknown` or previously sent operations.
   * @returns {Promise<RemoteCoreClient>}
   */
  async reconnect() {
    if (!this.activeClient) {
      throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_DISCONNECTED, 'No active remote client to reconnect.');
    }
    const previousUnknown = new Map(this.activeClient.unknownOperations);
    this.activeClient.disconnect();
    this.approvalManager.invalidateAll();
    await this.activeClient.connect();
    // Preserve explicit unknown operation records across reconnect; never replay them automatically
    for (const [k, v] of previousUnknown.entries()) {
      this.activeClient.unknownOperations.set(k, v);
    }
    return this.activeClient;
  }

  /**
   * Handles project switch: invalidates approvals for the previous project and optionally disconnects.
   * @param {string} newProjectRoot
   * @param {{ disconnectOnSwitch?: boolean }} [opts]
   */
  switchProject(newProjectRoot, opts = { disconnectOnSwitch: true }) {
    if (this.activeProjectRoot) {
      this.approvalManager.invalidateProject(this.activeProjectRoot);
    }
    this.activeProjectRoot = newProjectRoot;
    if (opts.disconnectOnSwitch !== false && this.activeClient) {
      this.activeClient.disconnect();
      this.activeClient = null;
    }
  }

  disconnect() {
    if (this.activeClient) {
      this.activeClient.disconnect();
      this.activeClient = null;
    }
    this.approvalManager.invalidateAll();
  }

  dispose() {
    this.disconnect();
  }
}
