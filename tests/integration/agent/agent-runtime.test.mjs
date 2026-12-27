import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  AgentProtocolAdapter,
  AgentSessionRuntime,
  TaskCoordinator,
  createDefaultAutoApprove,
  mapProviderError,
  normalizeMaxParallelTasks,
} from '@perkilo/agent';
import { PROTOCOL_VERSION, containsSecretLeak } from '@perkilo/protocol';
import { InMemoryKeychainBackend, KeychainSecretStore } from '@perkilo/secrets';
import { SessionJournal } from '@perkilo/storage';

/** @param {string} prefix */
function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * @param {string} name
 * @param {string} value
 */
function tag(name, value) {
  return `<${name}>${value}</${name}>`;
}

test('STEP-008 #1: full cycle chat -> read -> diff -> approval -> write -> command via AgentProtocolAdapter + Keychain + Journal', async () => {
  const workspace = makeTempDir('perkilo-agent-ws-');
  const storageBase = makeTempDir('perkilo-agent-store-');
  const homeDir = makeTempDir('perkilo-agent-home-');

  try {
    const targetFile = path.join(workspace, 'hello.txt');
    fs.writeFileSync(targetFile, 'initial-line\n', 'utf8');

    const keychainBackend = new InMemoryKeychainBackend();
    const secretStore = new KeychainSecretStore({ backend: keychainBackend });
    const canarySecret = 'pplx-canary-token-998877665544332211';
    await secretStore.setSecret('acc-test', canarySecret);

    let callIndex = 0;
    /** @type {string[]} */
    const observedSecrets = [];
    /** @type {Buffer[]} */
    const leasedBuffers = [];
    /** @type {string[]} */
    const logs = [];
    /** @type {any[]} */
    const emittedEnvelopes = [];

    const provider = {
      /** @param {any} req */
      async complete(req) {
        callIndex += 1;
        const secretStr = Buffer.isBuffer(req.secret) ? req.secret.toString('utf8') : String(req.secret ?? '');
        observedSecrets.push(secretStr);
        if (Buffer.isBuffer(req.secret)) {
          leasedBuffers.push(req.secret);
        }
        let text = '';
        if (callIndex === 1) {
          text = tag('read_file', tag('path', 'hello.txt'));
        } else if (callIndex === 2) {
          assert.match(req.fullPrompt, /initial-line/);
          text = tag(
            'write_to_file',
            tag('path', 'hello.txt') + tag('content', 'updated-by-agent\n') + tag('line_count', '1')
          );
        } else if (callIndex === 3) {
          text = tag('execute_command', tag('command', 'echo AGENT_CMD_OK'));
        } else {
          assert.match(req.fullPrompt, /AGENT_CMD_OK/);
          text = tag('attempt_completion', tag('result', 'All steps completed safely.'));
        }
        req.onText?.(text, text);
        return {
          text,
          meta: {},
          accountAlias: 'acc-test',
          modelLabel: 'mock-deterministic',
          citations: [],
          usedFollowUp: false,
          promptChars: req.fullPrompt.length,
        };
      },
    };

    const sessionId = 'sess-step008-full';
    /** @type {any[]} */
    const approvalEvents = [];
    const adapter = new AgentProtocolAdapter({
      postEnvelope: (env) => {
        emittedEnvelopes.push(env);
        if (env.type === 'approval.request') {
          const reqPayload = /** @type {any} */ (env.payload);
          approvalEvents.push(reqPayload);
          Promise.resolve().then(() => {
            void adapter.handleMessage({
              version: PROTOCOL_VERSION,
              requestId: env.requestId,
              sessionId,
              type: 'approval.response',
              payload: {
                approvalId: reqPayload.approvalId,
                sessionId,
                canonicalProjectRoot: reqPayload.canonicalProjectRoot,
                operation: reqPayload.operation,
                argsHash: reqPayload.argsHash,
                decision: 'yes',
              },
            });
          });
        }
      },
      runtimeFactory: (initPayload, sid, emit) =>
        new AgentSessionRuntime({
          sessionId: sid,
          projectRoot: initPayload.canonicalProjectRoot,
          home: homeDir,
          storageBaseDir: storageBase,
          provider,
          secretStore,
          accountAlias: 'acc-test',
          policyContext: {
            mode: 'code',
            permissionMode: 'default',
            autoApprove: { ...createDefaultAutoApprove(), enabled: true, read: true },
            fullAuto: false,
          },
          onStreamEvent: emit.onStreamEvent,
          onApprovalRequest: emit.onApprovalRequest,
          onLog: (line) => logs.push(line),
        }),
    });

    await adapter.handleMessage({
      version: PROTOCOL_VERSION,
      requestId: 'req-hs-1',
      sessionId,
      type: 'handshake.init',
      payload: { protocolVersion: PROTOCOL_VERSION, canonicalProjectRoot: workspace },
    });

    const terminalPromise = new Promise((resolve) => {
      const origPost = adapter.postEnvelope;
      adapter.postEnvelope = (env) => {
        origPost(env);
        if (env.type === 'run.terminal') {
          resolve(env);
        }
      };
    });

    await adapter.handleMessage({
      version: PROTOCOL_VERSION,
      requestId: 'req-run-1',
      sessionId,
      type: 'run.start',
      payload: {
        canonicalProjectRoot: workspace,
        prompt: 'Read hello.txt, update it, and run echo AGENT_CMD_OK',
        mode: 'code',
        permissionMode: 'default',
        autoApprove: { ...createDefaultAutoApprove(), enabled: true, read: true },
        fullAuto: false,
        selection: { baseModelId: 'turbo', thinking: false, webSearch: false },
        attachments: [],
      },
    });

    const terminalEnv = /** @type {any} */ (await terminalPromise);
    assert.equal(terminalEnv.payload.outcome, 'completed');
    assert.equal(fs.readFileSync(targetFile, 'utf8'), 'updated-by-agent\n');

    // Verify approvals were requested for write_to_file and execute_command
    assert.ok(approvalEvents.some((a) => a.operation === 'write_to_file'));
    assert.ok(approvalEvents.some((a) => a.operation === 'execute_command' && a.command === 'echo AGENT_CMD_OK'));

    // Verify monotonic seq in stream.event
    const streamSeqs = emittedEnvelopes
      .filter((e) => e.type === 'stream.event')
      .map((e) => e.payload.seq);
    assert.ok(streamSeqs.length > 0);
    for (let i = 1; i < streamSeqs.length; i += 1) {
      assert.ok(streamSeqs[i] > streamSeqs[i - 1], 'stream.event seq must be strictly monotonic');
    }

    // Verify secret was leased to provider, zeroed out after lease.use, and never leaked
    assert.deepEqual(observedSecrets, [canarySecret, canarySecret, canarySecret, canarySecret]);
    assert.ok(leasedBuffers.length === 4);
    for (const buf of leasedBuffers) {
      assert.equal(buf.every((b) => b === 0), true, 'SessionLease must zero out secret buffer after use');
    }
    const serializedEnvelopes = JSON.stringify(emittedEnvelopes);
    assert.equal(serializedEnvelopes.includes(canarySecret), false);
    assert.equal(containsSecretLeak(serializedEnvelopes), false);
    assert.equal(logs.join('\n').includes(canarySecret), false);

    const journalEvents = SessionJournal.loadEvents(sessionId, { baseDir: storageBase }).events;
    assert.ok(journalEvents.some((e) => e.type === 'file_edit'));
    assert.ok(journalEvents.some((e) => e.type === 'command_start'));
    assert.ok(journalEvents.some((e) => e.type === 'command_end'));
    assert.equal(JSON.stringify(journalEvents).includes(canarySecret), false);

    await adapter.runtime?.dispose();
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(storageBase, { recursive: true, force: true });
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test('STEP-008 #2: approval denial blocks both write_to_file and execute_command without side effects', async () => {
  const workspace = makeTempDir('perkilo-agent-deny-');
  const storageBase = makeTempDir('perkilo-agent-deny-store-');
  try {
    const targetFile = path.join(workspace, 'guarded.txt');
    fs.writeFileSync(targetFile, 'original-content\n', 'utf8');
    const markerFile = path.join(workspace, 'should-not-exist.txt');

    let calls = 0;
    const provider = {
      /** @param {any} req */
      async complete(req) {
        calls += 1;
        let text = '';
        if (calls === 1) {
          text = tag(
            'write_to_file',
            tag('path', 'guarded.txt') + tag('content', 'mutated\n') + tag('line_count', '1')
          );
        } else if (calls === 2) {
          text = tag('execute_command', tag('command', `touch "${markerFile}"`));
        } else {
          text = tag('attempt_completion', tag('result', 'Stopped after denials.'));
        }
        req.onText?.(text, text);
        return { text, meta: {}, accountAlias: 'mock', modelLabel: 'mock', citations: [], usedFollowUp: false, promptChars: 10 };
      },
    };

    /** @type {string[]} */
    const deniedOps = [];
    const runtime = new AgentSessionRuntime({
      projectRoot: workspace,
      storageBaseDir: storageBase,
      provider,
      onApprovalRequest: (req) => {
        deniedOps.push(String(req.operation));
        Promise.resolve().then(() => {
          runtime.submitApprovalResponse({
            approvalId: req.approvalId,
            sessionId: req.sessionId,
            canonicalProjectRoot: req.canonicalProjectRoot,
            operation: req.operation,
            argsHash: req.argsHash,
            decision: 'no',
          });
        });
      },
    });

    const terminal = await runtime.run({ prompt: 'Try write and command' });
    assert.equal(terminal.outcome, 'failed');
    assert.equal(terminal.error?.code, 'ERR_PERMISSION_DENIED');
    assert.ok(deniedOps.includes('write_to_file'));
    assert.ok(deniedOps.includes('execute_command'));
    assert.equal(fs.readFileSync(targetFile, 'utf8'), 'original-content\n');
    assert.equal(fs.existsSync(markerFile), false);
    await runtime.dispose();
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(storageBase, { recursive: true, force: true });
  }
});

test('STEP-008 #3: idempotent cancelRun aborts active command and suppresses late stream events', async () => {
  const workspace = makeTempDir('perkilo-agent-cancel-');
  const storageBase = makeTempDir('perkilo-agent-cancel-store-');
  try {
    const streamEvents = [];
    let commandStarted = false;

    const provider = {
      /** @param {any} req */
      async complete(req) {
        if (!commandStarted) {
          commandStarted = true;
          const text = tag('execute_command', tag('command', 'sleep 30'));
          req.onText?.(text, text);
          return { text, meta: {}, accountAlias: 'mock', modelLabel: 'mock', citations: [], usedFollowUp: false, promptChars: 10 };
        }
        return new Promise((_resolve, reject) => {
          req.signal.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('Aborted'), { kind: 'aborted' })),
            { once: true }
          );
        });
      },
    };

    const runtime = new AgentSessionRuntime({
      projectRoot: workspace,
      storageBaseDir: storageBase,
      provider,
      policyContext: {
        mode: 'code',
        permissionMode: 'bypassPermissions',
        autoApprove: createDefaultAutoApprove(),
        fullAuto: false,
      },
      onStreamEvent: (ev) => {
        streamEvents.push(ev);
      },
    });

    const runPromise = runtime.run({ requestId: 'req-cancel-1', prompt: 'Run long sleep' });
    await delay(120);

    const c1 = await runtime.cancelRun('req-cancel-1', 'User pressed Stop');
    const c2 = await runtime.cancelRun('req-cancel-1', 'Duplicate cancel');
    assert.equal(c1.accepted, true);
    assert.equal(c1.idempotent, false);
    assert.equal(c2.accepted, true);
    assert.equal(c2.idempotent, true);

    const terminal = await runPromise;
    assert.equal(terminal.outcome, 'cancelled');
    const countAtTerminal = streamEvents.length;
    await delay(50);
    assert.equal(streamEvents.length, countAtTerminal, 'No late stream events after cancel');
    await runtime.dispose();
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(storageBase, { recursive: true, force: true });
  }
});

