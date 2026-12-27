import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import {
  DEFAULT_APPROVAL_TTL_MS,
  PROTOCOL_VERSION,
  computeArgsHash,
  createSafeErrorPayload,
  validateEnvelope
} from '@perkilo/protocol';

const __dirname = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

/**
 * Transport abstraction supporting Electron utilityProcess.parentPort and Node IPC fallback.
 * @returns {{
 *   post: (msg: unknown) => void,
 *   onMessage: (handler: (msg: unknown) => void) => void
 * }}
 */
function createTransport() {
  const parentPort = /** @type {any} */ (process).parentPort;
  if (parentPort) {
    return {
      post: (msg) => parentPort.postMessage(msg),
      onMessage: (handler) => {
        parentPort.on('message', (/** @type {{ data: unknown }} */ event) => {
          handler(event?.data);
        });
      }
    };
  }

  return {
    post: (msg) => {
      if (process.connected && typeof process.send === 'function') {
        process.send(msg);
      }
    },
    onMessage: (handler) => {
      process.on('message', (msg) => {
        handler(msg);
      });
    }
  };
}

const transport = createTransport();

let sessionId = 'sess-unknown';
let canonicalProjectRoot = process.cwd();
let handshakeDone = false;
/** @type {string | null} */
let activeRequestId = null;
let activeCancelled = false;
let seqCounter = 0;
/** @type {any} */
let activeCoreSession = null;
/** @type {AbortController | null} */
let activeAbortController = null;
/** @type {Map<string, (decision: { decision: string, message?: string }) => void>} */
const pendingApprovals = new Map();

/**
 * Requests approval from main/UI and waits for approval.response or abort.
 * @param {string} requestId
 * @param {{
 *   operation: string,
 *   args: Record<string, unknown>,
 *   argsSummary: string,
 *   targetPath?: string,
 *   command?: string,
 *   cwd?: string,
 *   diff?: string,
 *   policySource?: string,
 *   permissionMode?: string,
 *   mode?: string,
 *   fullAuto?: boolean
 * }} details
 * @returns {Promise<{ decision: string, message?: string }>}
 */
function requestApproval(requestId, details) {
  const approvalId = `apr-${randomUUID()}`;
  const argsHash = computeArgsHash(details.operation, details.args);
  sendEnvelope(requestId, 'approval.request', {
    approvalId,
    sessionId,
    canonicalProjectRoot,
    operation: details.operation,
    argsHash,
    argsSummary: details.argsSummary,
    expiresAt: Date.now() + DEFAULT_APPROVAL_TTL_MS,
    ...(details.targetPath ? { targetPath: details.targetPath } : {}),
    ...(details.command ? { command: details.command } : {}),
    ...(details.cwd ? { cwd: details.cwd } : {}),
    ...(details.diff ? { diff: details.diff } : {}),
    ...(details.policySource ? { policySource: details.policySource } : {}),
    ...(details.permissionMode ? { permissionMode: details.permissionMode } : {}),
    ...(details.mode ? { mode: details.mode } : {}),
    ...(typeof details.fullAuto === 'boolean' ? { fullAuto: details.fullAuto } : {})
  });

  return new Promise((resolveApproval) => {
    const onAbort = () => {
      pendingApprovals.delete(approvalId);
      resolveApproval({ decision: 'no' });
    };
    activeAbortController?.signal.addEventListener('abort', onAbort, { once: true });
    pendingApprovals.set(approvalId, (result) => {
      activeAbortController?.signal.removeEventListener('abort', onAbort);
      resolveApproval(result);
    });
  });
}

/**
 * Sends a protocol-validated envelope back to main.
 * @param {string} requestId
 * @param {import('@perkilo/protocol').MessageType} type
 * @param {unknown} payload
 */
function sendEnvelope(requestId, type, payload) {
  const envelope = validateEnvelope({
    version: PROTOCOL_VERSION,
    requestId,
    sessionId,
    type,
    payload
  });
  transport.post(envelope);
}

/**
 * Emits a monotonically sequenced stream.event.
 * @param {string} requestId
 * @param {'text' | 'reasoning' | 'ui' | 'core_event'} kind
 * @param {unknown} data
 */
function sendStream(requestId, kind, data) {
  seqCounter += 1;
  sendEnvelope(requestId, 'stream.event', {
    seq: seqCounter,
    kind,
    data
  });
}

