import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  ERROR_CODES,
  MAX_ENVELOPE_BYTES,
  PROTOCOL_VERSION,
  ProtocolSessionTracker,
  ProtocolValidationError,
  computeArgsHash,
  createSafeErrorPayload,
  redactSecrets,
  validateEnvelope,
} from '../src/index.mjs';

const PROJECT_ROOT = '/Users/example/projects/demo';

function baseAutoApprove() {
  return {
    enabled: true,
    read: true,
    readOutsideWorkspace: false,
    write: false,
    execute: false,
    modeSwitch: true,
    subtasks: false,
    todo: true,
    retry: false,
    mcp: false,
    web: false,
  };
}

function makeEnvelope(type, payload, overrides = {}) {
  return {
    version: PROTOCOL_VERSION,
    requestId: 'req-1',
    sessionId: 'sess-1',
    type,
    payload,
    ...overrides,
  };
}

test('positive: examples/messages.json pass runtime validation', () => {
  const examples = JSON.parse(
    readFileSync(resolve(import.meta.dirname, '../examples/messages.json'), 'utf8'),
  );
  for (const [name, env] of Object.entries(examples)) {
    const validated = validateEnvelope(env);
    assert.equal(validated.version, PROTOCOL_VERSION, `example ${name}`);
  }
});

test('positive: full session lifecycle (handshake -> run -> stream -> approval -> cancel/terminal)', () => {
  let nowMs = 1_000_000;
  const tracker = new ProtocolSessionTracker({ now: () => nowMs });

  tracker.process(
    makeEnvelope(
      'handshake.init',
      {
        protocolVersion: PROTOCOL_VERSION,
        canonicalProjectRoot: PROJECT_ROOT,
        additionalDirectories: ['/Users/example/shared'],
      },
      { requestId: 'req-hs' },
    ),
  );
  tracker.process(
    makeEnvelope(
      'handshake.ack',
      {
        protocolVersion: PROTOCOL_VERSION,
        workerPid: 12345,
        capabilities: ['core.run', 'core.cancel'],
      },
      { requestId: 'req-hs' },
    ),
  );

  tracker.process(
    makeEnvelope('run.start', {
      canonicalProjectRoot: PROJECT_ROOT,
      prompt: 'Fix the failing test',
      mode: 'code',
      permissionMode: 'default',
      autoApprove: baseAutoApprove(),
      fullAuto: false,
      selection: { baseModelId: 'turbo', thinking: false, webSearch: false },
    }),
  );

  tracker.process(makeEnvelope('stream.event', { seq: 1, kind: 'text', delta: 'Hello ', partial: true }));
  tracker.process(makeEnvelope('stream.event', { seq: 2, kind: 'ui', text: 'Checking file' }));

  const argsHash = computeArgsHash('write_to_file', { path: 'src/a.ts', content: 'export const x = 1;\n' });
  tracker.process(
    makeEnvelope('approval.request', {
      approvalId: 'apr-1',
      sessionId: 'sess-1',
      canonicalProjectRoot: PROJECT_ROOT,
      operation: 'write_to_file',
      targetPath: 'src/a.ts',
      argsHash,
      argsSummary: 'Write src/a.ts (1 line)',
      expiresAt: nowMs + 60_000,
    }),
  );

  const approvalRes = tracker.process(
    makeEnvelope('approval.response', {
      approvalId: 'apr-1',
      sessionId: 'sess-1',
      canonicalProjectRoot: PROJECT_ROOT,
      operation: 'write_to_file',
      argsHash,
      decision: 'yes',
    }),
  );
  assert.equal(approvalRes.approvalResult?.approved, true);

  // Idempotent cancel
  const c1 = tracker.process(makeEnvelope('run.cancel', { reason: 'User stop' }));
  const c2 = tracker.process(makeEnvelope('run.cancel', { reason: 'User stop' }));
  assert.equal(c1.idempotent, false);
  assert.equal(c2.idempotent, true);

  tracker.process(makeEnvelope('run.terminal', { outcome: 'cancelled', summary: 'Cancelled by user' }));

  // Auth & logout messages
  validateEnvelope(makeEnvelope('auth.login.start', { method: 'browser', accountAlias: 'primary' }));
  validateEnvelope(makeEnvelope('auth.login.status', { state: 'succeeded', accountAlias: 'primary' }));
  validateEnvelope(makeEnvelope('auth.logout', { accountAlias: 'primary' }));
  validateEnvelope(makeEnvelope('worker.shutdown', { reason: 'app_exit' }));
});