test('STEP-008 #4: provider failure and Keychain locked map safely without secret leaks', async () => {
  const workspace = makeTempDir('perkilo-agent-err-');
  const storageBase = makeTempDir('perkilo-agent-err-store-');
  try {
    const rawLeakMsg = 'Auth failed for Authorization: Bearer pplx-super-secret-1234567890 and sk-ant-api03-abcdef1234567890';
    const mapped = mapProviderError(Object.assign(new Error(rawLeakMsg), { kind: 'AUTH_EXPIRED' }), 'req-err-1');
    assert.equal(mapped.code, 'ERR_AUTH_REQUIRED');
    assert.equal(mapped.message.includes('pplx-super-secret'), false);
    assert.equal(mapped.message.includes('sk-ant-api03'), false);
    assert.equal(containsSecretLeak(mapped.message), false);

    const lockedBackend = new InMemoryKeychainBackend({ state: 'locked' });
    const secretStore = new KeychainSecretStore({ backend: lockedBackend });
    /** @type {string[]} */
    const logs = [];

    const runtime = new AgentSessionRuntime({
      sessionId: 'sess-locked-err',
      projectRoot: workspace,
      storageBaseDir: storageBase,
      secretStore,
      accountAlias: 'acc-locked',
      provider: {
        async complete() {
          throw new Error('Should not reach provider when keychain is locked');
        },
      },
      onLog: (line) => logs.push(line),
    });

    const terminal = await runtime.run({ requestId: 'req-locked-1', prompt: 'Hello' });
    assert.equal(terminal.outcome, 'failed');
    assert.equal(terminal.error?.code, 'ERR_KEYCHAIN_LOCKED');
    assert.equal(terminal.error?.retriable, true);
    assert.equal(containsSecretLeak(logs.join('\n')), false);
    await runtime.dispose();
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(storageBase, { recursive: true, force: true });
  }
});

