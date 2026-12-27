import * as cp from 'node:child_process';
import {
  DEFAULT_CANCEL_GRACE_MS,
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_MAX_OUTPUT_BYTES,
  DEFAULT_RETAINED_TAIL_BYTES,
  DEFAULT_STREAM_CHUNK_BYTES,
} from './constants.mjs';

/**
 * @typedef {'completed' | 'cancelled' | 'failed'} ProcessTerminalOutcome
 * @typedef {(chunk: string, meta: { stream: 'stdout' | 'stderr', totalBytes: number, truncated: boolean }) => void | boolean | Promise<void | boolean>} ProcessOutputHandler
 * @typedef {(terminal: { outcome: ProcessTerminalOutcome, exitCode: number | null, signal: NodeJS.Signals | null, timedOut: boolean, aborted: boolean, truncated: boolean, totalBytes: number }) => void} ProcessTerminalHandler
 * @typedef {{
 *   exitCode: number | null,
 *   signal: NodeJS.Signals | null,
 *   output: string,
 *   timedOut: boolean,
 *   aborted: boolean,
 *   truncated: boolean,
 *   totalBytes: number,
 *   droppedBytes: number,
 *   terminalOutcome: ProcessTerminalOutcome,
 *   pid: number | null,
 *   pgid: number | null,
 * }} ShellProcessResult
 * @typedef {{
 *   pid: number | null,
 *   pgid: number | null,
 *   promise: Promise<ShellProcessResult>,
 *   cancel: (reason?: string) => Promise<ShellProcessResult>,
 * }} ShellProcessHandle
 */

const ANSI_ESCAPE_RE = /\x1B(?:[@-Z\\-_]|\[[0-?]*[ -/]*[@-~]|\][^\x07\x1B]*(?:\x07|\x1B\\))/g;

/**
 * Strips ANSI/OSC control sequences from terminal output.
 * @param {string} text
 * @returns {string}
 */
export function stripAnsi(text) {
  return text.replace(ANSI_ESCAPE_RE, '');
}

/**
 * Resolves the active POSIX shell on macOS/Linux (defaults to $SHELL or /bin/zsh).
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {{ kind: 'bash' | 'zsh' | 'sh', path: string, label: string }}
 */
export function activeMacShell(env = process.env) {
  const shellPath = (env.SHELL || '/bin/zsh').trim() || '/bin/zsh';
  const lower = shellPath.toLowerCase();
  if (lower.endsWith('/bash') || lower === 'bash') {
    return { kind: 'bash', path: shellPath, label: 'bash' };
  }
  if (lower.endsWith('/sh') || lower === 'sh') {
    return { kind: 'sh', path: shellPath, label: 'sh' };
  }
  return { kind: 'zsh', path: shellPath, label: 'zsh' };
}

/**
 * Checks whether any process in the given process group (`pgid`) is still alive.
 * @param {number} pgid
 * @returns {boolean}
 */
export function isProcessGroupAlive(pgid) {
  if (!Number.isInteger(pgid) || pgid <= 0) {
    return false;
  }
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (err) {
    // EPERM means the process group exists even if unowned; ESRCH means no such process group.
    return Boolean(err && typeof err === 'object' && 'code' in err && err.code === 'EPERM');
  }
}

/**
 * Sends SIGTERM to the entire process group (`-pgid`), waits up to `graceMs`,
 * and escalates to SIGKILL if any descendant remains alive.
 * @param {{ pid?: number, kill?: (signal?: NodeJS.Signals) => boolean }} child
 * @param {{ graceMs?: number, pollIntervalMs?: number }} [options]
 * @returns {Promise<{ escalated: boolean }>}
 */
