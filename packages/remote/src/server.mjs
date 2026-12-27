import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as path from 'node:path';
import { killProcessGroup } from '@perkilo/host-processes';
import { resolveRealPathSafe, resolveWorkspacePath } from '@perkilo/policy';
import { redactSecrets } from '@perkilo/protocol';
import { REMOTE_ERROR_CODES, RemoteError } from './errors.mjs';
import { BidirectionalRpcPeer } from './rpc-peer.mjs';
import {
  REMOTE_PROTOCOL_VERSION,
  verifyBearerTokenConstantTime,
} from './validation.mjs';
import { WsStreamAdapter } from './ws-codec.mjs';

const WS_MAGIC_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const DEFAULT_CAPABILITIES = Object.freeze([
  'host/readFile',
  'host/writeFile',
  'host/deleteFile',
  'host/runCommand',
  'host/abortCommand',
  'lsp/query',
  'session/run',
  'session/abort',
]);

/**
 * Resolves and verifies a workspace-local path against symlink escapes.
 * @param {string} cwd
 * @param {string} rawPath
 * @returns {string}
 */
function resolveSafeRemotePath(cwd, rawPath) {
  const abs = resolveWorkspacePath(cwd, String(rawPath || ''));
  const canonicalRoot = resolveRealPathSafe(cwd) || path.resolve(cwd);
  if (fs.existsSync(abs)) {
    const realTarget = resolveRealPathSafe(abs);
    if (!realTarget || (realTarget !== canonicalRoot && !realTarget.startsWith(canonicalRoot + path.sep))) {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_POLICY_DENIED,
        `Path "${rawPath}" escapes remote workspace root.`
      );
    }
    return realTarget;
  }
  const parentDir = path.dirname(abs);
  if (fs.existsSync(parentDir)) {
    const realParent = resolveRealPathSafe(parentDir);
    if (!realParent || (realParent !== canonicalRoot && !realParent.startsWith(canonicalRoot + path.sep))) {
      throw new RemoteError(
        REMOTE_ERROR_CODES.ERR_REMOTE_POLICY_DENIED,
        `Parent directory of "${rawPath}" escapes remote workspace root.`
      );
    }
  }
  return abs;
}

/**
 * Executes a shell command on the remote node with `detached: true` on POSIX
 * and `killProcessGroup` cleanup on abort/timeout.
 * @param {string} command
 * @param {string} cmdCwd
 * @param {{ signal: AbortSignal, timeoutMs: number, onOutput?: (chunk: string) => void }} options
 * @returns {Promise<{ exitCode: number | null, output: string, timedOut: boolean, aborted: boolean }>}
 */
function runRemoteShellCommand(command, cmdCwd, options) {
  return new Promise((resolve) => {
    if (options.signal.aborted) {
      resolve({ exitCode: null, output: '', timedOut: false, aborted: true });
      return;
    }

    const shell = process.platform === 'win32' ? process.env.ComSpec || 'cmd.exe' : '/bin/sh';
    const args = process.platform === 'win32' ? ['/d', '/s', '/c', command] : ['-lc', command];
    const child = spawn(shell, args, {
      cwd: cmdCwd,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;

    /** @param {number | null} exitCode */
    const finish = (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      resolve({ exitCode, output, timedOut, aborted });
    };

    const terminate = () => {
      if (child.pid) {
        try {
          void killProcessGroup(child);
        } catch {
          try {
            child.kill('SIGTERM');
          } catch {
            // ignore
          }
        }
      }
    };

    const onAbort = () => {
      aborted = true;
      terminate();
    };

    options.signal.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      timedOut = true;
      terminate();
    }, Math.max(50, options.timeoutMs || 120_000));
    timer.unref?.();

    /** @param {Buffer | string} chunk */
    const append = (chunk) => {
      const text = chunk.toString('utf8');
      output += text;
      options.onOutput?.(text);
    };

    child.stdout?.on('data', append);
    child.stderr?.on('data', append);
    child.on('error', (err) => {
      output += String(err?.message || err);
      finish(1);
    });
    child.on('close', (code) => {
      finish(code);
    });
  });
}

