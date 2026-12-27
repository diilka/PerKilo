import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryKeychainBackend, KeychainSecretStore } from '@perkilo/secrets';
import {
  REMOTE_ERROR_CODES,
  RemoteApprovalManager,
  RemoteCredentialsStore,
  RemoteSecurityViolationError,
  assertNoSessionSecretsOnWire,
  isProtocolVersionCompatible,
  validateRemoteEndpoint,
  verifyBearerTokenConstantTime,
} from '@perkilo/remote';

test('validateRemoteEndpoint accepts unix, loopback ws, and wss, and rejects unsafe/invalid endpoints', () => {
  const unix1 = validateRemoteEndpoint('unix:///tmp/perkilo-serve.sock');
  assert.equal(unix1.kind, 'unix');
  assert.equal(unix1.socketPath, '/tmp/perkilo-serve.sock');

  const unix2 = validateRemoteEndpoint('/tmp/perkilo-serve.sock');
  assert.equal(unix2.kind, 'unix');
  assert.equal(unix2.normalized, 'unix:///tmp/perkilo-serve.sock');

  const wsLocal = validateRemoteEndpoint('ws://127.0.0.1:4190');
  assert.equal(wsLocal.kind, 'ws');

  const wsLocalhost = validateRemoteEndpoint('ws://localhost:4190');
  assert.equal(wsLocalhost.kind, 'ws');

  const wsV6 = validateRemoteEndpoint('ws://[::1]:4190');
  assert.equal(wsV6.kind, 'ws');

  const wssRemote = validateRemoteEndpoint('wss://build-box.internal:4190/rpc');
  assert.equal(wssRemote.kind, 'wss');

  const invalidCases = [
    '',
    '   ',
    'relative/serve.sock',
    '/tmp/../etc/serve.sock',
    'unix:///tmp/../etc/serve.sock',
    'ws://192.168.1.50:4190',
    'ws://build-box.internal:4190',
    'wss://user:pass@build-box.internal:4190',
    'http://127.0.0.1:4190',
    'https://build-box.internal:4190',
    'file:///tmp/serve.sock',
    'ws://127.0.0.1:4190\n',
  ];

  for (const bad of invalidCases) {
    assert.throws(
      () => validateRemoteEndpoint(bad),
      (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_INVALID_ENDPOINT,
      `Expected ERR_REMOTE_INVALID_ENDPOINT for "${bad}"`
    );
  }
});

test('assertNoSessionSecretsOnWire blocks Perplexity cookies, CSRF tokens, and secret fields in both directions', () => {
  assert.doesNotThrow(() => {
    assertNoSessionSecretsOnWire({
      prompt: 'Fix bug in main.mjs',
      modelLabel: 'Claude Opus',
      accountAlias: 'work-account',
    });
  });

  const forbiddenPayloads = [
    { sessionToken: 'secret-token-value' },
    { csrfToken: 'csrf-12345' },
    { fullCookies: 'a=b; c=d' },
    { nested: { perplexity_cookie: 'abc' } },
    { text: 'Cookie: __Secure-next-auth.session-token=eyJhbGciOi' },
    { text: 'next-auth.csrf-token=deadbeef1234' },
    { text: 'pplx.visitor-id=visitor-xyz' },
  ];

  for (const payload of forbiddenPayloads) {
    assert.throws(() => assertNoSessionSecretsOnWire(payload), RemoteSecurityViolationError);
  }
});

test('verifyBearerTokenConstantTime and isProtocolVersionCompatible enforce strict checks', () => {
  const token = 'remote-bearer-token-0123456789abcdef';
  assert.equal(verifyBearerTokenConstantTime(token, token), true);
  assert.equal(verifyBearerTokenConstantTime(token, 'wrong-token'), false);
  assert.equal(verifyBearerTokenConstantTime(token, ''), false);
  assert.equal(verifyBearerTokenConstantTime(token, undefined), false);

  assert.equal(isProtocolVersionCompatible('1.0'), true);
  assert.equal(isProtocolVersionCompatible('0.9'), false);
  assert.equal(isProtocolVersionCompatible('2.0'), false);
  assert.equal(isProtocolVersionCompatible(undefined), false);
});

test('RemoteCredentialsStore stores and retrieves bearer tokens via KeychainSecretStore & SessionLease', async () => {
  const backend = new InMemoryKeychainBackend();
  const secretStore = new KeychainSecretStore({ namespace: 'remote-test', backend });
  const creds = new RemoteCredentialsStore(secretStore);
  const endpoint = 'ws://127.0.0.1:4190';
  const token = 'opaque-remote-bearer-token-987654321';

  assert.equal(await creds.hasToken(endpoint, 'node_a'), false);
  await creds.setToken(endpoint, token, 'node_a');
  assert.equal(await creds.hasToken(endpoint, 'node_a'), true);
  // Bound to nodeId when provided
  assert.equal(await creds.hasToken(endpoint, 'node_b'), false);

  const lease = await creds.getTokenLease(endpoint, 'node_a');
  assert.ok(lease);
  const revealed = await lease.use((buf) => buf.toString('utf8'));
  assert.equal(revealed, token);
  // Single-use lease is consumed after use()
  assert.equal(lease.isAvailable, false);

  await creds.deleteToken(endpoint, 'node_a');
  assert.equal(await creds.hasToken(endpoint, 'node_a'), false);
});

test('RemoteApprovalManager binds approvals to exact node, connection, project, and operation and invalidates on switch', () => {
  let nowMs = 1_000_000;
  const manager = new RemoteApprovalManager({ now: () => nowMs });

  const req = manager.register({
    nodeId: 'node_1',
    connectionId: 'conn_1',
    endpoint: 'ws://127.0.0.1:4190',
    sessionId: 'sess_1',
    canonicalProjectRoot: '/workspace/proj-a',
    operation: 'host/runCommand',
    args: { command: 'npm test' },
  });

  // Cannot transfer to another node
  assert.throws(
    () =>
      manager.consume({
        approvalId: req.approvalId,
        nodeId: 'node_2',
        connectionId: 'conn_1',
        endpoint: 'ws://127.0.0.1:4190',
        sessionId: 'sess_1',
        canonicalProjectRoot: '/workspace/proj-a',
        operation: 'host/runCommand',
        args: { command: 'npm test' },
        decision: 'yes',
      }),
    (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_APPROVAL_INVALID
  );

  // Register a fresh approval and test connection invalidation + replay rejection
  const req2 = manager.register({
    nodeId: 'node_1',
    connectionId: 'conn_2',
    endpoint: 'ws://127.0.0.1:4190',
    sessionId: 'sess_1',
    canonicalProjectRoot: '/workspace/proj-a',
    operation: 'host/writeFile',
    args: { path: 'a.txt', content: 'hi' },
  });
  assert.equal(manager.pendingCount, 2);
  assert.equal(manager.invalidateConnection('conn_2'), 1);
  assert.equal(manager.pendingCount, 1);
  assert.equal(manager.invalidateNode('node_1'), 1);
  assert.equal(manager.pendingCount, 0);

  assert.throws(
    () =>
      manager.consume({
        approvalId: req2.approvalId,
        nodeId: 'node_1',
        connectionId: 'conn_2',
        endpoint: 'ws://127.0.0.1:4190',
        sessionId: 'sess_1',
        canonicalProjectRoot: '/workspace/proj-a',
        operation: 'host/writeFile',
        args: { path: 'a.txt', content: 'hi' },
        decision: 'yes',
      }),
    (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_APPROVAL_INVALID
  );

  // Register a third approval and verify valid consumption + no reuse
  const req3 = manager.register({
    nodeId: 'node_1',
    connectionId: 'conn_3',
    endpoint: 'ws://127.0.0.1:4190',
    sessionId: 'sess_1',
    canonicalProjectRoot: '/workspace/proj-a',
    operation: 'host/writeFile',
    args: { path: 'b.txt', content: 'ok' },
  });
  const consumed = manager.consume({
    approvalId: req3.approvalId,
    nodeId: 'node_1',
    connectionId: 'conn_3',
    endpoint: 'ws://127.0.0.1:4190',
    sessionId: 'sess_1',
    canonicalProjectRoot: '/workspace/proj-a',
    operation: 'host/writeFile',
    args: { path: 'b.txt', content: 'ok' },
    decision: 'yes',
  });
  assert.equal(consumed.approved, true);

  // Reuse is blocked
  assert.throws(
    () =>
      manager.consume({
        approvalId: req3.approvalId,
        nodeId: 'node_1',
        connectionId: 'conn_3',
        endpoint: 'ws://127.0.0.1:4190',
        sessionId: 'sess_1',
        canonicalProjectRoot: '/workspace/proj-a',
        operation: 'host/writeFile',
        args: { path: 'b.txt', content: 'ok' },
        decision: 'yes',
      }),
    (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_APPROVAL_INVALID
  );

  // Expiration check
  const req4 = manager.register({
    nodeId: 'node_1',
    connectionId: 'conn_4',
    endpoint: 'ws://127.0.0.1:4190',
    sessionId: 'sess_1',
    canonicalProjectRoot: '/workspace/proj-a',
    operation: 'host/writeFile',
    args: { path: 'c.txt', content: 'exp' },
    ttlMs: 500,
  });
  nowMs += 1000;
  assert.throws(
    () =>
      manager.consume({
        approvalId: req4.approvalId,
        nodeId: 'node_1',
        connectionId: 'conn_4',
        endpoint: 'ws://127.0.0.1:4190',
        sessionId: 'sess_1',
        canonicalProjectRoot: '/workspace/proj-a',
        operation: 'host/writeFile',
        args: { path: 'c.txt', content: 'exp' },
        decision: 'yes',
      }),
    (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_APPROVAL_INVALID
  );
});
