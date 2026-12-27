import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { InMemoryKeychainBackend, KeychainSecretStore } from '@perkilo/secrets';
import {
  BidirectionalRpcPeer,
  REMOTE_ERROR_CODES,
  RemoteConnectionManager,
  RemoteCoreClient,
  RemoteCredentialsStore,
  RemoteOperationUnknownError,
  generateServeToken,
  startRemoteCoreServer,
} from '@perkilo/remote';

/** @param {string} prefix */
function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('Two-node stand (Unix socket 0600 + WebSocket): connect/disconnect, mandatory operations, local Perplexity session, zero credentials on wire/logs', async () => {
  const dir = makeTempDir('perkilo-remote-stand-');
  const sockPath = path.join(dir, 'serve.sock');
  const remoteWorkspace = path.join(dir, 'remote-ws');
  fs.mkdirSync(remoteWorkspace, { recursive: true });
  fs.writeFileSync(path.join(remoteWorkspace, 'hello.txt'), 'initial-remote\n', 'utf8');

  const bearerToken = generateServeToken();
  const localPerplexityCookie = '__Secure-next-auth.session-token=local-only-perplexity-secret-xyz';

  const backend = new InMemoryKeychainBackend();
  const secretStore = new KeychainSecretStore({ namespace: 'remote-stand', backend });
  const credsStore = new RemoteCredentialsStore(secretStore);
  await credsStore.setToken(`unix://${sockPath}`, bearerToken, 'node_build_1');

  const server = await startRemoteCoreServer({
    cwd: remoteWorkspace,
    token: bearerToken,
    nodeId: 'node_build_1',
    socketPath: sockPath,
    port: 0,
    lspHandler: async (req) => `diagnostics:${String(req.path || 'workspace')}:clean`,
    sessionHandler: async ({ prompt, complete, ask, emitEvent }) => {
      emitEvent({ type: 'session_started', prompt });
      const completion = await complete({ fullPrompt: prompt, baseModelId: 'claude-opus' });
      const askReply = await ask({ kind: 'tool', tool: 'write_to_file', text: 'Apply edit?' });
      return {
        outcome: askReply.response === 'yes' ? 'completed' : 'rejected',
        text: completion.text,
        approvalResponse: askReply.response,
      };
    },
  });

  try {
    const stat = fs.statSync(sockPath);
    assert.equal(stat.mode & 0o777, 0o600);

    // 1. Connect via Unix socket using Keychain-backed RemoteCredentialsStore
    const client = new RemoteCoreClient({
      endpoint: `unix://${sockPath}`,
      credentialsStore: credsStore,
      pinnedNodeId: 'node_build_1',
      trustedNodeIds: ['node_build_1'],
      canonicalProjectRoot: remoteWorkspace,
      localCompletionProvider: {
        complete: async (req) => {
          // Local Perplexity cookie is used ONLY on client side and never crosses wire
          assert.ok(localPerplexityCookie.includes('local-only-perplexity-secret-xyz'));
          return {
            text: `local-llm-answer-for:${String(req.fullPrompt)}`,
            modelLabel: 'Claude Opus',
            accountAlias: 'local-pro',
          };
        },
      },
      onAsk: async (_runId, payload) => {
        assert.equal(payload.nodeId, 'node_build_1');
        assert.ok(payload.approvalId);
        return { response: 'yes' };
      },
    });

    const info = await client.connect();
    assert.equal(info.nodeId, 'node_build_1');
    assert.equal(client.connected, true);
    assert.equal(client.getState().executionMode, 'remote');
    assert.ok(client.capabilities.includes('host/runCommand'));

    const host = client.createAgentHost();
    assert.equal(await host.readFile('hello.txt'), 'initial-remote\n');

    await host.writeFile('created.txt', 'remote-write-ok\n');
    assert.equal(fs.readFileSync(path.join(remoteWorkspace, 'created.txt'), 'utf8'), 'remote-write-ok\n');

    /** @type {string[]} */
    const chunks = [];
    const cmdRes = await host.runCommand('echo remote-cmd-ok', remoteWorkspace, {
      signal: new AbortController().signal,
      timeoutMs: 5000,
      onOutput: (chunk) => chunks.push(chunk),
    });
    assert.equal(cmdRes.exitCode, 0);
    assert.match(cmdRes.output, /remote-cmd-ok/);

    const diag = await host.getDiagnostics('created.txt');
    assert.match(diag, /diagnostics:created\.txt:clean/);

    /** @type {unknown[]} */
    const events = [];
    assert.ok(server.wsUrl);
    const sessionClient = new RemoteCoreClient({
      endpoint: server.wsUrl,
      token: bearerToken,
      pinnedNodeId: 'node_build_1',
      trustedNodeIds: ['node_build_1'],
      canonicalProjectRoot: remoteWorkspace,
      onSessionEvent: (_runId, ev) => events.push(ev),
      localCompletionProvider: {
        complete: async (req) => ({
          text: `ws-local-llm:${String(req.fullPrompt)}`,
          modelLabel: 'Claude Opus',
        }),
      },
      onAsk: async () => ({ response: 'yes' }),
    });
    await sessionClient.connect();
    const sessRes = await sessionClient.runRemoteSession({ prompt: 'Refactor created.txt' });
    assert.equal(sessRes.outcome, 'completed');
    assert.equal(sessRes.text, 'ws-local-llm:Refactor created.txt');
    assert.equal(events.length, 1);

    await host.deleteFile('created.txt');
    assert.equal(fs.existsSync(path.join(remoteWorkspace, 'created.txt')), false);

    // Verify zero Perplexity credentials on wire, in logs, and in remote workspace
    const wireDump = server.getWireAuditFrames().join('\n');
    const serverLogs = server.getLogs().join('\n');
    const clientLogs = client.logs.join('\n');
    for (const haystack of [wireDump, serverLogs, clientLogs]) {
      assert.equal(haystack.includes('local-only-perplexity-secret-xyz'), false);
      assert.equal(haystack.includes('__Secure-next-auth.session-token'), false);
      assert.equal(haystack.includes(bearerToken), false);
    }

    client.disconnect();
    sessionClient.disconnect();
    assert.equal(client.connected, false);
    assert.equal(sessionClient.connected, false);
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Rejects auth failure, untrusted node, node identity mismatch, and incompatible protocol version', async () => {
  const dir = makeTempDir('perkilo-remote-reject-');
  const remoteWorkspace = path.join(dir, 'ws');
  fs.mkdirSync(remoteWorkspace, { recursive: true });
  const token = generateServeToken();

  const server = await startRemoteCoreServer({
    cwd: remoteWorkspace,
    token,
    nodeId: 'node_real',
    port: 0,
    protocolVersion: '1.0',
  });

  const oldVersionServer = await startRemoteCoreServer({
    cwd: remoteWorkspace,
    token,
    nodeId: 'node_old',
    port: 0,
    protocolVersion: '0.5',
  });

  try {
    assert.ok(server.wsUrl);
    assert.ok(oldVersionServer.wsUrl);
    // 1. Auth failure
    const badAuth = new RemoteCoreClient({
      endpoint: server.wsUrl,
      token: 'wrong-bearer-token-000000',
    });
    await assert.rejects(
      () => badAuth.connect(),
      (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_AUTH_FAILED
    );

    // 2. Untrusted node
    const untrusted = new RemoteCoreClient({
      endpoint: server.wsUrl,
      token,
      trustedNodeIds: ['node_other'],
    });
    await assert.rejects(
      () => untrusted.connect(),
      (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_UNTRUSTED_NODE
    );

    // 3. Node identity mismatch (pinnedNodeId)
    const mismatched = new RemoteCoreClient({
      endpoint: server.wsUrl,
      token,
      pinnedNodeId: 'node_expected',
    });
    await assert.rejects(
      () => mismatched.connect(),
      (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_NODE_IDENTITY_MISMATCH
    );

    // 4. Incompatible protocol version
    const incompatible = new RemoteCoreClient({
      endpoint: oldVersionServer.wsUrl,
      token,
    });
    await assert.rejects(
      () => incompatible.connect(),
      (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_INCOMPATIBLE_VERSION
    );
  } finally {
    await server.close();
    await oldVersionServer.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Timeout, disconnect before/after operation launch, unconfirmed cancel, and reconnect without side-effect replay', async () => {
  const dir = makeTempDir('perkilo-remote-faults-');
  const remoteWorkspace = path.join(dir, 'ws');
  fs.mkdirSync(remoteWorkspace, { recursive: true });
  const token = generateServeToken();

  let sessionExecutions = 0;
  const server = await startRemoteCoreServer({
    cwd: remoteWorkspace,
    token,
    nodeId: 'node_fault',
    port: 0,
    sessionHandler: async ({ prompt, signal }) => {
      sessionExecutions += 1;
      if (prompt === 'hang') {
        await new Promise((resolve) => {
          signal.addEventListener('abort', () => resolve(undefined), { once: true });
        });
        return { outcome: 'cancelled', text: '' };
      }
      return { outcome: 'completed', text: 'ok' };
    },
  });

  try {
    assert.ok(server.wsUrl);
    const manager = new RemoteConnectionManager();
    const client = await manager.connect({
      endpoint: server.wsUrl,
      token,
      trustedNodeIds: ['node_fault'],
      requestTimeoutMs: 120,
    });

    // 1. Timeout after sending mutating/session operation -> explicit unknown outcome
    await assert.rejects(
      () => client.runRemoteSession({ prompt: 'hang' }),
      (err) => err instanceof RemoteOperationUnknownError && err.outcome === 'unknown'
    );
    assert.equal(client.getState().unknownOperations.length, 1);

    // 2. Reconnect preserves unknownOperations and NEVER replays side effects automatically
    await manager.reconnect();
    assert.equal(sessionExecutions, 1);
    assert.equal(client.getState().unknownOperations.length, 1);

    // 3. Disconnect after launch with unconfirmed cancel -> unknown outcome
    const ac = new AbortController();
    const pendingRun = client.runRemoteSession({ prompt: 'hang', signal: ac.signal });
    await new Promise((r) => setTimeout(r, 20));
    ac.abort();
    // Immediately drop transport before abort confirmation arrives
    client.disconnect();

    await assert.rejects(
      () => pendingRun,
      (err) => err instanceof RemoteOperationUnknownError && err.outcome === 'unknown'
    );
    assert.equal(client.getState().unknownOperations.length, 2);

    // 4. Disconnect BEFORE operation launch -> ERR_REMOTE_DISCONNECTED (not unknown)
    await assert.rejects(
      () => client.writeFile('never-sent.txt', 'data'),
      (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_DISCONNECTED
    );
    assert.equal(client.getState().unknownOperations.length, 2);

    // 5. Project switch & app close invalidate approvals and close connection
    await manager.reconnect();
    client.approvalManager.register({
      nodeId: 'node_fault',
      connectionId: client.connectionId,
      endpoint: client.endpoint,
      sessionId: client.sessionId,
      canonicalProjectRoot: '/proj/one',
      operation: 'host/writeFile',
      args: { path: 'a.txt' },
    });
    manager.activeProjectRoot = '/proj/one';
    assert.equal(client.approvalManager.pendingCount, 1);
    manager.switchProject('/proj/two');
    assert.equal(client.approvalManager.pendingCount, 0);
    assert.equal(client.connected, false);

    manager.dispose();
  } finally {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('BidirectionalRpcPeer ignores late and duplicate responses safely', async () => {
  /** @type {string[]} */
  const outbound = [];
  const peer = new BidirectionalRpcPeer(
    (raw) => outbound.push(raw),
    () => undefined,
    async () => ({ ok: true })
  );

  const p1 = peer.call('ping', { n: 1 }, { timeoutMs: 25 });
  const reqId = JSON.parse(outbound[0]).id;

  await assert.rejects(
    () => p1,
    (/** @type {any} */ err) => err && err.code === REMOTE_ERROR_CODES.ERR_REMOTE_TIMEOUT
  );

  // Late response arrives after timeout
  await peer.handleIncomingText(JSON.stringify({ jsonrpc: '2.0', id: reqId, result: { late: true } }));
  // Duplicate response arrives
  await peer.handleIncomingText(JSON.stringify({ jsonrpc: '2.0', id: reqId, result: { dup: true } }));
  assert.equal(peer.lateOrDuplicateResponses, 2);

  // Normal call followed by duplicate response
  const p2 = peer.call('ping', { n: 2 });
  const reqId2 = JSON.parse(outbound[1]).id;
  await peer.handleIncomingText(JSON.stringify({ jsonrpc: '2.0', id: reqId2, result: { ok: 2 } }));
  assert.deepEqual(await p2, { ok: 2 });
  await peer.handleIncomingText(JSON.stringify({ jsonrpc: '2.0', id: reqId2, result: { ok: 999 } }));
  assert.equal(peer.lateOrDuplicateResponses, 3);
});