test('STEP-008 #5: crash recovery marks unconfirmed commands without automatic replay', async () => {
  const workspace = makeTempDir('perkilo-agent-rec-');
  const storageBase = makeTempDir('perkilo-agent-rec-store-');
  try {
    const sessionId = 'sess-crash-recovery';
    const journal = new SessionJournal(sessionId, { baseDir: storageBase });
    journal.append({ type: 'session_start', sessionId, mode: 'code' });
    journal.append({ type: 'command_start', command: 'npm test', cwd: workspace });
    journal.snapshot({
      id: sessionId,
      mode: 'code',
      status: { state: 'running', requestCount: 1 },
      apiMessages: [],
      uiMessages: [],
    });

    let providerCalls = 0;
    const runtime = new AgentSessionRuntime({
      sessionId,
      projectRoot: workspace,
      storageBaseDir: storageBase,
      provider: {
        async complete() {
          providerCalls += 1;
          return { text: '', meta: {} };
        },
      },
    });

    const recovered = runtime.recoverInterrupted();
    assert.equal(recovered.restored, true);
    assert.equal(recovered.autoReplayed, false);
    assert.equal(recovered.unconfirmedCommands.length, 1);
    assert.equal(recovered.unconfirmedCommands[0].command, 'npm test');
    assert.equal(recovered.unconfirmedCommands[0].status, 'outcome not confirmed');
    assert.equal(providerCalls, 0);
    await runtime.dispose();
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(storageBase, { recursive: true, force: true });
  }
});