/**
 * Starts a `pcode serve`-compatible remote core daemon over Unix domain socket (`0600`)
 * and/or WebSocket (`ws://127.0.0.1` or `wss://` with TLS) protected by constant-time bearer auth.
 *
 * Security invariants:
 * - No Perplexity credentials, cookies, or AccountManager exist on the server.
 * - `session/run` reverse-proxies `llm/complete` back to the local client.
 * - Project files cannot grant tool execution privileges.
 *
 * Adapted from PerplexiCode-Kilo `src/core/remoteCore.ts` (`startRemoteCoreServer`).
 *
 * @param {{
 *   cwd: string,
 *   token: string,
 *   nodeId?: string,
 *   socketPath?: string,
 *   host?: string,
 *   port?: number,
 *   tls?: { key: string | Buffer, cert: string | Buffer },
 *   protocolVersion?: string,
 *   serverVersion?: string,
 *   capabilities?: string[],
 *   lspHandler?: (req: Record<string, unknown>) => Promise<string>,
 *   sessionHandler?: (params: {
 *     runId: string,
 *     prompt: string,
 *     mode: string,
 *     baseModelId?: string,
 *     signal: AbortSignal,
 *     complete: (req: Record<string, unknown>) => Promise<Record<string, unknown>>,
 *     ask: (payload: Record<string, unknown>) => Promise<{ response: 'yes' | 'no' | 'message', text?: string }>,
 *     emitEvent: (event: unknown) => void,
 *     emitMessage: (message: unknown) => void,
 *   }) => Promise<Record<string, unknown>>,
 *   log?: (line: string) => void,
 * }} options
 */
