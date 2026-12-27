import assert from 'node:assert/strict';
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { test } from 'node:test';

import {
  PROCESS_ERROR_CODES,
  ProcessBroker,
  ProcessBrokerError,
  isProcessGroupAlive,
  spawnShellProcess,
} from '@perkilo/host-processes';
import { SessionJournal, restoreInterruptedSession } from '@perkilo/storage';

/** @param {string} prefix */
function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** @param {number} pid */
function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && typeof err === 'object' && 'code' in err && err.code === 'EPERM');
  }
}

/**
 * @param {Partial<import('@perkilo/policy').AutoApproveSettings>} [overrides]
 * @returns {import('@perkilo/policy').AutoApproveSettings}
 */
function defaultAutoApprove(overrides = {}) {
  return {
    enabled: false,
    read: false,
    readOutsideWorkspace: false,
    write: false,
    execute: false,
    modeSwitch: false,
    subtasks: false,
    todo: false,
    retry: false,
    mcp: false,
    web: false,
    ...overrides,
  };
}

/**
 * @param {Partial<Omit<import('@perkilo/policy').BrokerPolicyContext, 'autoApprove'>> & { autoApprove?: Partial<import('@perkilo/policy').AutoApproveSettings> }} [overrides]
 * @returns {import('@perkilo/policy').BrokerPolicyContext}
 */
function makePolicyContext(overrides = {}) {
  const { autoApprove: autoApproveOverrides, ...rest } = overrides;
  return {
    mode: 'code',
    permissionMode: 'default',
    autoApprove: defaultAutoApprove(autoApproveOverrides),
    fullAuto: false,
    allow: [],
    ask: [],
    deny: [],
    allowedCommands: [],
    deniedCommands: [],
    protectSecrets: true,
    ...rest,
  };
}

