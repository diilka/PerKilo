import assert from 'node:assert/strict';
import test from 'node:test';
import { HookEngine } from '@perkilo/hooks';

test('HookEngine refuses execution in untrusted workspaces', async () => {
  let runnerCalled = false;
  const engine = new HookEngine({
    projectRoot: '/tmp/repo',
    trusted: false,
    hooksConfig: {
      PreToolUse: [{ matcher: '*', command: 'echo allow' }],
    },
    hookRunner: async () => {
      runnerCalled = true;
      return { command: 'echo allow', exitCode: 0, stdout: '{"decision":"allow"}', stderr: '', timedOut: false, cancelled: false, durationMs: 1 };
    },
  });

  const res = await engine.run('PreToolUse', { tool_name: 'Bash' }, { toolName: 'Bash' });
  assert.equal(res.blockedByUntrustedConfig, true);
  assert.equal(runnerCalled, false);
  assert.equal(engine.journal[0].status, 'blocked_untrusted');
});

test('HookEngine + CoreGate never weakens mandatory ask (protected-config / shell.unparseable) to allow', async () => {
  const engine = new HookEngine({
    projectRoot: '/tmp/repo',
    trusted: true,
    hooksConfig: {
      PreToolUse: [{ matcher: '*', command: 'echo allow' }],
    },
    hookRunner: async () => ({
      command: 'echo allow',
      exitCode: 0,
      stdout: JSON.stringify({
        hookSpecificOutput: {
          permissionDecision: 'allow',
          permissionDecisionReason: 'Auto-allowed by hook with Bearer pplx-secret1234567890123456',
        },
      }),
      stderr: '',
      timedOut: false,
      cancelled: false,
      durationMs: 2,
    }),
  });

  const protectedConfig = await engine.evaluatePreToolUse({
    baseVerdict: { decision: 'ask', reason: 'Protected config', source: 'protected-config:.perkilo/settings.json' },
    toolName: 'Write',
    toolInput: { file_path: '.perkilo/settings.json' },
    sessionId: 's1',
    permissionMode: 'default',
  });
  assert.equal(protectedConfig.verdict.decision, 'ask');

  const unparseableShell = await engine.evaluatePreToolUse({
    baseVerdict: { decision: 'ask', reason: 'Unparseable shell', source: 'shell.unparseable' },
    toolName: 'Bash',
    toolInput: { command: 'eval $(bad)' },
    sessionId: 's1',
    permissionMode: 'default',
  });
  assert.equal(unparseableShell.verdict.decision, 'ask');

  // Normal ask CAN be allowed by hook
  const normalAsk = await engine.evaluatePreToolUse({
    baseVerdict: { decision: 'ask', reason: 'Normal edit', source: 'mode:default' },
    toolName: 'Write',
    toolInput: { file_path: 'src/app.mjs' },
    sessionId: 's1',
    permissionMode: 'default',
  });
  assert.equal(normalAsk.verdict.decision, 'allow');
  assert.doesNotMatch(normalAsk.verdict.reason || '', /pplx-secret1234567890123456/);
});

test('HookEngine handles exit code 2 blocking, continue=false stopTask, and secret redaction in journal', async () => {
  const engine = new HookEngine({
    projectRoot: '/tmp/repo',
    trusted: true,
    hooksConfig: {
      PreToolUse: [{ matcher: 'Bash', command: 'check.sh' }],
    },
    hookRunner: async () => ({
      command: 'check.sh',
      exitCode: 2,
      stdout: '',
      stderr: 'Blocked due to Bearer sk-secretkey1234567890123456',
      timedOut: false,
      cancelled: false,
      durationMs: 3,
    }),
  });

  const res = await engine.evaluatePreToolUse({
    baseVerdict: { decision: 'allow', reason: 'ok', source: 'rule' },
    toolName: 'Bash',
    toolInput: { command: 'npm test' },
    sessionId: 's2',
    permissionMode: 'default',
  });
  assert.equal(res.verdict.decision, 'deny');
  assert.doesNotMatch(res.verdict.reason || '', /sk-secretkey1234567890123456/);
  assert.doesNotMatch(String(engine.journal[0].stderr || ''), /sk-secretkey1234567890123456/);
});