/**
 * Runs a minimal CoreSession cycle when PERKILO_WORKER_USE_CORE=1 to prove utilityProcess compatibility.
 * @param {string} requestId
 * @param {string} prompt
 */
async function executeCoreSessionRun(requestId, prompt) {
  const coreBundlePath = resolve(__dirname, '../../../../spikes/core-portability/dist/core.cjs');
  const { CoreSession } = require(coreBundlePath);

  const mockProvider = {
    async complete(/** @type {{ fullPrompt: string, onText?: (delta: string, full: string) => void, signal: AbortSignal }} */ request) {
      if (request.signal.aborted) {
        throw Object.assign(new Error('Aborted before completion'), { kind: 'aborted' });
      }
      const text = '<attempt_completion><result>CoreSession ready inside Electron utilityProcess.</result></attempt_completion>';
      request.onText?.(text, text);
      return {
        text,
        meta: {},
        accountAlias: 'desktop-smoke',
        modelLabel: 'mock-utility-process',
        citations: [],
        usedFollowUp: false,
        promptChars: request.fullPrompt.length
      };
    }
  };

  activeCoreSession = new CoreSession({
    cwd: canonicalProjectRoot,
    home: canonicalProjectRoot,
    provider: mockProvider,
    mode: 'code',
    permissionMode: 'default',
    selection: { baseModelId: 'turbo', thinking: false, webSearch: false },
    journal: false,
    trustProjectHooks: false,
    agentSettings: {
      autoApprove: {
        enabled: true, read: true, readOutsideWorkspace: false,
        write: false, execute: false, modeSwitch: true,
        subtasks: false, todo: true, retry: false, mcp: false, web: false
      },
      allowedCommands: [],
      deniedCommands: [],
      maxRequests: 2,
      maxReadLines: 200,
      commandTimeoutSec: 30,
      terminalOutputLines: 100,
      webSearch: 'never',
      contextStrategy: 'auto',
      maxPromptChars: 20000,
      language: 'ru',
      customInstructions: '',
      modeInstructions: {},
      diffEnabled: false,
      includeFileListOnStart: false
    },
    onAsk: async () => ({ response: 'no' }),
    onMessage: (/** @type {unknown} */ _task, /** @type {unknown} */ ui) => {
      if (!activeCancelled && activeRequestId === requestId) {
        sendStream(requestId, 'ui', ui);
      }
    },
    onEvent: (/** @type {unknown} */ _task, /** @type {unknown} */ event) => {
      if (!activeCancelled && activeRequestId === requestId) {
        sendStream(requestId, 'core_event', event);
      }
    }
  });

  await activeCoreSession.run(prompt);
}

/**
 * Runs a deterministic skeleton task in the worker process.
 * @param {string} requestId
 * @param {string} prompt
 */