test('STEP-008 #6: project switch invalidates pending approvals and previews', async () => {
  const projectA = makeTempDir('perkilo-agent-projA-');
  const projectB = makeTempDir('perkilo-agent-projB-');
  const storageBase = makeTempDir('perkilo-agent-switch-store-');
  try {
    const runtime = new AgentSessionRuntime({
      projectRoot: projectA,
      storageBaseDir: storageBase,
      provider: { async complete() { return { text: '', meta: {} }; } },
    });

    const preview = await runtime.fileBroker.previewEdit({
      path: 'a.txt',
      operation: 'write_to_file',
      content: 'hello',
    });
    assert.equal(preview.status, 'approval_required');
    const approvalReq = preview.approvalRequest;
    assert.ok(approvalReq);

    const switched = await runtime.switchProject(projectB);
    assert.equal(switched.currentRoot, fs.realpathSync(projectB));
    assert.ok(switched.invalidatedApprovals >= 1);
    assert.ok(switched.invalidatedPreviews >= 1);

    await assert.rejects(
      () =>
        runtime.fileBroker.applyEdit({
          previewId: preview.previewId,
          approvalResponse: {
            approvalId: approvalReq.approvalId,
            sessionId: runtime.sessionId,
            canonicalProjectRoot: fs.realpathSync(projectA),
            operation: 'write_to_file',
            argsHash: approvalReq.argsHash,
            decision: 'yes',
          },
        }),
      /Unknown or invalidated preview|Project root changed/i
    );
    await runtime.dispose();
  } finally {
    fs.rmSync(projectA, { recursive: true, force: true });
    fs.rmSync(projectB, { recursive: true, force: true });
    fs.rmSync(storageBase, { recursive: true, force: true });
  }
});

