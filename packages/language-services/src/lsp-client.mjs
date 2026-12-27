import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  DEFAULT_EXT_TO_LANG,
  lspUriKey,
  normalizeExt,
  pathToUri,
} from './lsp-config.mjs';

/**
 * Stdio JSON-RPC 2.0 LSP client (`Content-Length` framing) with document version tracking,
 * cancellation via AbortSignal, request timeouts, and clean process teardown.
 */
export class StdioLspClient {
  /**
   * @param {import('./lsp-config.mjs').parseServerEntry extends (...args: any) => infer R ? NonNullable<R> : never} config
   * @param {string} cwd
   * @param {{ requestTimeoutMs?: number, spawnFn?: typeof spawn }} [options]
   */
  constructor(config, cwd, options = {}) {
    this.config = config;
    this.cwd = cwd;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 15_000;
    this.spawnFn = options.spawnFn ?? spawn;

    /** @type {import('node:child_process').ChildProcessWithoutNullStreams | undefined} */
    this.child = undefined;
    this.buffer = Buffer.alloc(0);
    this.nextId = 1;
    /** @type {Map<number, { resolve: (val: any) => void, reject: (err: Error) => void, timer: NodeJS.Timeout }>} */
    this.pending = new Map();
    /** @type {Map<string, { version: number, text: string }>} */
    this.openedVersions = new Map();
    /** @type {Map<string, any[]>} */
    this.publishedDiagnostics = new Map();
    /** @type {Map<string, Array<() => void>>} */
    this.diagnosticWaiters = new Map();
    /** @type {Map<string, string>} */
    this.sentUris = new Map();
    /** @type {Map<string, string>} */
    this.diagnosticUris = new Map();
    /** @type {Promise<void> | undefined} */
    this.initPromise = undefined;
    this.closed = false;
    this.supportsPullDiagnostics = false;
  }

  /**
   * @returns {Promise<void>}
   */
  async ensureInitialized() {
    if (this.closed) {
      throw new Error(`LSP server '${this.config.name}' is closed.`);
    }
    if (this.initPromise) {
      return this.initPromise;
    }
    this.initPromise = this.#startAndInitialize();
    try {
      await this.initPromise;
    } catch (err) {
      this.initPromise = undefined;
      throw err;
    }
  }