async function handleRunStart(requestId, prompt) {
  activeRequestId = requestId;
  activeCancelled = false;
  seqCounter = 0;
  activeAbortController = new AbortController();

  try {
    if (prompt.includes('__TEST_HANG__')) {
      // Used by cancel timeout / shutdown escalation tests.
      await new Promise((resolveHang) => {
        activeAbortController?.signal.addEventListener('abort', () => resolveHang(undefined), { once: true });
      });
      if (activeCancelled) {
        sendEnvelope(requestId, 'run.terminal', { outcome: 'cancelled' });
        return;
      }
    }

    if (prompt.includes('__TEST_UNRESPONSIVE_HANG__')) {
      // Ignores cancel intentionally to test FORCE_KILL_GRACE_MS escalation.
      await new Promise(() => {});
    }

    if (prompt.includes('__TEST_APPROVAL__')) {
      const targetPath = `${canonicalProjectRoot}/example.txt`;
      const res = await requestApproval(requestId, {
        operation: 'write_to_file',
        args: { path: targetPath, content: 'hello\nworld\n' },
        argsSummary: `write_to_file ${targetPath}`,
        targetPath,
        cwd: canonicalProjectRoot,
        diff: '--- a/example.txt\n+++ b/example.txt\n@@ -1,1 +1,2 @@\n-old\n+hello\n+world',
        policySource: 'permissionMode:default',
        permissionMode: 'default',
        mode: 'code',
        fullAuto: false
      });
      if (activeCancelled) {
        sendEnvelope(requestId, 'run.terminal', { outcome: 'cancelled' });
        return;
      }
      if (res.decision !== 'yes') {
        sendEnvelope(requestId, 'run.terminal', {
          outcome: 'failed',
          error: createSafeErrorPayload({
            code: 'ERR_PERMISSION_DENIED',
            message: 'User rejected write_to_file approval.',
            retriable: false,
            requestId
          })
        });
        return;
      }
      sendStream(requestId, 'text', { text: 'Approval granted and applied.' });
      sendEnvelope(requestId, 'run.terminal', { outcome: 'completed', summary: 'Approval test completed' });
      return;
    }

    if (process.env.PERKILO_WORKER_USE_CORE === '1') {
      await executeCoreSessionRun(requestId, prompt);
    } else {
      sendStream(requestId, 'text', {
        text: `Worker (pid ${process.pid}) received: ${prompt}`
      });
      await delay(25, undefined, { signal: activeAbortController.signal });
      sendStream(requestId, 'text', {
        text: 'Desktop worker skeleton completed task.'
      });
    }

    if (activeCancelled) {
      sendEnvelope(requestId, 'run.terminal', { outcome: 'cancelled' });
    } else {
      sendEnvelope(requestId, 'run.terminal', {
        outcome: 'completed',
        summary: 'Completed in desktop worker'
      });
    }
  } catch (err) {
    if (activeCancelled) {
      sendEnvelope(requestId, 'run.terminal', { outcome: 'cancelled' });
    } else {
      sendEnvelope(requestId, 'run.terminal', {
        outcome: 'failed',
        error: createSafeErrorPayload({
          code: 'ERR_INTERNAL',
          message: err instanceof Error ? err.message : 'Worker execution error',
          retriable: false,
          requestId
        })
      });
    }
  } finally {
    if (activeRequestId === requestId) {
      activeRequestId = null;
      activeCoreSession = null;
      activeAbortController = null;
    }
  }
}

transport.onMessage((rawMessage) => {
  let envelope;
  try {
    envelope = validateEnvelope(rawMessage);
  } catch (err) {
    sendEnvelope('unknown', 'error', createSafeErrorPayload({
      code: 'ERR_MALFORMED_MESSAGE',
      message: err instanceof Error ? err.message : 'Malformed message to worker',
      retriable: false,
      requestId: 'unknown'
    }));
    return;
  }

  if (envelope.type === 'handshake.init') {
    const payload = /** @type {{ protocolVersion: string, canonicalProjectRoot: string }} */ (envelope.payload);
    sessionId = envelope.sessionId;
    canonicalProjectRoot = payload.canonicalProjectRoot;
    handshakeDone = true;

    sendEnvelope(envelope.requestId, 'handshake.ack', {
      protocolVersion: PROTOCOL_VERSION,
      workerPid: process.pid,
      capabilities: ['core.run', 'core.cancel', 'core.approval']
    });
    return;
  }

  if (!handshakeDone) {
    sendEnvelope(envelope.requestId, 'error', createSafeErrorPayload({
      code: 'ERR_INVALID_TRANSITION',
      message: 'Handshake not completed',
      retriable: false,
      requestId: envelope.requestId
    }));
    return;
  }

  if (envelope.type === 'run.start') {
    const payload = /** @type {{ prompt: string }} */ (envelope.payload);
    void handleRunStart(envelope.requestId, payload.prompt);
    return;
  }

  if (envelope.type === 'run.cancel') {
    if (activeRequestId === envelope.requestId) {
      activeCancelled = true;
      activeCoreSession?.abort?.();
      activeAbortController?.abort();
    }
    return;
  }

  if (envelope.type === 'approval.response') {
    const payload = /** @type {{ approvalId: string, decision: string, message?: string }} */ (envelope.payload);
    const resolver = pendingApprovals.get(payload.approvalId);
    if (resolver) {
      pendingApprovals.delete(payload.approvalId);
      resolver({ decision: payload.decision, message: payload.message });
    }
    return;
  }

  if (envelope.type === 'worker.shutdown') {
    activeCancelled = true;
    activeCoreSession?.abort?.();
    activeAbortController?.abort();
    process.exit(0);
  }
});
