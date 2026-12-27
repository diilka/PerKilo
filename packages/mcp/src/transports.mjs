import { spawn as nodeSpawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as path from 'node:path';
import { killProcessGroup } from '@perkilo/host-processes';
import { redactSecrets } from '@perkilo/protocol';
import { MCP_ERROR_CODES, McpError } from './errors.mjs';

export const DEFAULT_MAX_MCP_MESSAGE_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MCP_INIT_TIMEOUT_MS = 30_000;
export const DEFAULT_MCP_REQUEST_TIMEOUT_MS = 60_000;

/**
 * @typedef {{
 *   jsonrpc: '2.0',
 *   id?: number | string,
 *   method: string,
 *   params?: Record<string, unknown>,
 * }} JsonRpcRequest
 *
 * @typedef {{
 *   jsonrpc?: string,
 *   id?: number | string | null,
 *   result?: unknown,
 *   error?: { code?: number, message?: string, data?: unknown },
 * }} JsonRpcResponse
 *
 * @typedef {{
 *   initialize: (signal?: AbortSignal) => Promise<{ serverInfo?: { name?: string, version?: string }, capabilities?: Record<string, unknown> }>,
 *   request: (method: string, params?: Record<string, unknown>, timeoutMs?: number, signal?: AbortSignal) => Promise<unknown>,
 *   notify: (method: string, params?: Record<string, unknown>) => Promise<void>,
 *   close: () => Promise<void>,
 *   isAlive: () => boolean,
 *   onListChanged?: () => void,
 * }} McpConnection
 */

/**
 * Stdio JSON-RPC 2.0 MCP transport (supports newline-delimited JSON and Content-Length frames).
 * Note: An MCP child process is NOT an OS sandbox.
 * @implements {McpConnection}
 */
export class StdioMcpConnection {
  /**
   * @param {import('./config.mjs').McpServerConfig} config
   * @param {string} defaultCwd
   * @param {{
   *   maxMessageBytes?: number,
   *   spawnFn?: typeof nodeSpawn,
   *   graceMs?: number,
   *   baseEnv?: NodeJS.ProcessEnv,
   * }} [options]
   */
  constructor(config, defaultCwd, options = {}) {
    this.config = config;
    this.defaultCwd = defaultCwd;
    this.maxMessageBytes = options.maxMessageBytes ?? DEFAULT_MAX_MCP_MESSAGE_BYTES;
    this.spawnFn = options.spawnFn ?? nodeSpawn;
    this.graceMs = options.graceMs ?? 500;
    this.baseEnv = options.baseEnv ?? process.env;

    /** @type {import('node:child_process').ChildProcessWithoutNullStreams | undefined} */
    this.child = undefined;
    this.nextId = 1;
    /** @type {Map<number | string, { resolve: (value: unknown) => void, reject: (err: Error) => void, timer: NodeJS.Timeout, cleanupAbort?: () => void }>} */
    this.pending = new Map();
    this.stdoutBuffer = Buffer.alloc(0);
    this.stderrTail = '';
    this.closed = false;
    /** @type {(() => void) | undefined} */
    this.onListChanged = undefined;
  }

  isAlive() {
    return Boolean(this.child && !this.closed && this.child.exitCode === null && !this.child.killed);
  }

  /**
   * @param {AbortSignal} [signal]
   */
  async initialize(signal) {
    if (!this.config.command) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `MCP server '${this.config.name}' has no command.`);
    }
    if (signal?.aborted) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, `MCP connect to '${this.config.name}' cancelled.`);
    }

    const cwd = this.config.cwd ? path.resolve(this.defaultCwd, this.config.cwd) : this.defaultCwd;
    const launchDir = fs.existsSync(cwd) ? cwd : this.defaultCwd;
    const env = { ...this.baseEnv, ...(this.config.env || {}) };

    const child = /** @type {import('node:child_process').ChildProcessWithoutNullStreams} */ (
      this.spawnFn(this.config.command, this.config.args || [], {
        cwd: launchDir,
        env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: process.platform !== 'win32',
        windowsHide: true,
      })
    );
    this.child = child;
    this.closed = false;

    child.stdin.on('error', (err) => {
      this.#failAll(new McpError(MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED, redactSecrets(err.message)));
    });
    child.stdout.on('data', (chunk) => {
      this.#onStdout(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-4000);
    });
    child.on('error', (err) => {
      this.closed = true;
      this.#failAll(
        new McpError(
          MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED,
          `MCP server '${this.config.name}' failed to start: ${redactSecrets(err.message)}`
        )
      );
    });
    child.on('close', (code) => {
      this.closed = true;
      const safeTail = redactSecrets(this.stderrTail.trim());
      const detail = safeTail ? `: ${safeTail.split('\n').slice(-3).join(' | ')}` : '';
      this.#failAll(
        new McpError(
          MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED,
          `MCP server '${this.config.name}' exited (${code ?? 'killed'})${detail}`
        )
      );
    });

    const timeoutMs = (this.config.timeoutSec || 30) * 1000;
    const initResult = /** @type {Record<string, unknown> | undefined} */ (
      await this.request(
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'perkilo-desktop', version: '0.1.0' },
        },
        timeoutMs,
        signal
      )
    );

    await this.notify('notifications/initialized', {});
    const serverInfo =
      initResult?.serverInfo && typeof initResult.serverInfo === 'object'
        ? /** @type {{ name?: string, version?: string }} */ (initResult.serverInfo)
        : undefined;
    const capabilities =
      initResult?.capabilities && typeof initResult.capabilities === 'object'
        ? /** @type {Record<string, unknown>} */ (initResult.capabilities)
        : undefined;
    return { serverInfo, capabilities };
  }

  /**
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   * @param {number} [timeoutMs]
   * @param {AbortSignal} [signal]
   * @returns {Promise<unknown>}
   */
  request(method, params, timeoutMs = (this.config.timeoutSec || 60) * 1000, signal) {
    if (!this.child || this.closed) {
      return Promise.reject(
        new McpError(MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED, `MCP server '${this.config.name}' is not running.`)
      );
    }
    if (signal?.aborted) {
      return Promise.reject(
        new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, `MCP request '${method}' on '${this.config.name}' cancelled.`)
      );
    }

    const id = this.nextId++;
    /** @type {JsonRpcRequest} */
    const payload = { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) };

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.pending.get(id);
        entry?.cleanupAbort?.();
        this.pending.delete(id);
        reject(
          new McpError(
            MCP_ERROR_CODES.ERR_MCP_TIMEOUT,
            `MCP request '${method}' on '${this.config.name}' timed out after ${Math.round(timeoutMs / 1000)}s.`,
            { retriable: true }
          )
        );
      }, timeoutMs);

      /** @type {() => void} */
      let cleanupAbort = () => {};
      if (signal) {
        const onAbort = () => {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(
            new McpError(
              MCP_ERROR_CODES.ERR_MCP_CANCELLED,
              `MCP request '${method}' on '${this.config.name}' cancelled.`
            )
          );
        };
        signal.addEventListener('abort', onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      this.pending.set(id, {
        resolve: (value) => {
          cleanupAbort();
          resolve(value);
        },
        reject: (err) => {
          cleanupAbort();
          reject(err);
        },
        timer,
        cleanupAbort,
      });

      this.#writeMessage(payload, (err) => {
        if (err) {
          clearTimeout(timer);
          cleanupAbort();
          this.pending.delete(id);
          reject(new McpError(MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED, redactSecrets(err.message)));
        }
      });
    });
  }

  /**
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   */
  async notify(method, params) {
    if (!this.child || this.closed) return;
    /** @type {JsonRpcRequest} */
    const payload = { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) };
    await new Promise((resolve) => {
      this.#writeMessage(payload, () => resolve(undefined));
    });
  }

  async close() {
    this.closed = true;
    this.#failAll(new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, `MCP server '${this.config.name}' closed.`));
    const child = this.child;
    this.child = undefined;
    if (!child) return;
    try {
      child.stdin.end();
    } catch {
      // ignore
    }
    if (child.exitCode === null && !child.signalCode && !child.killed) {
      await killProcessGroup(child, { graceMs: this.graceMs });
    }
  }

  /**
   * @param {JsonRpcRequest} message
   * @param {(err?: Error | null) => void} cb
   */
  #writeMessage(message, cb) {
    try {
      this.child?.stdin.write(`${JSON.stringify(message)}\n`, 'utf8', cb);
    } catch (err) {
      cb(err instanceof Error ? err : new Error(String(err)));
    }
  }

  /**
   * @param {Buffer} chunk
   */
  #onStdout(chunk) {
    if (this.stdoutBuffer.length + chunk.length > this.maxMessageBytes) {
      this.stdoutBuffer = Buffer.alloc(0);
      this.#failAll(
        new McpError(
          MCP_ERROR_CODES.ERR_MCP_RESPONSE_TOO_LARGE,
          `MCP server '${this.config.name}' exceeded max message size (${this.maxMessageBytes} bytes).`
        )
      );
      void this.close();
      return;
    }

    this.stdoutBuffer = Buffer.concat([this.stdoutBuffer, chunk]);
    for (;;) {
      const headerMatch = this.stdoutBuffer
        .toString('latin1', 0, Math.min(this.stdoutBuffer.length, 128))
        .match(/^Content-Length:\s*(\d+)\r?\n\r?\n/i);
      if (headerMatch) {
        const headerByteLen = Buffer.byteLength(headerMatch[0], 'latin1');
        const bodyLen = Number(headerMatch[1]);
        if (!Number.isFinite(bodyLen) || bodyLen < 0 || bodyLen > this.maxMessageBytes) {
          this.stdoutBuffer = Buffer.alloc(0);
          this.#failAll(
            new McpError(
              MCP_ERROR_CODES.ERR_MCP_RESPONSE_TOO_LARGE,
              `MCP server '${this.config.name}' declared oversized Content-Length (${bodyLen} bytes).`
            )
          );
          void this.close();
          return;
        }
        if (this.stdoutBuffer.length < headerByteLen + bodyLen) {
          return;
        }
        const rawJson = this.stdoutBuffer.subarray(headerByteLen, headerByteLen + bodyLen).toString('utf8');
        this.stdoutBuffer = this.stdoutBuffer.subarray(headerByteLen + bodyLen);
        this.#handleJsonLine(rawJson);
        continue;
      }

      const newlineIdx = this.stdoutBuffer.indexOf(0x0a);
      if (newlineIdx === -1) {
        return;
      }
      const line = this.stdoutBuffer.subarray(0, newlineIdx).toString('utf8').trim();
      this.stdoutBuffer = this.stdoutBuffer.subarray(newlineIdx + 1);
      if (!line) continue;
      this.#handleJsonLine(line);
    }
  }

  /**
   * @param {string} line
   */
  #handleJsonLine(line) {
    /** @type {JsonRpcResponse & { method?: string, params?: Record<string, unknown> }} */
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      // If exactly one request is in-flight and server emitted malformed JSON, fail it cleanly.
      if (this.pending.size === 1) {
        const [onlyId, entry] = [...this.pending.entries()][0];
        clearTimeout(entry.timer);
        this.pending.delete(onlyId);
        entry.reject(
          new McpError(
            MCP_ERROR_CODES.ERR_MCP_MALFORMED_MESSAGE,
            `Malformed JSON-RPC message from MCP server '${this.config.name}'.`
          )
        );
      }
      return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return;
    }

    if (typeof parsed.method === 'string') {
      if (parsed.id !== undefined && parsed.id !== null) {
        this.#answerServerRequest(parsed.id, parsed.method);
      } else if (
        parsed.method === 'notifications/tools/list_changed' ||
        parsed.method === 'notifications/resources/list_changed' ||
        parsed.method === 'notifications/prompts/list_changed'
      ) {
        this.onListChanged?.();
      }
      return;
    }

    if (parsed.id !== undefined && parsed.id !== null) {
      const pending = this.pending.get(parsed.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(parsed.id);
      if (parsed.jsonrpc !== undefined && parsed.jsonrpc !== '2.0') {
        pending.reject(
          new McpError(
            MCP_ERROR_CODES.ERR_MCP_MALFORMED_MESSAGE,
            `Invalid JSON-RPC version from MCP server '${this.config.name}'.`
          )
        );
        return;
      }
      if (parsed.error) {
        pending.reject(
          new McpError(
            MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED,
            redactSecrets(parsed.error.message || `MCP error ${parsed.error.code ?? ''}`)
          )
        );
      } else {
        pending.resolve(parsed.result);
      }
    }
  }

  /**
   * @param {number | string} id
   * @param {string} method
   */
  #answerServerRequest(id, method) {
    /** @type {Record<string, unknown>} */
    let response;
    if (method === 'ping') {
      response = { jsonrpc: '2.0', id, result: {} };
    } else if (method === 'roots/list') {
      const uri = `file://${this.defaultCwd.replace(/\\/g, '/')}`;
      response = {
        jsonrpc: '2.0',
        id,
        result: { roots: [{ uri, name: path.basename(this.defaultCwd) || this.defaultCwd }] },
      };
    } else {
      response = {
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not supported by this client: ${method}` },
      };
    }
    try {
      this.child?.stdin.write(`${JSON.stringify(response)}\n`, 'utf8');
    } catch {
      // server is closing
    }
  }

  /**
   * @param {Error} error
   */
  #failAll(error) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(error);
      this.pending.delete(id);
    }
  }
}

/**
 * Streamable HTTP (`http`) and Legacy SSE (`sse`) JSON-RPC 2.0 MCP transport.
 * @implements {McpConnection}
 */
export class HttpMcpConnection {
  /**
   * @param {import('./config.mjs').McpServerConfig} config
   * @param {import('./oauth.mjs').McpOAuthRuntimeProvider | undefined} oauthProvider
   * @param {{ maxResponseBytes?: number }} [options]
   */
  constructor(config, oauthProvider, options = {}) {
    this.config = config;
    this.oauthProvider = oauthProvider;
    this.maxResponseBytes = options.maxResponseBytes ?? DEFAULT_MAX_MCP_MESSAGE_BYTES;

    this.nextId = 1;
    /** @type {string | undefined} */
    this.sessionId = undefined;
    this.postEndpoint = config.url || '';
    this.closed = false;
    /** @type {http.ClientRequest | undefined} */
    this.sseReq = undefined;
    /** @type {Map<number | string, { resolve: (res: JsonRpcResponse) => void, reject: (err: Error) => void, timer: NodeJS.Timeout, cleanupAbort?: () => void }>} */
    this.ssePending = new Map();
    /** @type {Set<http.ClientRequest>} */
    this.activeRequests = new Set();
    /** @type {(() => void) | undefined} */
    this.onListChanged = undefined;
  }

  isAlive() {
    return !this.closed;
  }

  /**
   * @param {AbortSignal} [signal]
   */
  async initialize(signal) {
    if (!this.config.url) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `MCP server '${this.config.name}' has no url.`);
    }
    if (signal?.aborted) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, `MCP connect to '${this.config.name}' cancelled.`);
    }

    let parsedUrl;
    try {
      parsedUrl = new URL(this.config.url);
    } catch {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `Invalid MCP server URL for '${this.config.name}'.`);
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_TRANSPORT_INVALID, `Unsupported MCP URL protocol '${parsedUrl.protocol}'.`);
    }

    this.closed = false;
    this.postEndpoint = this.config.url;
    const timeoutMs = (this.config.timeoutSec || 30) * 1000;

    if (this.config.type === 'sse') {
      await this.#openLegacySseStream(timeoutMs, signal);
    }

    const initResult = /** @type {Record<string, unknown> | undefined} */ (
      await this.request(
        'initialize',
        {
          protocolVersion: '2024-11-05',
          capabilities: {},
          clientInfo: { name: 'perkilo-desktop', version: '0.1.0' },
        },
        timeoutMs,
        signal
      )
    );

    await this.notify('notifications/initialized', {}).catch(() => undefined);
    const serverInfo =
      initResult?.serverInfo && typeof initResult.serverInfo === 'object'
        ? /** @type {{ name?: string, version?: string }} */ (initResult.serverInfo)
        : undefined;
    const capabilities =
      initResult?.capabilities && typeof initResult.capabilities === 'object'
        ? /** @type {Record<string, unknown>} */ (initResult.capabilities)
        : undefined;
    return { serverInfo, capabilities };
  }

  /**
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   * @param {number} [timeoutMs]
   * @param {AbortSignal} [signal]
   * @returns {Promise<unknown>}
   */
  async request(method, params, timeoutMs = (this.config.timeoutSec || 60) * 1000, signal) {
    if (this.closed) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED, `MCP server '${this.config.name}' is closed.`);
    }
    if (signal?.aborted) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, `MCP request '${method}' cancelled.`);
    }

    const id = this.nextId++;
    /** @type {JsonRpcRequest} */
    const payload = { jsonrpc: '2.0', id, method, ...(params !== undefined ? { params } : {}) };

    if (this.config.type === 'sse' && this.sseReq) {
      return this.#requestViaSse(payload, timeoutMs, signal);
    }

    const response = await this.#postJson(payload, timeoutMs, signal);
    if (!response) {
      return {};
    }
    if (response.jsonrpc !== undefined && response.jsonrpc !== '2.0') {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_MALFORMED_MESSAGE, `Invalid JSON-RPC version from '${this.config.name}'.`);
    }
    if (response.error) {
      throw new McpError(
        MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED,
        redactSecrets(response.error.message || `MCP HTTP error ${response.error.code ?? ''}`)
      );
    }
    return response.result;
  }

  /**
   * @param {string} method
   * @param {Record<string, unknown>} [params]
   */
  async notify(method, params) {
    if (this.closed) return;
    /** @type {JsonRpcRequest} */
    const payload = { jsonrpc: '2.0', method, ...(params !== undefined ? { params } : {}) };
    await this.#postJson(payload, 10_000).catch(() => undefined);
  }

  async close() {
    this.closed = true;
    for (const [id, entry] of this.ssePending.entries()) {
      clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      entry.reject(new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, `MCP server '${this.config.name}' closed.`));
      this.ssePending.delete(id);
    }
    if (this.sseReq) {
      try {
        this.sseReq.destroy();
      } catch {
        // ignore
      }
      this.sseReq = undefined;
    }
    for (const req of this.activeRequests) {
      try {
        req.destroy();
      } catch {
        // ignore
      }
    }
    this.activeRequests.clear();
  }

  #hasExplicitAuthHeader() {
    if (!this.config.headers) return false;
    return Object.keys(this.config.headers).some((k) => k.toLowerCase() === 'authorization');
  }

  /**
   * Opens GET SSE stream for legacy SSE transport and waits for `event: endpoint`.
   * @param {number} timeoutMs
   * @param {AbortSignal} [signal]
   * @returns {Promise<void>}
   */
  async #openLegacySseStream(timeoutMs, signal) {
    const explicitAuth = this.#hasExplicitAuthHeader();
    const bearerToken = !explicitAuth && this.oauthProvider
      ? await this.oauthProvider.getAccessToken(this.config.name, this.config.url || '')
      : undefined;

    return new Promise((resolve, reject) => {
      const targetUrl = new URL(/** @type {string} */ (this.config.url));
      const client = targetUrl.protocol === 'https:' ? https : http;
      /** @type {Record<string, string>} */
      const headers = {
        Accept: 'text/event-stream',
        ...(this.config.headers || {}),
      };
      if (bearerToken) {
        headers.Authorization = `Bearer ${bearerToken}`;
      }

      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          req.destroy();
          reject(new McpError(MCP_ERROR_CODES.ERR_MCP_TIMEOUT, `SSE handshake timed out for '${this.config.name}'.`, { retriable: true }));
        }
      }, timeoutMs);

      const onAbort = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          req.destroy();
          reject(new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, `SSE connect cancelled for '${this.config.name}'.`));
        }
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      const req = client.request(
        {
          method: 'GET',
          hostname: targetUrl.hostname,
          port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
          path: `${targetUrl.pathname}${targetUrl.search}`,
          headers,
        },
        (res) => {
          if (res.statusCode && res.statusCode >= 400) {
            clearTimeout(timer);
            signal?.removeEventListener('abort', onAbort);
            if (!settled) {
              settled = true;
              reject(
                new McpError(
                  MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED,
                  `MCP SSE endpoint '${this.config.name}' returned HTTP ${res.statusCode}.`,
                  { httpStatus: res.statusCode }
                )
              );
            }
            res.resume();
            return;
          }

          let buffer = '';
          let currentEvent = 'message';
          /** @type {string[]} */
          let dataLines = [];

          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            if (buffer.length + chunk.length > this.maxResponseBytes) {
              res.destroy();
              this.#failSsePending(
                new McpError(
                  MCP_ERROR_CODES.ERR_MCP_RESPONSE_TOO_LARGE,
                  `MCP SSE stream '${this.config.name}' exceeded max buffer size.`
                )
              );
              return;
            }
            buffer += chunk;
            let idx;
            while ((idx = buffer.indexOf('\n')) !== -1) {
              const rawLine = buffer.slice(0, idx).replace(/\r$/, '');
              buffer = buffer.slice(idx + 1);
              if (rawLine === '') {
                if (dataLines.length > 0) {
                  const data = dataLines.join('\n').trim();
                  const ev = currentEvent;
                  currentEvent = 'message';
                  dataLines = [];
                  if (ev === 'endpoint') {
                    try {
                      const resolved = new URL(data, targetUrl);
                      if (resolved.origin !== targetUrl.origin) {
                        throw new Error('Cross-origin SSE endpoint rejected');
                      }
                      this.postEndpoint = resolved.toString();
                      if (!settled) {
                        settled = true;
                        clearTimeout(timer);
                        signal?.removeEventListener('abort', onAbort);
                        resolve(undefined);
                      }
                    } catch (err) {
                      if (!settled) {
                        settled = true;
                        clearTimeout(timer);
                        signal?.removeEventListener('abort', onAbort);
                        reject(new McpError(MCP_ERROR_CODES.ERR_MCP_MALFORMED_MESSAGE, err instanceof Error ? err.message : String(err)));
                      }
                    }
                  } else if (ev === 'message' && data) {
                    this.#handleSseMessageData(data);
                  }
                } else {
                  currentEvent = 'message';
                }
                continue;
              }
              if (rawLine.startsWith('event:')) {
                currentEvent = rawLine.slice(6).trim() || 'message';
              } else if (rawLine.startsWith('data:')) {
                dataLines.push(rawLine.slice(5).trimStart());
              }
            }
          });

          res.on('end', () => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              signal?.removeEventListener('abort', onAbort);
              reject(new McpError(MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED, `SSE stream closed before endpoint handshake.`));
            }
            this.#failSsePending(
              new McpError(MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED, `SSE stream '${this.config.name}' closed.`)
            );
          });
        }
      );

      this.sseReq = req;
      req.on('error', (err) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(new McpError(MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED, redactSecrets(err.message), { retriable: true }));
        }
        this.#failSsePending(
          new McpError(MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED, redactSecrets(err.message))
        );
      });
      req.end();
    });
  }

  /**
   * @param {string} data
   */
  #handleSseMessageData(data) {
    let parsed;
    try {
      parsed = JSON.parse(data);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    if (typeof parsed.method === 'string') {
      if (
        parsed.method === 'notifications/tools/list_changed' ||
        parsed.method === 'notifications/resources/list_changed' ||
        parsed.method === 'notifications/prompts/list_changed'
      ) {
        this.onListChanged?.();
      }
      return;
    }
    if (parsed.id !== undefined && parsed.id !== null) {
      const pending = this.ssePending.get(parsed.id);
      if (pending) {
        clearTimeout(pending.timer);
        pending.cleanupAbort?.();
        this.ssePending.delete(parsed.id);
        pending.resolve(parsed);
      }
    }
  }

  /**
   * @param {Error} err
   */
  #failSsePending(err) {
    for (const [id, entry] of this.ssePending.entries()) {
      clearTimeout(entry.timer);
      entry.cleanupAbort?.();
      entry.reject(err);
      this.ssePending.delete(id);
    }
  }

  /**
   * @param {JsonRpcRequest} payload
   * @param {number} timeoutMs
   * @param {AbortSignal} [signal]
   * @returns {Promise<unknown>}
   */
  async #requestViaSse(payload, timeoutMs, signal) {
    const id = /** @type {number | string} */ (payload.id);
    const waitPromise = new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const entry = this.ssePending.get(id);
        entry?.cleanupAbort?.();
        this.ssePending.delete(id);
        reject(new McpError(MCP_ERROR_CODES.ERR_MCP_TIMEOUT, `MCP SSE request '${payload.method}' timed out.`, { retriable: true }));
      }, timeoutMs);

      /** @type {() => void} */
      let cleanupAbort = () => {};
      if (signal) {
        const onAbort = () => {
          clearTimeout(timer);
          this.ssePending.delete(id);
          reject(new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, `MCP SSE request '${payload.method}' cancelled.`));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        cleanupAbort = () => signal.removeEventListener('abort', onAbort);
      }

      this.ssePending.set(id, { resolve, reject, timer, cleanupAbort });
    });

    const postRes = await this.#postJson(payload, timeoutMs, signal).catch((err) => {
      const pending = this.ssePending.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        pending.cleanupAbort?.();
        this.ssePending.delete(id);
      }
      throw err;
    });

    if (postRes && (postRes.result !== undefined || postRes.error !== undefined)) {
      const pending = this.ssePending.get(id);
      if (pending) {
        clearTimeout(pending.timer);
        pending.cleanupAbort?.();
        this.ssePending.delete(id);
      }
      if (postRes.error) {
        throw new McpError(
          MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED,
          redactSecrets(postRes.error.message || `MCP SSE error ${postRes.error.code ?? ''}`)
        );
      }
      return postRes.result;
    }

    const sseMsg = await waitPromise;
    if (sseMsg.error) {
      throw new McpError(
        MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED,
        redactSecrets(sseMsg.error.message || `MCP SSE error ${sseMsg.error.code ?? ''}`)
      );
    }
    return sseMsg.result;
  }

  /**
   * @param {JsonRpcRequest} payload
   * @param {number} timeoutMs
   * @param {AbortSignal} [signal]
   * @returns {Promise<JsonRpcResponse | undefined>}
   */
  async #postJson(payload, timeoutMs, signal) {
    const explicitAuth = this.#hasExplicitAuthHeader();
    const initialToken =
      !explicitAuth && this.oauthProvider
        ? await this.oauthProvider.getAccessToken(this.config.name, this.postEndpoint)
        : undefined;
    try {
      return await this.#postJsonOnce(payload, timeoutMs, initialToken, signal);
    } catch (err) {
      const status = err && typeof err === 'object' && 'httpStatus' in err ? err.httpStatus : undefined;
      if (status === 401 && !explicitAuth && this.oauthProvider) {
        const refreshedToken = await this.oauthProvider.onUnauthorized(this.config.name, this.postEndpoint);
        if (refreshedToken) {
          this.sessionId = undefined;
          return this.#postJsonOnce(payload, timeoutMs, refreshedToken, signal);
        }
      }
      throw err;
    }
  }

  /**
   * @param {JsonRpcRequest} payload
   * @param {number} timeoutMs
   * @param {string | undefined} bearerToken
   * @param {AbortSignal} [signal]
   * @returns {Promise<JsonRpcResponse | undefined>}
   */
  #postJsonOnce(payload, timeoutMs, bearerToken, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, `MCP HTTP request '${payload.method}' cancelled.`));
        return;
      }

      let targetUrl;
      try {
        targetUrl = new URL(this.postEndpoint);
      } catch {
        reject(new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `Invalid MCP server URL: ${this.postEndpoint}`));
        return;
      }

      const body = JSON.stringify(payload);
      const client = targetUrl.protocol === 'https:' ? https : http;
      /** @type {Record<string, string | number>} */
      const headers = {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        'Content-Length': Buffer.byteLength(body),
        ...(this.config.headers || {}),
      };
      if (bearerToken) {
        headers.Authorization = `Bearer ${bearerToken}`;
      }
      if (this.sessionId) {
        headers['Mcp-Session-Id'] = this.sessionId;
      }

      let settled = false;
      /** @param {Error} err */
      const fail = (err) => {
        if (!settled) {
          settled = true;
          this.activeRequests.delete(req);
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        }
      };

      const onAbort = () => {
        req.destroy();
        fail(new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, `MCP HTTP request '${payload.method}' cancelled.`));
      };

      const req = client.request(
        {
          method: 'POST',
          hostname: targetUrl.hostname,
          port: targetUrl.port || (targetUrl.protocol === 'https:' ? 443 : 80),
          path: `${targetUrl.pathname}${targetUrl.search}`,
          headers,
          timeout: timeoutMs,
        },
        (res) => {
          const sid = res.headers['mcp-session-id'];
          if (typeof sid === 'string' && sid.trim()) {
            this.sessionId = sid.trim();
          }
          /** @type {Buffer[]} */
          const chunks = [];
          let totalBytes = 0;

          res.on('data', (chunk) => {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            totalBytes += buf.length;
            if (totalBytes > this.maxResponseBytes) {
              res.destroy();
              req.destroy();
              fail(
                new McpError(
                  MCP_ERROR_CODES.ERR_MCP_RESPONSE_TOO_LARGE,
                  `MCP server '${this.config.name}' response exceeded max size (${this.maxResponseBytes} bytes).`
                )
              );
              return;
            }
            chunks.push(buf);
          });

          res.on('end', () => {
            if (settled) return;
            settled = true;
            this.activeRequests.delete(req);
            signal?.removeEventListener('abort', onAbort);

            const raw = Buffer.concat(chunks).toString('utf8');
            if (res.statusCode && res.statusCode >= 400) {
              reject(
                new McpError(
                  MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED,
                  `MCP server '${this.config.name}' returned HTTP ${res.statusCode}: ${redactSecrets(raw.slice(0, 300))}`,
                  { httpStatus: res.statusCode }
                )
              );
              return;
            }

            const trimmed = raw.trim();
            if (!trimmed) {
              resolve(undefined);
              return;
            }

            const contentType = String(res.headers['content-type'] || '').toLowerCase();
            if (contentType.includes('text/event-stream') || trimmed.startsWith('event:') || trimmed.startsWith('data:')) {
              const dataLines = trimmed
                .split(/\r?\n/)
                .filter((line) => line.startsWith('data:'))
                .map((line) => line.replace(/^data:\s?/, '').trim())
                .filter(Boolean);
              for (let i = dataLines.length - 1; i >= 0; i -= 1) {
                try {
                  const parsed = /** @type {JsonRpcResponse} */ (JSON.parse(dataLines[i]));
                  if (parsed && (parsed.result !== undefined || parsed.error !== undefined)) {
                    resolve(parsed);
                    return;
                  }
                } catch {
                  // try earlier line
                }
              }
              resolve(undefined);
              return;
            }

            try {
              resolve(/** @type {JsonRpcResponse} */ (JSON.parse(trimmed)));
            } catch (err) {
              reject(
                new McpError(
                  MCP_ERROR_CODES.ERR_MCP_MALFORMED_MESSAGE,
                  `Invalid JSON from MCP server '${this.config.name}': ${err instanceof Error ? err.message : String(err)}`
                )
              );
            }
          });
        }
      );

      this.activeRequests.add(req);
      signal?.addEventListener('abort', onAbort, { once: true });

      req.on('error', (err) => {
        fail(new McpError(MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED, redactSecrets(err.message), { retriable: true }));
      });
      req.on('timeout', () => {
        req.destroy();
        fail(new McpError(MCP_ERROR_CODES.ERR_MCP_TIMEOUT, `MCP HTTP request '${payload.method}' timed out.`, { retriable: true }));
      });
      req.write(body);
      req.end();
    });
  }
}