test('flood output enforces buffer cap and async backpressure without OOM', async () => {
  const dir = makeTempDir('perkilo-proc-flood-');
  try {
    let terminalCount = 0;
    let streamChunks = 0;
    const broker = new ProcessBroker({
      canonicalProjectRoot: dir,
      maxOutputBytes: 16 * 1024,
      retainedTailBytes: 8 * 1024,
      getPolicyContext: () => makePolicyContext({ permissionMode: 'bypassPermissions' }),
    });

    // Generate ~240 KiB of output from Node
    const cmd = `${JSON.stringify(process.execPath)} -e "for (let i = 0; i < 3000; i++) process.stdout.write('LINE-' + String(i).padStart(5, '0') + '-0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef\\n')"`;
    const result = await broker.executeCommand({
      command: cmd,
      onOutput: async () => {
        streamChunks += 1;
        // Brief async delay exercises stream pause/resume backpressure
        if (streamChunks % 20 === 0) {
          await new Promise((r) => setTimeout(r, 2));
        }
      },
      onTerminal: (t) => {
        terminalCount += 1;
        assert.equal(t.outcome, 'completed');
      },
    });

    assert.equal(terminalCount, 1);
    assert.equal(result.exitCode, 0);
    assert.equal(result.terminalOutcome, 'completed');
    assert.equal(result.truncated, true);
    assert.ok(result.totalBytes > 150_000, `expected >150KB totalBytes, got ${result.totalBytes}`);
    assert.ok(
      Buffer.byteLength(result.output, 'utf8') <= 16 * 1024,
      `expected retained output <= 16KB, got ${Buffer.byteLength(result.output, 'utf8')}`
    );
    assert.ok(result.droppedBytes > 0);
    assert.ok(streamChunks > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('child and grandchild processes are cleaned up via pgid with no orphans on cancel', async () => {
  const dir = makeTempDir('perkilo-proc-tree-');
  const pidFile = path.join(dir, 'pids.txt');
  try {
    const broker = new ProcessBroker({
      canonicalProjectRoot: dir,
      cancelGraceMs: 250,
      getPolicyContext: () => makePolicyContext({ permissionMode: 'bypassPermissions' }),
    });

    // Spawn a child node process that spawns a grandchild node process (which ignores SIGTERM),
    // both writing their PIDs to pidFile and sleeping.
    const grandchildFile = path.join(dir, 'grandchild.cjs');
    const childFile = path.join(dir, 'child.cjs');
    fs.writeFileSync(
      grandchildFile,
      `const fs = require('fs');
process.on('SIGTERM', () => {});
fs.appendFileSync(${JSON.stringify(pidFile)}, 'grandchild:' + process.pid + '\\n');
setInterval(() => {}, 1000);
`
    );
    fs.writeFileSync(
      childFile,
      `const fs = require('fs');
const cp = require('child_process');
fs.appendFileSync(${JSON.stringify(pidFile)}, 'child:' + process.pid + '\\n');
cp.spawn(process.execPath, [${JSON.stringify(grandchildFile)}], { stdio: 'ignore' });
setInterval(() => {}, 1000);
`
    );
    const cmd = `${JSON.stringify(process.execPath)} ${JSON.stringify(childFile)}`;

    let terminalEvents = 0;
    const runId = 'run-tree-1';
    const execPromise = broker.executeCommand({
      runId,
      command: cmd,
      onTerminal: (t) => {
        terminalEvents += 1;
        assert.equal(t.outcome, 'cancelled');
      },
    });

    // Wait until both child and grandchild PIDs are recorded
    const deadline = Date.now() + 5000;
    let pidsText = '';
    while (Date.now() < deadline) {
      if (fs.existsSync(pidFile)) {
        pidsText = fs.readFileSync(pidFile, 'utf8');
        if (pidsText.includes('child:') && pidsText.includes('grandchild:')) {
          break;
        }
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.ok(pidsText.includes('child:') && pidsText.includes('grandchild:'), 'expected child and grandchild PIDs');

    const childPid = Number((/child:(\d+)/.exec(pidsText) || [])[1]);
    const grandchildPid = Number((/grandchild:(\d+)/.exec(pidsText) || [])[1]);
    assert.ok(isPidAlive(childPid));
    assert.ok(isPidAlive(grandchildPid));

    // Idempotent cancel calls
    const startCancel = Date.now();
    const [c1, c2] = await Promise.all([
      broker.cancelRun(runId, 'user_stop'),
      broker.cancelRun(runId, 'user_stop_duplicate'),
    ]);
    assert.equal(c1, true);
    assert.equal(c2, true);

    const result = await execPromise;
    const cancelElapsed = Date.now() - startCancel;
    assert.ok(cancelElapsed < 3000, `cancel took too long: ${cancelElapsed}ms`);
    assert.equal(result.aborted, true);
    assert.equal(result.terminalOutcome, 'cancelled');
    assert.equal(terminalEvents, 1);

    // Give OS a tiny moment to reap, then verify no orphan processes remain
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(isPidAlive(childPid), false, 'child process leaked as orphan');
    assert.equal(isPidAlive(grandchildPid), false, 'grandchild process leaked as orphan');
    if (result.pgid) {
      assert.equal(isProcessGroupAlive(result.pgid), false, 'process group still alive');
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('long process timeout escalates SIGTERM -> SIGKILL and emits single failed outcome', async () => {
  const dir = makeTempDir('perkilo-proc-timeout-');
  try {
    let terminalCount = 0;
    const handle = spawnShellProcess(
      `${JSON.stringify(process.execPath)} -e "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"`,
      dir,
      {
        timeoutMs: 120,
        cancelGraceMs: 150,
        onTerminal: (t) => {
          terminalCount += 1;
          assert.equal(t.outcome, 'failed');
          assert.equal(t.timedOut, true);
        },
      }
    );

    const result = await handle.promise;
    // Calling cancel after completion is idempotent and returns the same result
    const afterCancel = await handle.cancel('late_cancel');
    assert.deepEqual(afterCancel, result);
    assert.equal(terminalCount, 1);
    assert.equal(result.timedOut, true);
    assert.equal(result.aborted, false);
    assert.equal(result.terminalOutcome, 'failed');
    if (result.pgid) {
      assert.equal(isProcessGroupAlive(result.pgid), false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('window close / worker loss cleans up processes and records outcome not confirmed in SessionJournal without replay', async () => {
  const dir = makeTempDir('perkilo-proc-crash-');
  const storageDir = makeTempDir('perkilo-proc-journal-');
  const markerFile = path.join(dir, 'replayed.txt');
  try {
    const sessionId = 'sess-crash-007';
    const journal = new SessionJournal(sessionId, { baseDir: storageDir });
    const broker = new ProcessBroker({
      canonicalProjectRoot: dir,
      sessionId,
      journal,
      cancelGraceMs: 150,
      getPolicyContext: () => makePolicyContext({ permissionMode: 'bypassPermissions' }),
    });

    const cmd = `${JSON.stringify(process.execPath)} -e "setInterval(() => {}, 1000);" && echo should-not-replay > ${JSON.stringify(markerFile)}`;
    const runPromise = broker.executeCommand({
      runId: 'run-crash-1',
      command: cmd,
    });

    await new Promise((r) => setTimeout(r, 80));

    // Simulate worker loss / window close
    const unconfirmed = await broker.handleInterruption('worker_crashed');
    assert.deepEqual(unconfirmed, [cmd]);

    const result = await runPromise;
    assert.equal(result.aborted, true);
    assert.equal(result.terminalOutcome, 'cancelled');
    if (result.pgid) {
      assert.equal(isProcessGroupAlive(result.pgid), false);
    }

    // Verify SessionJournal recorded command_unconfirmed and restoreInterruptedSession does NOT replay
    const loaded = SessionJournal.loadEvents(sessionId, { baseDir: storageDir });
    const unconfirmedEvent = loaded.events.find((e) => e.type === 'command_unconfirmed');
    assert.ok(unconfirmedEvent, 'expected command_unconfirmed event in SessionJournal');
    assert.equal(unconfirmedEvent.status, 'outcome not confirmed');
    assert.equal(unconfirmedEvent.command, cmd);

    const restored = restoreInterruptedSession(sessionId, { baseDir: storageDir });
    assert.equal(restored.autoReplayed, false);
    assert.deepEqual(restored.interruptedWork.unknownCommands, [cmd]);
    assert.equal(fs.existsSync(markerFile), false);

    // Subsequent executeCommand on disposed broker is rejected
    await assert.rejects(
      () => broker.executeCommand({ command: 'echo after-dispose' }),
      (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_WORKER_LOST
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(storageDir, { recursive: true, force: true });
  }
});

test('policy enforcement: manual ask/allow/deny, argsHash tamper guard, autoApprove, Full Auto, protected-config, and shell.unparseable', async () => {
  const dir = makeTempDir('perkilo-proc-policy-');
  try {
    let spawnCount = 0;
    /** @type {(file: string, args: string[], opts: cp.SpawnOptions) => cp.ChildProcess} */
    const countingSpawn = (file, args, opts) => {
      spawnCount += 1;
      return cp.spawn(file, args, opts);
    };

    // 1. Manual ask: does NOT spawn until approved; denial prevents spawn
    {
      spawnCount = 0;
      let askCalls = 0;
      const broker = new ProcessBroker({
        canonicalProjectRoot: dir,
        spawnFn: countingSpawn,
        getPolicyContext: () => makePolicyContext(),
        onApprovalRequest: async (req) => {
          askCalls += 1;
          assert.equal(spawnCount, 0, 'process must NOT spawn before approval response');
          assert.equal(req.operation, 'execute_command');
          assert.equal(req.command, 'echo manual-deny');
          return {
            approvalId: req.approvalId,
            sessionId: req.sessionId,
            canonicalProjectRoot: req.canonicalProjectRoot,
            operation: req.operation,
            argsHash: req.argsHash,
            decision: 'no',
            message: 'User declined',
          };
        },
      });
      await assert.rejects(
        () => broker.executeCommand({ command: 'echo manual-deny' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_APPROVAL_DENIED
      );
      assert.equal(askCalls, 1);
      assert.equal(spawnCount, 0);
    }

    // 2. Manual ask with tampered argsHash -> rejected, no spawn
    {
      spawnCount = 0;
      const broker = new ProcessBroker({
        canonicalProjectRoot: dir,
        spawnFn: countingSpawn,
        getPolicyContext: () => makePolicyContext(),
        onApprovalRequest: async (req) => ({
          approvalId: req.approvalId,
          sessionId: req.sessionId,
          canonicalProjectRoot: req.canonicalProjectRoot,
          operation: req.operation,
          argsHash: '0'.repeat(64),
          decision: 'yes',
        }),
      });
      await assert.rejects(
        () => broker.executeCommand({ command: 'echo tampered' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_APPROVAL_DENIED
      );
      assert.equal(spawnCount, 0);
    }

    // 3. Manual ask approved -> spawns once
    {
      spawnCount = 0;
      const broker = new ProcessBroker({
        canonicalProjectRoot: dir,
        spawnFn: countingSpawn,
        getPolicyContext: () => makePolicyContext(),
        onApprovalRequest: async (req) => ({
          approvalId: req.approvalId,
          sessionId: req.sessionId,
          canonicalProjectRoot: req.canonicalProjectRoot,
          operation: req.operation,
          argsHash: req.argsHash,
          decision: 'yes',
        }),
      });
      const res = await broker.executeCommand({ command: 'echo approved-ok' });
      assert.equal(spawnCount, 1);
      assert.equal(res.autoApproved, false);
      assert.match(res.output, /approved-ok/);
    }

    // 4. Explicit allow rule -> runs without approval prompt
    {
      spawnCount = 0;
      let askCalls = 0;
      const broker = new ProcessBroker({
        canonicalProjectRoot: dir,
        spawnFn: countingSpawn,
        getPolicyContext: () => makePolicyContext({ allow: ['Bash(echo:*)'] }),
        onApprovalRequest: async () => {
          askCalls += 1;
          throw new Error('should not ask');
        },
      });
      const res = await broker.executeCommand({ command: 'echo rule-allowed' });
      assert.equal(askCalls, 0);
      assert.equal(spawnCount, 1);
      assert.equal(res.autoApproved, true);
    }

    // 5. Explicit deny rule & plan mode -> never spawns
    {
      spawnCount = 0;
      const broker = new ProcessBroker({
        canonicalProjectRoot: dir,
        spawnFn: countingSpawn,
        getPolicyContext: () => makePolicyContext({ deny: ['Bash(rm:*)'] }),
      });
      await assert.rejects(
        () => broker.executeCommand({ command: 'echo ok && rm -rf /tmp/nonexistent' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_COMMAND_DENIED
      );
      assert.equal(spawnCount, 0);

      const planBroker = new ProcessBroker({
        canonicalProjectRoot: dir,
        spawnFn: countingSpawn,
        getPolicyContext: () => makePolicyContext({ permissionMode: 'plan' }),
      });
      await assert.rejects(
        () => planBroker.executeCommand({ command: 'echo in-plan' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_COMMAND_DENIED
      );
      assert.equal(spawnCount, 0);
    }

    // 6. Legacy autoApprove.execute -> allowedCommands run without ask, unparseable/protected still ask
    {
      spawnCount = 0;
      /** @type {Array<{ command: string, source: string }>} */
      const askedCommands = [];
      const broker = new ProcessBroker({
        canonicalProjectRoot: dir,
        spawnFn: countingSpawn,
        getPolicyContext: () =>
          makePolicyContext({
            autoApprove: { enabled: true, execute: true },
            allowedCommands: ['echo'],
          }),
        onApprovalRequest: async (req) => {
          askedCommands.push({ command: req.command, source: req.source });
          return {
            approvalId: req.approvalId,
            sessionId: req.sessionId,
            canonicalProjectRoot: req.canonicalProjectRoot,
            operation: req.operation,
            argsHash: req.argsHash,
            decision: 'no',
          };
        },
      });
      const res = await broker.executeCommand({ command: 'echo auto-ok' });
      assert.equal(res.autoApproved, true);
      assert.equal(askedCommands.length, 0);
      assert.equal(spawnCount, 1);

      // shell.unparseable in interactive autoApprove mode MUST ask (and never auto-approve)
      await assert.rejects(
        () => broker.executeCommand({ command: 'eval "echo nope"' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_APPROVAL_DENIED
      );
      assert.equal(askedCommands[0].source, 'shell.unparseable');
      assert.equal(spawnCount, 1);

      // protected-config: in interactive autoApprove mode MUST ask (using synthetic local path, never real user config)
      await assert.rejects(
        () => broker.executeCommand({ command: 'cat .perplexicode/settings.json' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_APPROVAL_DENIED
      );
      assert.match(askedCommands[1].source, /^protected-config:/);
      assert.equal(spawnCount, 1);
    }

    // 7. Full Auto: runs normal & dynamic syntax without asking, refuses protected-config, deniedCommands, sudo, and ask/secret rules without spawning
    {
      spawnCount = 0;
      let askCalls = 0;
      const broker = new ProcessBroker({
        canonicalProjectRoot: dir,
        spawnFn: countingSpawn,
        getPolicyContext: () =>
          makePolicyContext({
            fullAuto: true,
            ask: ['Bash(curl:*)'],
            deniedCommands: ['rm -rf'],
          }),
        onApprovalRequest: async () => {
          askCalls += 1;
          throw new Error('Full Auto must never wait for human approval');
        },
      });

      // Dynamic shell syntax runs in Full Auto
      const okRes = await broker.executeCommand({ command: 'MSG="full-auto-ok"; echo "$MSG"' });
      assert.equal(okRes.exitCode, 0);
      assert.match(okRes.output, /full-auto-ok/);
      assert.equal(spawnCount, 1);

      // Protected config refused in Full Auto without spawning
      await assert.rejects(
        () => broker.executeCommand({ command: 'cat .mcp.json' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_FULL_AUTO_REFUSED
      );
      // permissions.ask refused in Full Auto
      await assert.rejects(
        () => broker.executeCommand({ command: 'curl https://example.com' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_FULL_AUTO_REFUSED
      );
      // deniedCommands refused in Full Auto
      await assert.rejects(
        () => broker.executeCommand({ command: 'rm -rf ./tmp' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_FULL_AUTO_REFUSED
      );
      // sudo without explicit allow refused in Full Auto
      await assert.rejects(
        () => broker.executeCommand({ command: 'sudo ls' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_FULL_AUTO_REFUSED
      );
      // shell.unparseable combined with secret or ask rule refused in Full Auto
      await assert.rejects(
        () => broker.executeCommand({ command: 'eval "cat .env"' }),
        (err) => err instanceof ProcessBrokerError && err.code === PROCESS_ERROR_CODES.ERR_FULL_AUTO_REFUSED
      );

      assert.equal(askCalls, 0);
      assert.equal(spawnCount, 1);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