test('negative (malformed): rejects invalid JSON, prototype pollution, non-canonical root, and secret leaks', () => {
  assert.throws(() => validateEnvelope('{broken'), (err) => err.code === ERROR_CODES.ERR_MALFORMED_MESSAGE);

  const protoPayload = '{"version":"1.0","requestId":"r1","sessionId":"s1","type":"run.cancel","payload":{"__proto__":{"polluted":true}}}';
  assert.throws(() => validateEnvelope(protoPayload), (err) => err.code === ERROR_CODES.ERR_MALFORMED_MESSAGE);

  assert.throws(
    () =>
      validateEnvelope(
        makeEnvelope('run.start', {
          canonicalProjectRoot: 'relative/path',
          prompt: 'hi',
          mode: 'code',
          permissionMode: 'default',
          autoApprove: baseAutoApprove(),
          fullAuto: false,
          selection: { baseModelId: 'turbo', thinking: false, webSearch: false },
        }),
      ),
    (err) => err.code === ERROR_CODES.ERR_MALFORMED_MESSAGE,
  );

  assert.throws(
    () =>
      validateEnvelope(
        makeEnvelope('auth.login.status', {
          state: 'succeeded',
          sessionToken: 'secret-value-must-fail',
        }),
      ),
    (err) => err.code === ERROR_CODES.ERR_MALFORMED_MESSAGE,
  );

  assert.throws(
    () =>
      validateEnvelope(
        makeEnvelope('error', {
          code: ERROR_CODES.ERR_AUTH_FAILED,
          message: 'Failed with __Secure-next-auth.session-token=abc123secret',
          retriable: false,
          requestId: 'req-1',
        }),
      ),
    (err) => err.code === ERROR_CODES.ERR_MALFORMED_MESSAGE,
  );
});

test('negative (oversized): rejects envelope exceeding MAX_ENVELOPE_BYTES', () => {
  const huge = 'x'.repeat(MAX_ENVELOPE_BYTES + 100);
  assert.throws(() => validateEnvelope(huge), (err) => err.code === ERROR_CODES.ERR_OVERSIZED_MESSAGE);

  const bigObj = makeEnvelope('stream.event', {
    seq: 1,
    kind: 'text',
    text: 'a'.repeat(MAX_ENVELOPE_BYTES),
  });
  assert.throws(() => validateEnvelope(bigObj), (err) => err.code === ERROR_CODES.ERR_OVERSIZED_MESSAGE);
});

test('negative (stale-version): rejects unsupported protocol versions', () => {
  assert.throws(
    () => validateEnvelope(makeEnvelope('run.cancel', {}, { version: '0.9' })),
    (err) => err.code === ERROR_CODES.ERR_STALE_PROTOCOL_VERSION,
  );
});

test('negative (duplicate & reordered): rejects duplicate run.start, second terminal outcome, and out-of-order stream seq', () => {
  const tracker = new ProtocolSessionTracker();
  const startEnv = makeEnvelope('run.start', {
    canonicalProjectRoot: PROJECT_ROOT,
    prompt: 'Test',
    mode: 'code',
    permissionMode: 'default',
    autoApprove: baseAutoApprove(),
    fullAuto: false,
    selection: { baseModelId: 'turbo', thinking: false, webSearch: false },
  });

  tracker.process(startEnv);
  assert.throws(() => tracker.process(startEnv), (err) => err.code === ERROR_CODES.ERR_DUPLICATE_MESSAGE);

  // Out-of-order: seq 2 before seq 1
  assert.throws(
    () => tracker.process(makeEnvelope('stream.event', { seq: 2, kind: 'text', delta: 'x' })),
    (err) => err.code === ERROR_CODES.ERR_REORDERED_STREAM,
  );

  tracker.process(makeEnvelope('stream.event', { seq: 1, kind: 'text', delta: 'ok' }));
  // Duplicate seq 1
  assert.throws(
    () => tracker.process(makeEnvelope('stream.event', { seq: 1, kind: 'text', delta: 'dup' })),
    (err) => err.code === ERROR_CODES.ERR_REORDERED_STREAM,
  );

  tracker.process(makeEnvelope('run.terminal', { outcome: 'completed', summary: 'done' }));
  // Second terminal outcome
  assert.throws(
    () => tracker.process(makeEnvelope('run.terminal', { outcome: 'failed', error: createSafeErrorPayload({ code: ERROR_CODES.ERR_INTERNAL, message: 'late', retriable: false, requestId: 'req-1' }) })),
    (err) => err.code === ERROR_CODES.ERR_DUPLICATE_MESSAGE,
  );
  // Stream after terminal
  assert.throws(
    () => tracker.process(makeEnvelope('stream.event', { seq: 2, kind: 'text', delta: 'late' })),
    (err) => err.code === ERROR_CODES.ERR_INVALID_TRANSITION,
  );
});