  async #startAndInitialize() {
    const child = /** @type {import('node:child_process').ChildProcessWithoutNullStreams} */ (
      this.spawnFn(this.config.command, this.config.args, {
        cwd: this.cwd,
        env: { ...process.env, ...(this.config.env || {}) },
        stdio: ['pipe', 'pipe', 'pipe'],
      })
    );
    this.child = child;
    let stderrTail = '';
    child.stderr?.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-2000);
    });
    child.stdout?.on('data', (chunk) => this.#onStdout(chunk));
    child.on('error', (err) => {
      this.#rejectAll(new Error(`LSP server '${this.config.name}' failed to start: ${err.message}`));
    });
    child.on('close', (code) => {
      if (!this.closed) {
        this.#rejectAll(
          new Error(
            `LSP server '${this.config.name}' exited unexpectedly (code ${code ?? 'null'})${
              stderrTail.trim() ? `: ${stderrTail.trim()}` : ''
            }`
          )
        );
      }
    });

    const rootUri = pathToUri(this.cwd);
    const initRes = await this.request('initialize', {
      processId: process.pid,
      rootPath: this.cwd,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: path.basename(this.cwd) || 'workspace' }],
      initializationOptions: this.config.initializationOptions || {},
      capabilities: {
        textDocument: {
          synchronization: { didSave: true },
          definition: { dynamicRegistration: false, linkSupport: true },
          references: { dynamicRegistration: false },
          hover: { dynamicRegistration: false, contentFormat: ['markdown', 'plaintext'] },
          publishDiagnostics: { relatedInformation: true },
          diagnostic: { dynamicRegistration: false },
        },
      },
    });
    this.supportsPullDiagnostics = Boolean(initRes?.capabilities?.diagnosticProvider);
    this.notify('initialized', {});
  }

  /**
   * Synchronizes an open or disk document with the LSP server.
   * Uses `overrideText` when syncing unsaved dirty buffers from DocumentService.
   *
   * @param {string} absPath
   * @param {{ text?: string, version?: number }} [options]
   * @returns {Promise<string>}
   */
  async syncDocument(absPath, options = {}) {
    await this.ensureInitialized();
    const uri = pathToUri(absPath);
    const key = lspUriKey(uri);
    this.sentUris.set(key, uri);
    this.diagnosticUris.set(key, uri);

    const text =
      typeof options.text === 'string'
        ? options.text
        : await fs.promises.readFile(absPath, 'utf8');
    const ext = normalizeExt(path.extname(absPath));
    const languageId =
      this.config.extensionToLanguage[ext] ||
      DEFAULT_EXT_TO_LANG[ext] ||
      this.config.languageId ||
      'plaintext';

    const prev = this.openedVersions.get(uri);
    if (!prev) {
      this.publishedDiagnostics.delete(key);
      const ver = Number.isFinite(options.version) ? Number(options.version) : 1;
      this.openedVersions.set(uri, { version: ver, text });
      this.notify('textDocument/didOpen', {
        textDocument: { uri, languageId, version: ver, text },
      });
    } else if (prev.text !== text || (options.version && options.version > prev.version)) {
      this.publishedDiagnostics.delete(key);
      const nextVer =
        options.version && options.version > prev.version ? options.version : prev.version + 1;
      this.openedVersions.set(uri, { version: nextVer, text });
      this.notify('textDocument/didChange', {
        textDocument: { uri, version: nextVer },
        contentChanges: [{ text }],
      });
    }
    return uri;
  }

  /**
   * @param {string} absPath
   */
  closeDocument(absPath) {
    const uri = pathToUri(absPath);
    if (this.openedVersions.has(uri)) {
      this.openedVersions.delete(uri);
      this.notify('textDocument/didClose', { textDocument: { uri } });
    }
  }

  /**
   * @param {string} uri
   * @param {number} [settleMs]
   * @returns {Promise<any[]>}
   */
  async getDiagnosticsForUri(uri, settleMs = 250) {
    await this.ensureInitialized();
    if (this.supportsPullDiagnostics) {
      try {
        const pull = await this.request('textDocument/diagnostic', {
          textDocument: { uri },
        });
        if (pull && Array.isArray(pull.items)) {
          return pull.items;
        }
      } catch {
        // Fallback to push publishDiagnostics
      }
    }

    const key = lspUriKey(uri);
    if (!this.publishedDiagnostics.has(key) && settleMs > 0) {
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, settleMs);
        const list = this.diagnosticWaiters.get(key) || [];
        list.push(() => {
          clearTimeout(timer);
          resolve(undefined);
        });
        this.diagnosticWaiters.set(key, list);
      });
    }
    return this.publishedDiagnostics.get(key) || [];
  }

  /**
   * @param {string} method
   * @param {unknown} params
   * @param {AbortSignal} [signal]
   * @returns {Promise<any>}
   */
  request(method, params, signal) {
    if (!this.child || this.closed) {
      return Promise.reject(new Error(`LSP server '${this.config.name}' is not running.`));
    }
    if (signal?.aborted) {
      return Promise.reject(new Error(`LSP request '${method}' was cancelled.`));
    }
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params });
    const frame = `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`;
    return new Promise((resolve, reject) => {
      const cleanupAbort = () => {
        signal?.removeEventListener('abort', onAbort);
      };
      const onAbort = () => {
        clearTimeout(timer);
        this.pending.delete(id);
        this.notify('$/cancelRequest', { id });
        reject(new Error(`LSP request '${method}' was cancelled.`));
      };
      const timer = setTimeout(() => {
        cleanupAbort();
        this.pending.delete(id);
        reject(
          new Error(
            `LSP request '${method}' timed out after ${this.requestTimeoutMs}ms on '${this.config.name}'.`
          )
        );
      }, this.requestTimeoutMs);

      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: (val) => {
          cleanupAbort();
          resolve(val);
        },
        reject: (err) => {
          cleanupAbort();
          reject(err);
        },
        timer,
      });

      this.child?.stdin.write(frame, 'utf8', (err) => {
        if (err) {
          cleanupAbort();
          clearTimeout(timer);
          this.pending.delete(id);
          reject(err);
        }
      });
    });
  }

  /**
   * @param {string} method
   * @param {unknown} params
   */
  notify(method, params) {
    if (!this.child || this.closed) return;
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params });
    const frame = `Content-Length: ${Buffer.byteLength(payload, 'utf8')}\r\n\r\n${payload}`;
    try {
      this.child.stdin.write(frame, 'utf8');
    } catch {
      // Ignore broken pipe
    }
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    const child = this.child;
    this.child = undefined;
    this.#rejectAll(new Error(`LSP server '${this.config.name}' closed.`));
    if (!child) return;

    try {
      const shutdownPayload = JSON.stringify({
        jsonrpc: '2.0',
        id: this.nextId++,
        method: 'shutdown',
        params: null,
      });
      const exitPayload = JSON.stringify({
        jsonrpc: '2.0',
        method: 'exit',
        params: null,
      });
      child.stdin.write(
        `Content-Length: ${Buffer.byteLength(shutdownPayload, 'utf8')}\r\n\r\n${shutdownPayload}` +
          `Content-Length: ${Buffer.byteLength(exitPayload, 'utf8')}\r\n\r\n${exitPayload}`,
        'utf8'
      );
      child.stdin.end();
    } catch {
      // Ignore
    }

    if (child.exitCode === null && !child.killed) {
      await new Promise((resolve) => {
        const termTimer = setTimeout(() => {
          try {
            child.kill('SIGTERM');
          } catch {
            // Ignore
          }
          const killTimer = setTimeout(() => {
            try {
              if (child.exitCode === null) {
                child.kill('SIGKILL');
              }
            } catch {
              // Ignore
            }
            resolve(undefined);
          }, 200);
          child.once('close', () => {
            clearTimeout(killTimer);
            resolve(undefined);
          });
        }, 200);

        child.once('close', () => {
          clearTimeout(termTimer);
          resolve(undefined);
        });
      });
    }
  }

  /**
   * @param {Buffer} chunk
   */
  #onStdout(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (true) {
      const headerEnd = this.buffer.indexOf('\r\n\r\n');
      if (headerEnd === -1) return;
      const headerText = this.buffer.slice(0, headerEnd).toString('ascii');
      const match = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        this.buffer = this.buffer.slice(headerEnd + 4);
        continue;
      }
      const contentLength = Number(match[1]);
      const totalFrameLen = headerEnd + 4 + contentLength;
      if (this.buffer.length < totalFrameLen) {
        return;
      }
      const bodyStr = this.buffer.slice(headerEnd + 4, totalFrameLen).toString('utf8');
      this.buffer = this.buffer.slice(totalFrameLen);
      try {
        const msg = JSON.parse(bodyStr);
        this.#handleMessage(msg);
      } catch {
        // Ignore malformed JSON frame
      }
    }
  }

  /**
   * @param {any} msg
   */
  #handleMessage(msg) {
    if (msg.id !== undefined && typeof msg.method === 'string') {
      let result = null;
      if (msg.method === 'workspace/configuration') {
        const items = Array.isArray(msg.params?.items) ? msg.params.items : [];
        result = items.map(() => ({}));
      } else if (msg.method === 'workspace/workspaceFolders') {
        result = [{ uri: pathToUri(this.cwd), name: path.basename(this.cwd) || 'workspace' }];
      }
      const response = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result });
      const frame = `Content-Length: ${Buffer.byteLength(response, 'utf8')}\r\n\r\n${response}`;
      try {
        this.child?.stdin.write(frame, 'utf8');
      } catch {
        // Ignore
      }
      return;
    }

    if (msg.id !== undefined) {
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.error) {
        entry.reject(new Error(msg.error.message || `LSP error ${msg.error.code}`));
      } else {
        entry.resolve(msg.result);
      }
      return;
    }

    if (msg.method === 'textDocument/publishDiagnostics' && msg.params?.uri) {
      const uri = String(msg.params.uri);
      const key = lspUriKey(uri);
      if (!this.diagnosticUris.has(key)) {
        this.diagnosticUris.set(key, this.sentUris.get(key) ?? uri);
      }
      const diagnostics = Array.isArray(msg.params.diagnostics) ? msg.params.diagnostics : [];
      this.publishedDiagnostics.set(key, diagnostics);
      const waiters = this.diagnosticWaiters.get(key);
      if (waiters) {
        this.diagnosticWaiters.delete(key);
        waiters.forEach((fn) => fn());
      }
    }
  }

  /**
   * @param {Error} err
   */
  #rejectAll(err) {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      this.pending.delete(id);
      entry.reject(err);
    }
    for (const waiters of this.diagnosticWaiters.values()) {
      waiters.forEach((fn) => fn());
    }
    this.diagnosticWaiters.clear();
  }
}