export async function startRemoteCoreServer(options) {
  if (!options.token || options.token.trim().length < 8) {
    throw new RemoteError(
      REMOTE_ERROR_CODES.ERR_REMOTE_AUTH_FAILED,
      'Remote core server requires a bearer token of at least 8 characters.'
    );
  }
  if (!options.socketPath && options.port === undefined) {
    throw new RemoteError(
      REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT,
      'Specify socketPath and/or port for startRemoteCoreServer.'
    );
  }

  const cwd = resolveRealPathSafe(path.resolve(options.cwd)) || path.resolve(options.cwd);
  const nodeId = options.nodeId || `node_${createHash('sha256').update(`${cwd}:${randomUUID()}`).digest('hex').slice(0, 16)}`;
  const protocolVersion = options.protocolVersion || REMOTE_PROTOCOL_VERSION;
  const serverVersion = options.serverVersion || '0.1.0';
  const capabilities = options.capabilities ? [...options.capabilities] : [...DEFAULT_CAPABILITIES];

  /** @type {Set<BidirectionalRpcPeer>} */
  const activePeers = new Set();
  /** @type {Map<string, AbortController>} */
  const runningCommands = new Map();
  /** @type {Map<string, AbortController>} */
  const runningSessions = new Map();
  /** @type {string[]} */
  const wireAudit = [];
  /** @type {string[]} */
  const logs = [];

  /** @param {string} line */
  const logLine = (line) => {
    const safe = redactSecrets(line);
    logs.push(safe);
    if (logs.length > 500) logs.shift();
    options.log?.(safe);
  };

  /**
   * @param {string} raw
   */
  const recordAudit = (raw) => {
    const sanitized = raw.replace(/"token"\s*:\s*"[^"]*"/g, '"token":"[BEARER_REDACTED]"');
    wireAudit.push(sanitized);
    if (wireAudit.length > 500) wireAudit.shift();
  };

  /**
   * @param {(jsonText: string) => void} sendLine
   * @param {() => void} closeUnderlying
   * @param {boolean} preAuthenticated
   */
  const attachSessionPeer = (sendLine, closeUnderlying, preAuthenticated) => {
    let authenticated = preAuthenticated;
    /** @type {{ current: BidirectionalRpcPeer | undefined }} */
    const peerRef = { current: undefined };

    const infoPayload = () => ({
      nodeId,
      protocolVersion,
      serverVersion,
      cwd,
      pid: process.pid,
      platform: process.platform,
      capabilities,
    });

    /**
     * @param {string} method
     * @param {any} params
     * @returns {Promise<any>}
     */
    const handleMethod = async (method, params) => {
      if (method === 'auth') {
        const candidate = typeof params?.token === 'string' ? params.token : undefined;
        if (!verifyBearerTokenConstantTime(options.token, candidate)) {
          logLine('[remote-server] Rejected connection: invalid bearer token.');
          setTimeout(() => peerRef.current?.close(), 10);
          throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_AUTH_FAILED, 'Unauthorized: invalid bearer token.');
        }
        authenticated = true;
        return {
          authenticated: true,
          ...infoPayload(),
        };
      }

      if (!authenticated) {
        logLine(`[remote-server] Rejected unauthenticated call to "${method}".`);
        setTimeout(() => peerRef.current?.close(), 10);
        throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_AUTH_FAILED, 'Unauthorized: authenticate first.');
      }

      switch (method) {
        case 'daemon/info':
          return infoPayload();

        case 'host/readFile': {
          const abs = resolveSafeRemotePath(cwd, String(params?.path || ''));
          const content = fs.readFileSync(abs, 'utf8');
          return { content };
        }

        case 'host/writeFile': {
          const abs = resolveSafeRemotePath(cwd, String(params?.path || ''));
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, String(params?.content ?? ''), 'utf8');
          return { ok: true };
        }

        case 'host/deleteFile': {
          const abs = resolveSafeRemotePath(cwd, String(params?.path || ''));
          if (fs.existsSync(abs)) {
            fs.unlinkSync(abs);
          }
          return { ok: true };
        }

        case 'host/runCommand': {
          const cmdId = String(params?.commandId || randomBytes(8).toString('hex'));
          const cmdCwd = params?.cwd ? resolveSafeRemotePath(cwd, String(params.cwd)) : cwd;
          const timeoutMs = Number(params?.timeoutMs ?? 120_000);
          const ac = new AbortController();
          runningCommands.set(cmdId, ac);
          try {
            return await runRemoteShellCommand(String(params?.command || ''), cmdCwd, {
              signal: ac.signal,
              timeoutMs,
              onOutput: (chunk) => {
                peer.notify('command/output', { commandId: cmdId, chunk });
              },
            });
          } finally {
            runningCommands.delete(cmdId);
          }
        }

        case 'host/abortCommand': {
          const cmdId = String(params?.commandId || '');
          const ac = runningCommands.get(cmdId);
          if (ac) {
            ac.abort();
            return { aborted: true };
          }
          return { aborted: false };
        }

        case 'lsp/query': {
          if (options.lspHandler) {
            const text = await options.lspHandler(params || {});
            return { text };
          }
          return { text: 'No LSP servers configured on remote node.' };
        }

        case 'session/run': {
          const runId = String(params?.runId || randomBytes(8).toString('hex'));
          const prompt = String(params?.prompt || '');
          const mode = String(params?.mode || 'code');
          const ac = new AbortController();
          runningSessions.set(runId, ac);

          /** @param {Record<string, unknown>} req */
          const complete = async (req) => {
            return peer.call('llm/complete', {
              runId,
              fullPrompt: req.fullPrompt,
              followUpPrompt: req.followUpPrompt,
              thread: req.thread,
              baseModelId: req.baseModelId || params?.baseModelId,
              thinking: Boolean(req.thinking ?? params?.thinking),
              webSearch: Boolean(req.webSearch ?? params?.webSearch),
              computeMode: req.computeMode ?? params?.computeMode,
              stopOnFallback: Boolean(req.stopOnFallback),
            });
          };

          /** @param {Record<string, unknown>} payload */
          const ask = async (payload) => {
            return peer.call('session/ask', {
              runId,
              ...payload,
            });
          };

          try {
            if (options.sessionHandler) {
              return await options.sessionHandler({
                runId,
                prompt,
                mode,
                baseModelId: params?.baseModelId,
                signal: ac.signal,
                complete,
                ask,
                /** @param {unknown} event */
                emitEvent: (event) => peer.notify('session/event', { runId, event }),
                /** @param {unknown} message */
                emitMessage: (message) => peer.notify('session/message', { runId, message }),
              });
            }
            // Default echo/proxy session loop: delegates completion to local client without auto-approving mutations
            const completion = await complete({ fullPrompt: prompt });
            return {
              runId,
              outcome: ac.signal.aborted ? 'cancelled' : 'completed',
              text: String(completion?.text || ''),
              modelLabel: completion?.modelLabel,
            };
          } finally {
            runningSessions.delete(runId);
          }
        }

        case 'session/abort': {
          const runId = String(params?.runId || '');
          const ac = runningSessions.get(runId);
          if (ac) {
            ac.abort();
            return { aborted: true };
          }
          return { aborted: false };
        }

        default:
          throw new RemoteError(REMOTE_ERROR_CODES.ERR_REMOTE_RPC, `Unknown remote core RPC method '${method}'.`);
      }
    };

    const peer = new BidirectionalRpcPeer(sendLine, closeUnderlying, handleMethod);
    peerRef.current = peer;
    activePeers.add(peer);
    return peer;
  };

  /** @type {net.Server | undefined} */
  let unixServer;
  /** @type {http.Server | https.Server | undefined} */
  let httpServer;
  /** @type {number | undefined} */
  let boundPort;
  const bindHost = options.host || '127.0.0.1';
  const socketPath = options.socketPath ? path.resolve(options.socketPath) : undefined;

  if (socketPath) {
    fs.mkdirSync(path.dirname(socketPath), { recursive: true, mode: 0o700 });
    if (fs.existsSync(socketPath)) {
      const stat = fs.lstatSync(socketPath);
      if (stat.isSocket()) {
        fs.unlinkSync(socketPath);
      } else {
        throw new Error(`Refusing to overwrite non-socket file at ${socketPath}`);
      }
    }

    unixServer = net.createServer((socket) => {
      let buf = '';
      const peer = attachSessionPeer(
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
        false
      );

      socket.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        let nl = buf.indexOf('\n');
        while (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line) {
            recordAudit(line);
            void peer.handleIncomingText(line);
          }
          nl = buf.indexOf('\n');
        }
      });

      const cleanup = () => {
        activePeers.delete(peer);
        peer.handleTransportClosed();
      };
      socket.on('close', cleanup);
      socket.on('error', cleanup);
    });

    await new Promise((resolve, reject) => {
      unixServer?.once('error', reject);
      unixServer?.listen(socketPath, () => {
        try {
          fs.chmodSync(socketPath, 0o600);
        } catch {
          // ignore on platforms without unix socket chmod
        }
        resolve(undefined);
      });
    });
  }

  if (options.port !== undefined) {
    /** @type {(req: http.IncomingMessage, res: http.ServerResponse) => void} */
    const requestHandler = (req, res) => {
      if (req.url === '/healthz') {
        const authHeader = String(req.headers.authorization || '');
        const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        if (!verifyBearerTokenConstantTime(options.token, bearer)) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Unauthorized' }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, nodeId, protocolVersion, serverVersion, cwd }));
        return;
      }
      res.writeHead(426, { 'Content-Type': 'text/plain' });
      res.end('Upgrade Required (WebSocket)');
    };

    httpServer = options.tls
      ? https.createServer({ key: options.tls.key, cert: options.tls.cert }, requestHandler)
      : http.createServer(requestHandler);

    httpServer.on('upgrade', (req, socket, head) => {
      const authHeader = String(req.headers.authorization || '');
      const bearer = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : String(req.headers['x-pcode-token'] || '').trim();

      if (!verifyBearerTokenConstantTime(options.token, bearer)) {
        logLine('[remote-server] Rejected WebSocket upgrade: invalid bearer token.');
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 12\r\n\r\nUnauthorized');
        socket.destroy();
        return;
      }

      const wsKey = String(req.headers['sec-websocket-key'] || '').trim();
      const upgradeHeader = String(req.headers.upgrade || '').toLowerCase();
      if (!wsKey || upgradeHeader !== 'websocket') {
        socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      const accept = createHash('sha1').update(wsKey + WS_MAGIC_GUID, 'ascii').digest('base64');
      socket.write(
        [
          'HTTP/1.1 101 Switching Protocols',
          'Upgrade: websocket',
          'Connection: Upgrade',
          `Sec-WebSocket-Accept: ${accept}`,
          '\r\n',
        ].join('\r\n')
      );

      /** @type {{ current: WsStreamAdapter | undefined }} */
      const wsRef = { current: undefined };
      const peer = attachSessionPeer(
        (jsonText) => wsRef.current?.sendText(jsonText),
        () => wsRef.current?.close(),
        true
      );
      wsRef.current = new WsStreamAdapter(
        socket,
        false,
        (text) => {
          recordAudit(text);
          void peer.handleIncomingText(text);
        },
        () => {
          activePeers.delete(peer);
          peer.handleTransportClosed();
        }
      );

      if (head && head.length > 0) {
        socket.unshift(head);
      }
    });

    await new Promise((resolve, reject) => {
      httpServer?.once('error', reject);
      httpServer?.listen(options.port, bindHost, () => {
        const addr = httpServer?.address();
        if (addr && typeof addr === 'object') {
          boundPort = addr.port;
        }
        resolve(undefined);
      });
    });
  }

  const wsScheme = options.tls ? 'wss' : 'ws';

  return {
    nodeId,
    protocolVersion,
    serverVersion,
    cwd,
    socketPath,
    wsUrl: boundPort !== undefined ? `${wsScheme}://${bindHost}:${boundPort}` : undefined,
    port: boundPort,
    getWireAuditFrames: () => [...wireAudit],
    getLogs: () => [...logs],
    close: async () => {
      for (const [, ac] of runningCommands) ac.abort();
      runningCommands.clear();
      for (const [, ac] of runningSessions) ac.abort();
      runningSessions.clear();
      for (const p of [...activePeers]) p.close();
      activePeers.clear();
      if (unixServer) {
        await new Promise((resolve) => unixServer?.close(() => resolve(undefined)));
        if (socketPath && fs.existsSync(socketPath)) {
          try {
            fs.unlinkSync(socketPath);
          } catch {
            // ignore
          }
        }
      }
      if (httpServer) {
        await new Promise((resolve) => httpServer?.close(() => resolve(undefined)));
      }
    },
  };
}
