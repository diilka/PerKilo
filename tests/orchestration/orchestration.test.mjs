import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MODES,
  TaskOrchestrator,
  clampChildPolicy,
  isToolAllowedInMode,
} from '@perkilo/orchestration';

/** @returns {import('@perkilo/policy').BrokerPolicyContext} */
function makeParentPolicy(overrides = {}) {
  return {
    mode: 'orchestrator',
    permissionMode: 'default',
    fullAuto: false,
    autoApprove: {
      enabled: true,
      read: true,
      readOutsideWorkspace: false,
      write: false,
      execute: false,
      modeSwitch: true,
      subtasks: true,
      todo: true,
      retry: false,
      mcp: false,
      web: false,
    },
    ...overrides,
  };
}

test('MODES defines all 6 upstream modes with strict server-side tool restrictions', () => {
  const slugs = MODES.map((m) => m.slug).sort();
  assert.deepEqual(slugs, ['architect', 'ask', 'code', 'debug', 'orchestrator', 'review']);

  // ask: read allowed, write/command/modes denied
  assert.equal(isToolAllowedInMode('ask', 'read_file').allowed, true);
  assert.equal(isToolAllowedInMode('ask', 'write_to_file').allowed, false);
  assert.equal(isToolAllowedInMode('ask', 'execute_command').allowed, false);
  assert.equal(isToolAllowedInMode('ask', 'switch_mode').allowed, false);

  // architect: markdown edit allowed, code edit & command denied
  assert.equal(isToolAllowedInMode('architect', 'write_to_file', 'docs/plan.md').allowed, true);
  assert.equal(isToolAllowedInMode('architect', 'write_to_file', 'src/index.mjs').allowed, false);
  assert.equal(isToolAllowedInMode('architect', 'execute_command').allowed, false);

  // review: read + command allowed, write denied
  assert.equal(isToolAllowedInMode('review', 'read_file').allowed, true);
  assert.equal(isToolAllowedInMode('review', 'execute_command').allowed, true);
  assert.equal(isToolAllowedInMode('review', 'write_to_file', 'README.md').allowed, false);

  // orchestrator: modes allowed, write/command denied
  assert.equal(isToolAllowedInMode('orchestrator', 'new_task').allowed, true);
  assert.equal(isToolAllowedInMode('orchestrator', 'update_todo_list').allowed, true);
  assert.equal(isToolAllowedInMode('orchestrator', 'write_to_file', 'a.md').allowed, false);
});

test('clampChildPolicy prevents child tasks from escalating parent permissions', () => {
  const parent = makeParentPolicy({ permissionMode: 'default', fullAuto: false });
  const child = clampChildPolicy(parent, {
    mode: 'code',
    permissionMode: 'bypassPermissions',
    fullAuto: true,
    autoApprove: {
      enabled: true,
      read: true,
      readOutsideWorkspace: true,
      write: true,
      execute: true,
      modeSwitch: true,
      subtasks: true,
      todo: true,
      retry: true,
      mcp: true,
      web: true,
    },
  });
  assert.equal(child.permissionMode, 'default');
  assert.equal(child.fullAuto, false);
  assert.equal(child.autoApprove.write, false);
  assert.equal(child.autoApprove.execute, false);
  assert.equal(child.autoApprove.readOutsideWorkspace, false);
});

test('TaskOrchestrator runs bounded parallel subtasks, isolates events, updates todos, and cascades cancellation', async () => {
  /** @type {any[]} */
  const events = [];
  const orch = new TaskOrchestrator({
    onEvent: (ev) => events.push(ev),
    maxParallel: 2,
  });

  orch.startRootTask('root-1', 'orchestrator', 'Build feature');
    /** @type {any} */
    const anyOrch = orch;
    const todos = anyOrch.updateTodoList('root-1', [
    { content: 'Design API', status: 'completed' },
    { content: 'Implement workers', status: 'in_progress' },
  ]);
  assert.equal(todos.length, 2);

  let activeCount = 0;
  let maxObservedConcurrency = 0;

  const results = await orch.runSubtasks({
    parentTaskId: 'root-1',
    parentPolicy: makeParentPolicy(),
    maxParallel: 2,
    subtasks: [
      { taskId: 'sub-1', mode: 'ask', message: 'Analyze schema' },
      { taskId: 'sub-2', mode: 'code', message: 'Write service' },
      { taskId: 'sub-3', mode: 'review', message: 'Review diff' },
    ],
    runner: async (ctx) => {
      activeCount += 1;
      maxObservedConcurrency = Math.max(maxObservedConcurrency, activeCount);
      await new Promise((r) => setTimeout(r, 15));
      activeCount -= 1;
      return { ok: true, summary: `done:${ctx.taskId}:${ctx.mode}` };
    },
  });

  assert.equal(maxObservedConcurrency <= 2, true);
  assert.equal(results.length, 3);
  assert.ok(results.every((r) => r.ok));
  assert.ok(events.some((e) => e.taskId === 'sub-2' && e.kind === 'subtask.completed'));

  // Cascading cancellation test
  const orch2 = new TaskOrchestrator();
  orch2.startRootTask('root-2', 'orchestrator', 'Cancel test');
  let childAborted = false;
  const runPromise = orch2.runSubtasks({
    parentTaskId: 'root-2',
    parentPolicy: makeParentPolicy(),
    subtasks: [{ taskId: 'sub-cancel', mode: 'code', message: 'Long work' }],
    runner: async (ctx) => {
      await new Promise((resolve) => {
        ctx.signal.addEventListener('abort', () => {
          childAborted = true;
          resolve(undefined);
        }, { once: true });
      });
      return { ok: false, error: 'aborted' };
    },
  });

  await new Promise((r) => setTimeout(r, 10));
  const cancelledIds = orch2.cancelTaskTree('root-2', 'User stopped');
  const cancelRes = await runPromise;

  assert.equal(childAborted, true);
  assert.ok(cancelledIds.includes('root-2'));
  assert.ok(cancelledIds.includes('sub-cancel'));
  assert.equal(/** @type {any} */ (cancelRes[0]).cancelled, true);

  // switchMode validation
  const switched = orch.switchMode({ fromMode: 'orchestrator', toMode: 'code', approved: true });
  assert.equal(switched.ok, true);
  assert.equal(switched.mode?.slug, 'code');

  const deniedSwitch = orch.switchMode({ fromMode: 'ask', toMode: 'code', approved: true });
  assert.equal(deniedSwitch.ok, false);
});