export async function killProcessGroup(child, options = {}) {
  const pid = typeof child?.pid === 'number' && child.pid > 0 ? child.pid : null;
  const graceMs = Math.max(0, options.graceMs ?? DEFAULT_CANCEL_GRACE_MS);
  const pollIntervalMs = Math.max(10, options.pollIntervalMs ?? 25);

  if (!pid) {
    try {
      child?.kill?.('SIGKILL');
    } catch {
      // Ignore already exited process.
    }
    return { escalated: false };
  }

  try {
    process.kill(-pid, 'SIGTERM');
  } catch {
    try {
      child?.kill?.('SIGTERM');
    } catch {
      return { escalated: false };
    }
  }

  if (graceMs > 0) {
    const deadline = Date.now() + graceMs;
    while (Date.now() < deadline) {
      if (!isProcessGroupAlive(pid)) {
        return { escalated: false };
      }
      await new Promise((r) => setTimeout(r, Math.min(pollIntervalMs, Math.max(1, deadline - Date.now()))));
    }
  }

  if (!isProcessGroupAlive(pid)) {
    return { escalated: false };
  }

  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // Group may have just exited.
  }
  try {
    child?.kill?.('SIGKILL');
  } catch {
    // Process may have just exited.
  }
  return { escalated: true };
}

/**
 * Bounded tail buffer that enforces a hard memory cap on captured command output.
 */
class BoundedOutputBuffer {
  /**
   * @param {number} maxOutputBytes
   * @param {number} retainedTailBytes
   */
  constructor(maxOutputBytes, retainedTailBytes) {
    this.maxOutputBytes = Math.max(1024, maxOutputBytes);
    this.retainedTailBytes = Math.min(this.maxOutputBytes, Math.max(512, retainedTailBytes));
    /** @type {string[]} */
    this.chunks = [];
    this.currentBytes = 0;
    this.totalBytes = 0;
    this.droppedBytes = 0;
    this.truncated = false;
  }

  /**
   * @param {string} text
   */
  push(text) {
    if (!text) return;
    const bytes = Buffer.byteLength(text, 'utf8');
    this.totalBytes += bytes;

    if (bytes >= this.maxOutputBytes) {
      const buf = Buffer.from(text, 'utf8');
      const tail = buf.subarray(buf.length - this.retainedTailBytes).toString('utf8');
      const tailBytes = Buffer.byteLength(tail, 'utf8');
      this.droppedBytes += this.currentBytes + (bytes - tailBytes);
      this.chunks = [tail];
      this.currentBytes = tailBytes;
      this.truncated = true;
      return;
    }

    this.chunks.push(text);
    this.currentBytes += bytes;

    if (this.currentBytes > this.maxOutputBytes) {
      this.truncated = true;
      while (this.currentBytes > this.retainedTailBytes && this.chunks.length > 1) {
        const removed = this.chunks.shift();
        if (removed !== undefined) {
          const removedBytes = Buffer.byteLength(removed, 'utf8');
          this.currentBytes -= removedBytes;
          this.droppedBytes += removedBytes;
        }
      }
      if (this.currentBytes > this.retainedTailBytes && this.chunks.length === 1) {
        const buf = Buffer.from(this.chunks[0], 'utf8');
        const tail = buf.subarray(buf.length - this.retainedTailBytes).toString('utf8');
        const tailBytes = Buffer.byteLength(tail, 'utf8');
        this.droppedBytes += this.currentBytes - tailBytes;
        this.chunks[0] = tail;
        this.currentBytes = tailBytes;
      }
    }
  }

  toString() {
    return this.chunks.join('');
  }
}

/**
 * Spawns a POSIX shell command in its own process group (`detached: true`) with:
 * - bounded stdout/stderr memory buffer
 * - stream backpressure when `onOutput` returns a Promise or `false`
 * - timeout + idempotent cancellation with SIGTERM -> SIGKILL process-group cleanup
 * - guaranteed single terminal outcome
 *
 * @param {string} command
 * @param {string} cwd
 * @param {{
 *   signal?: AbortSignal,
 *   timeoutMs?: number,
 *   cancelGraceMs?: number,
 *   maxOutputBytes?: number,
 *   retainedTailBytes?: number,
 *   maxStreamChunkBytes?: number,
 *   env?: NodeJS.ProcessEnv,
 *   shellPath?: string,
 *   onOutput?: ProcessOutputHandler,
 *   onTerminal?: ProcessTerminalHandler,
 *   spawnFn?: (file: string, args: string[], options: cp.SpawnOptions) => cp.ChildProcess,
 * }} [options]
 * @returns {ShellProcessHandle}
 */