test('negative (approval): rejects argument mutation, reuse, project switch, and expiration', () => {
  let nowMs = 5_000_000;
  const tracker = new ProtocolSessionTracker({ now: () => nowMs });
  const originalArgs = { command: 'npm test', cwd: PROJECT_ROOT };
  const originalHash = computeArgsHash('execute_command', originalArgs);

  tracker.process(
    makeEnvelope('approval.request', {
      approvalId: 'apr-cmd-1',
      sessionId: 'sess-1',
      canonicalProjectRoot: PROJECT_ROOT,
      operation: 'execute_command',
      command: 'npm test',
      cwd: PROJECT_ROOT,
      argsHash: originalHash,
      argsSummary: 'npm test',
      expiresAt: nowMs + 10_000,
    }),
  );

  // Argument mutation (different command)
  const mutatedHash = computeArgsHash('execute_command', { command: 'rm -rf /', cwd: PROJECT_ROOT });
  assert.throws(
    () =>
      tracker.process(
        makeEnvelope('approval.response', {
          approvalId: 'apr-cmd-1',
          sessionId: 'sess-1',
          canonicalProjectRoot: PROJECT_ROOT,
          operation: 'execute_command',
          argsHash: mutatedHash,
          decision: 'yes',
        }),
      ),
    (err) => err instanceof ProtocolValidationError && err.code === ERROR_CODES.ERR_APPROVAL_MISMATCH,
  );

  // Valid consume once
  tracker.process(
    makeEnvelope('approval.response', {
      approvalId: 'apr-cmd-1',
      sessionId: 'sess-1',
      canonicalProjectRoot: PROJECT_ROOT,
      operation: 'execute_command',
      argsHash: originalHash,
      decision: 'yes',
    }),
  );

  // Replay same approvalId
  assert.throws(
    () =>
      tracker.process(
        makeEnvelope('approval.response', {
          approvalId: 'apr-cmd-1',
          sessionId: 'sess-1',
          canonicalProjectRoot: PROJECT_ROOT,
          operation: 'execute_command',
          argsHash: originalHash,
          decision: 'yes',
        }),
      ),
    (err) => err.code === ERROR_CODES.ERR_APPROVAL_ALREADY_USED,
  );

  // Project switch invalidates pending approvals
  tracker.process(
    makeEnvelope('handshake.init', {
      protocolVersion: PROTOCOL_VERSION,
      canonicalProjectRoot: PROJECT_ROOT,
    }),
  );
  tracker.process(
    makeEnvelope('approval.request', {
      approvalId: 'apr-proj-2',
      sessionId: 'sess-1',
      canonicalProjectRoot: PROJECT_ROOT,
      operation: 'write_to_file',
      argsHash: originalHash,
      argsSummary: 'write file',
      expiresAt: nowMs + 10_000,
    }),
  );
  const invalidated = tracker.switchProject('/Users/example/projects/other');
  assert.equal(invalidated, 1);
  assert.throws(
    () =>
      tracker.process(
        makeEnvelope('approval.response', {
          approvalId: 'apr-proj-2',
          sessionId: 'sess-1',
          canonicalProjectRoot: PROJECT_ROOT,
          operation: 'write_to_file',
          argsHash: originalHash,
          decision: 'yes',
        }),
      ),
    (err) => err.code === ERROR_CODES.ERR_INVALID_APPROVAL,
  );

  // Expiration
  tracker.process(
    makeEnvelope('approval.request', {
      approvalId: 'apr-exp-3',
      sessionId: 'sess-1',
      canonicalProjectRoot: '/Users/example/projects/other',
      operation: 'write_to_file',
      argsHash: originalHash,
      argsSummary: 'write file',
      expiresAt: nowMs + 1000,
    }),
  );
  nowMs += 2000;
  assert.throws(
    () =>
      tracker.process(
        makeEnvelope('approval.response', {
          approvalId: 'apr-exp-3',
          sessionId: 'sess-1',
          canonicalProjectRoot: '/Users/example/projects/other',
          operation: 'write_to_file',
          argsHash: originalHash,
          decision: 'yes',
        }),
      ),
    (err) => err.code === ERROR_CODES.ERR_APPROVAL_EXPIRED,
  );
});

test('redactSecrets & createSafeErrorPayload strip cookies, bearer tokens, and API keys', () => {
  const raw =
    'Request failed: __Secure-next-auth.session-token=secret123; Authorization: Bearer tok_abc123; key=pplx-abcdefghijklmno';
  const cleaned = redactSecrets(raw);
  assert.equal(cleaned.includes('secret123'), false);
  assert.equal(cleaned.includes('tok_abc123'), false);
  assert.equal(cleaned.includes('pplx-abcdefghijklmno'), false);

  const safeErr = createSafeErrorPayload({
    code: ERROR_CODES.ERR_AUTH_FAILED,
    message: raw,
    retriable: true,
    requestId: 'req-err-1',
  });
  const env = validateEnvelope(makeEnvelope('error', safeErr, { requestId: 'req-err-1' }));
  assert.equal(env.payload.code, ERROR_CODES.ERR_AUTH_FAILED);
});