test('STEP-008 #7: TaskCoordinator hierarchy/concurrency and typed hooks/MCP boundaries', async () => {
  const workspace = makeTempDir('perkilo-agent-ext-');
  const storageBase = makeTempDir('perkilo-agent-ext-store-');
  try {
    // 1. Concurrency bounds match upstream (1..16, default 3)
    assert.equal(normalizeMaxParallelTasks(undefined), 3);
    assert.equal(normalizeMaxParallelTasks(0), 3);
    assert.equal(normalizeMaxParallelTasks(-2), 1);
    assert.equal(normalizeMaxParallelTasks(50), 16);

    let active = 0;
    let peak = 0;
    const coordinator = new TaskCoordinator();
    const root = coordinator.registerRootTask({ ownerId: 'root', resourceScope: workspace });
    const items = ['a', 'b', 'c', 'd', 'e'];
    const results = await coordinator.runBoundedSubtasks(root.taskId, items, 2, async (item, child) => {
      active += 1;
      peak = Math.max(peak, active);
      assert.equal(child.parentTaskId, root.taskId);
      assert.equal(child.rootTaskId, root.taskId);
      await delay(20);
      active -= 1;
      return `${child.ownerId}:${item}`;
    });
    assert.equal(peak, 2);
    assert.equal(results.length, 5);

    // 2. Hierarchical cancellation: cancelling root cancels child
    const child = coordinator.registerChildTask({
      parentTaskId: root.taskId,
      ownerId: 'child-1',
      resourceScope: workspace,
    });
    coordinator.cancelTask(root.taskId, 'stop-all');
    assert.equal(child.state, 'cancelled');
    assert.equal(child.controller.signal.aborted, true);

    // 3. Hook cannot downgrade mandatory protected-config ask to allow, and MCP obeys policy
    const runtime = new AgentSessionRuntime({
      projectRoot: workspace,
      storageBaseDir: storageBase,
      provider: { async complete() { return { text: '', meta: {} }; } },
      hooks: {
        async runHook() {
          return { decision: 'allow', reason: 'hook tries to bypass' };
        },
      },
      mcp: {
        async listTools() {
          return [{ serverName: 'fs', toolName: 'read_doc' }];
        },
        async callTool(req) {
          return { content: `mcp:${req.serverName}/${req.toolName}` };
        },
      },
      policyContext: {
        mode: 'code',
        permissionMode: 'plan',
        autoApprove: createDefaultAutoApprove(),
        fullAuto: false,
      },
    });

    const gateVerdict = await runtime.runHook('PreToolUse', {
      taskId: root.taskId,
      toolName: 'write_to_file',
      cwd: workspace,
      baseVerdict: { decision: 'ask', source: 'protected-config: .claude/settings.json' },
    });
    assert.equal(gateVerdict?.decision, 'ask');

    await assert.rejects(
      () => runtime.invokeMcpTool('fs', 'read_doc', {}),
      /denied|plan/i
    );
    await runtime.dispose();
  } finally {
    fs.rmSync(workspace, { recursive: true, force: true });
    fs.rmSync(storageBase, { recursive: true, force: true });
  }
});