export function spawnShellProcess(command, cwd, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_COMMAND_TIMEOUT_MS;
  const cancelGraceMs = options.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS;
  const maxOutputBytes = options.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_BYTES;
  const retainedTailBytes = options.retainedTailBytes ?? Math.min(DEFAULT_RETAINED_TAIL_BYTES, maxOutputBytes);
  const maxStreamChunkBytes = options.maxStreamChunkBytes ?? DEFAULT_STREAM_CHUNK_BYTES;
  const shell = options.shellPath ? { path: options.shellPath } : activeMacShell(options.env ?? process.env);

  const env = {
    ...process.env,
    ...(options.env || {}),
    PAGER: 'cat',
    GIT_PAGER: 'cat',
    TERM: 'dumb',
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    PYTHONIOENCODING: 'utf-8',
    PERPLEXICODE: '1',
    CI: process.env.CI || '',
  };

  const spawnFn = options.spawnFn ?? ((file, args, spawnOptions) => cp.spawn(file, args, spawnOptions));
  const buffer = new BoundedOutputBuffer(maxOutputBytes, retainedTailBytes);

  let timedOut = false;
  let aborted = false;
  let finished = false;
  /** @type {Promise<void> | null} */
  let killPromise = null;
  /** @type {cp.ChildProcess | null} */
  let child = null;
  /** @type {number | null} */
  let pid = null;
  /** @type {number | null} */
  let pgid = null;

  /** @type {(res: ShellProcessResult) => void} */
  let resolvePromise = () => {};
  /** @type {Promise<ShellProcessResult>} */
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });

  const triggerKill = () => {
    if (killPromise) {
      return killPromise;
    }
    killPromise = (async () => {
      if (child) {
        await killProcessGroup(child, { graceMs: cancelGraceMs });
      }
    })();
    return killPromise;
  };

  /**
   * @param {string} [reason]
   * @returns {Promise<ShellProcessResult>}
   */
  const cancel = async (reason) => {
    void reason;
    if (finished) {
      return promise;
    }
    aborted = true;
    await triggerKill();
    return promise;
  };

  try {
    child = spawnFn(shell.path, ['-c', command], {
      cwd,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    if (typeof child.pid === 'number' && child.pid > 0) {
      pid = child.pid;
      pgid = child.pid;
    }
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    buffer.push(errMsg);
    const result = {
      exitCode: -1,
      signal: null,
      output: buffer.toString(),
      timedOut: false,
      aborted: false,
      truncated: buffer.truncated,
      totalBytes: buffer.totalBytes,
      droppedBytes: buffer.droppedBytes,
      terminalOutcome: /** @type {ProcessTerminalOutcome} */ ('failed'),
      pid: null,
      pgid: null,
    };
    finished = true;
    options.onTerminal?.({
      outcome: 'failed',
      exitCode: -1,
      signal: null,
      timedOut: false,
      aborted: false,
      truncated: result.truncated,
      totalBytes: result.totalBytes,
    });
    resolvePromise(result);
    return { pid: null, pgid: null, promise, cancel };
  }

  const decoders = {
    stdout: new TextDecoder('utf-8', { fatal: false }),
    stderr: new TextDecoder('utf-8', { fatal: false }),
  };
  const endedWithCr = { stdout: false, stderr: false };
  let outputClosed = false;
  let pausedCount = 0;
  /** @type {Promise<void>} */
  let emitChain = Promise.resolve();

  const pauseStreams = () => {
    pausedCount += 1;
    if (pausedCount === 1 && child && !outputClosed) {
      child.stdout?.pause();
      child.stderr?.pause();
    }
  };

  const resumeStreams = () => {
    if (pausedCount > 0) {
      pausedCount -= 1;
    }
    if (pausedCount === 0 && child && !outputClosed) {
      child.stdout?.resume();
      child.stderr?.resume();
    }
  };

  /**
   * @param {string} raw
   * @param {'stdout' | 'stderr'} stream
   */
  const enqueueEmit = (raw, stream) => {
    if (!raw || outputClosed) {
      return;
    }
    const joined = endedWithCr[stream] && raw.startsWith('\n') ? raw.slice(1) : raw;
    endedWithCr[stream] = raw.endsWith('\r');
    const normalized = stripAnsi(joined).replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!normalized) {
      return;
    }

    buffer.push(normalized);

    if (!options.onOutput) {
      return;
    }

    // Slice huge bursts into bounded stream chunks and apply backpressure if handler is async or returns false.
    const handler = options.onOutput;
    pauseStreams();
    emitChain = emitChain
      .then(async () => {
        if (outputClosed) return;
        for (let offset = 0; offset < normalized.length; offset += maxStreamChunkBytes) {
          if (outputClosed) break;
          const slice = normalized.slice(offset, offset + maxStreamChunkBytes);
          const verdict = handler(slice, {
            stream,
            totalBytes: buffer.totalBytes,
            truncated: buffer.truncated,
          });
          if (verdict && typeof /** @type {any} */ (verdict).then === 'function') {
            await verdict;
          }
        }
      })
      .catch(() => {
        // Output sink errors must not crash the process runner.
      })
      .finally(() => {
        resumeStreams();
      });
  };

  child.stdout?.on('data', (chunk) => {
    enqueueEmit(decoders.stdout.decode(chunk, { stream: true }), 'stdout');
  });
  child.stderr?.on('data', (chunk) => {
    enqueueEmit(decoders.stderr.decode(chunk, { stream: true }), 'stderr');
  });

  /** @type {ReturnType<typeof setTimeout> | null} */
  let timeoutTimer = null;
  if (timeoutMs > 0) {
    timeoutTimer = setTimeout(() => {
      if (finished) return;
      timedOut = true;
      void triggerKill();
    }, timeoutMs);
  }

  const onAbort = () => {
    if (finished) return;
    aborted = true;
    void triggerKill();
  };
  if (options.signal) {
    if (options.signal.aborted) {
      onAbort();
    } else {
      options.signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  /**
   * @param {number | null} exitCode
   * @param {NodeJS.Signals | null} signal
   */
  const finish = async (exitCode, signal) => {
    if (finished) {
      return;
    }
    finished = true;
    if (timeoutTimer) {
      clearTimeout(timeoutTimer);
      timeoutTimer = null;
    }
    if (options.signal) {
      options.signal.removeEventListener('abort', onAbort);
    }

    enqueueEmit(decoders.stdout.decode(), 'stdout');
    enqueueEmit(decoders.stderr.decode(), 'stderr');
    await emitChain;
    outputClosed = true;

    /** @type {ProcessTerminalOutcome} */
    let terminalOutcome;
    if (aborted) {
      terminalOutcome = 'cancelled';
    } else if (timedOut || exitCode !== 0) {
      terminalOutcome = 'failed';
    } else {
      terminalOutcome = 'completed';
    }

    const result = {
      exitCode,
      signal: signal ?? null,
      output: buffer.toString(),
      timedOut,
      aborted,
      truncated: buffer.truncated,
      totalBytes: buffer.totalBytes,
      droppedBytes: buffer.droppedBytes,
      terminalOutcome,
      pid,
      pgid,
    };

    options.onTerminal?.({
      outcome: terminalOutcome,
      exitCode,
      signal: signal ?? null,
      timedOut,
      aborted,
      truncated: result.truncated,
      totalBytes: result.totalBytes,
    });
    resolvePromise(result);
  };

  child.on('error', (error) => {
    buffer.push(`\n${error.message}`);
    void finish(-1, null);
  });

  child.on('close', (code, signal) => {
    void finish(code, signal);
  });

  return {
    pid,
    pgid,
    promise,
    cancel,
  };
}
