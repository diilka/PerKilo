import { randomUUID } from 'node:crypto';

export const DEFAULT_MAX_PARALLEL_TASKS = 3;
export const MIN_PARALLEL_TASKS = 1;
export const MAX_PARALLEL_TASKS = 16;

/**
 * Normalizes maxParallel according to upstream PerplexiCode-Kilo semantics (1..16, default 3).
 * @param {number | undefined} maxParallel
 * @returns {number}
 */
export function normalizeMaxParallelTasks(maxParallel) {
  const raw = typeof maxParallel === 'number' && Number.isFinite(maxParallel)
    ? Math.floor(maxParallel || DEFAULT_MAX_PARALLEL_TASKS)
    : DEFAULT_MAX_PARALLEL_TASKS;
  return Math.max(MIN_PARALLEL_TASKS, Math.min(MAX_PARALLEL_TASKS, raw));
}

/**
 * Bounded concurrency runner matching upstream `runWithConcurrencyLimit` semantics.
 * Preserves input ordering in returned results.
 *
 * @template T, R
 * @param {readonly T[]} items
 * @param {number | undefined} maxParallel
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>}
 */
export async function runWithConcurrencyLimit(items, maxParallel, worker) {
  const limit = normalizeMaxParallelTasks(maxParallel);
  /** @type {R[]} */
  const results = new Array(items.length);
  let nextIndex = 0;

  async function lane() {
    while (true) {
      const idx = nextIndex;
      nextIndex += 1;
      if (idx >= items.length) {
        return;
      }
      results[idx] = await worker(items[idx], idx);
    }
  }

  const laneCount = Math.min(limit, items.length);
  const lanes = Array.from({ length: laneCount }, () => lane());
  await Promise.all(lanes);
  return results;
}

/**
 * @typedef {'running' | 'completed' | 'cancelled' | 'failed'} TaskState
 */

/**
 * @typedef {{
 *   taskId: string,
 *   parentTaskId: string | null,
 *   rootTaskId: string,
 *   ownerId: string,
 *   resourceScope: string,
 *   worktreeName: string | null,
 *   state: TaskState,
 *   controller: AbortController,
 *   createdAt: number,
 *   endedAt: number | null,
 *   cancelReason: string | null,
 * }} TaskDescriptor
 */

/**
 * Tracks root task, child tasks, explicit resource owners, and hierarchical cancellation scopes.
 */
export class TaskCoordinator {
  /**
   * @param {{ now?: () => number }} [options]
   */
  constructor(options = {}) {
    this.now = options.now ?? (() => Date.now());
    /** @type {Map<string, TaskDescriptor>} */
    this.tasks = new Map();
    /** @type {string | null} */
    this.rootTaskId = null;
  }

  /**
   * Registers the root task for the session.
   * @param {{
   *   taskId?: string,
   *   ownerId: string,
   *   resourceScope: string,
   *   worktreeName?: string | null,
   * }} params
   * @returns {TaskDescriptor}
   */
  registerRootTask(params) {
    const taskId = params.taskId ?? `task-root-${randomUUID()}`;
    const descriptor = /** @type {TaskDescriptor} */ ({
      taskId,
      parentTaskId: null,
      rootTaskId: taskId,
      ownerId: params.ownerId,
      resourceScope: params.resourceScope,
      worktreeName: params.worktreeName ?? null,
      state: 'running',
      controller: new AbortController(),
      createdAt: this.now(),
      endedAt: null,
      cancelReason: null,
    });
    this.rootTaskId = taskId;
    this.tasks.set(taskId, descriptor);
    return descriptor;
  }

  /**
   * Registers a child task under an existing parent task with its own cancellation scope.
   * If the parent is already aborted/cancelled, the child inherits the cancelled signal immediately.
   *
   * @param {{
   *   taskId?: string,
   *   parentTaskId: string,
   *   ownerId: string,
   *   resourceScope: string,
   *   worktreeName?: string | null,
   * }} params
   * @returns {TaskDescriptor}
   */
  registerChildTask(params) {
    const parent = this.tasks.get(params.parentTaskId);
    if (!parent) {
      throw new Error(`Parent task '${params.parentTaskId}' not found.`);
    }
    const taskId = params.taskId ?? `task-child-${randomUUID()}`;
    const controller = new AbortController();
    if (parent.controller.signal.aborted || parent.state === 'cancelled') {
      controller.abort(parent.cancelReason ?? 'Parent task cancelled');
    }

    const descriptor = /** @type {TaskDescriptor} */ ({
      taskId,
      parentTaskId: parent.taskId,
      rootTaskId: parent.rootTaskId,
      ownerId: params.ownerId,
      resourceScope: params.resourceScope,
      worktreeName: params.worktreeName ?? null,
      state: controller.signal.aborted ? 'cancelled' : 'running',
      controller,
      createdAt: this.now(),
      endedAt: controller.signal.aborted ? this.now() : null,
      cancelReason: controller.signal.aborted ? (parent.cancelReason ?? 'Parent task cancelled') : null,
    });
    this.tasks.set(taskId, descriptor);
    return descriptor;
  }

  /**
   * @param {string} taskId
   * @returns {TaskDescriptor | undefined}
   */
  getTask(taskId) {
    return this.tasks.get(taskId);
  }

  /**
   * @returns {TaskDescriptor[]}
   */
  listActiveTasks() {
    return [...this.tasks.values()].filter((t) => t.state === 'running');
  }

  /**
   * @param {string} parentTaskId
   * @returns {TaskDescriptor[]}
   */
  listChildren(parentTaskId) {
    return [...this.tasks.values()].filter((t) => t.parentTaskId === parentTaskId);
  }

  /**
   * Marks a task as completed/failed/cancelled if still running.
   * @param {string} taskId
   * @param {'completed' | 'failed' | 'cancelled'} finalState
   */
  completeTask(taskId, finalState) {
    const task = this.tasks.get(taskId);
    if (!task || task.state !== 'running') return;
    task.state = finalState;
    task.endedAt = this.now();
  }

  /**
   * Idempotently cancels a task and all of its descendant child tasks.
   * @param {string} taskId
   * @param {string} [reason]
   * @returns {{ cancelledIds: string[] }}
   */
  cancelTask(taskId, reason = 'Task cancelled') {
    const target = this.tasks.get(taskId);
    if (!target) {
      return { cancelledIds: [] };
    }
    /** @type {string[]} */
    const cancelledIds = [];
    const queue = [target];
    while (queue.length > 0) {
      const current = /** @type {TaskDescriptor} */ (queue.shift());
      if (current.state === 'running') {
        current.state = 'cancelled';
        current.endedAt = this.now();
        current.cancelReason = reason;
      }
      if (!current.controller.signal.aborted) {
        current.controller.abort(reason);
      }
      cancelledIds.push(current.taskId);
      for (const child of this.listChildren(current.taskId)) {
        queue.push(child);
      }
    }
    return { cancelledIds };
  }

  /**
   * Idempotently cancels all active tasks in the session.
   * @param {string} [reason]
   * @returns {{ cancelledIds: string[] }}
   */
  cancelAll(reason = 'Session cancelled') {
    if (this.rootTaskId) {
      return this.cancelTask(this.rootTaskId, reason);
    }
    /** @type {string[]} */
    const cancelledIds = [];
    for (const task of this.tasks.values()) {
      const res = this.cancelTask(task.taskId, reason);
      cancelledIds.push(...res.cancelledIds);
    }
    return { cancelledIds };
  }

  /**
   * Executes child subtasks under the parent's cancellation scope with bounded concurrency.
   *
   * @template TSpec, TResult
   * @param {string} parentTaskId
   * @param {readonly TSpec[]} specs
   * @param {number | undefined} maxParallel
   * @param {(spec: TSpec, child: TaskDescriptor, index: number) => Promise<TResult>} runner
   * @param {{ ownerPrefix?: string, resourceScopeFor?: (spec: TSpec, index: number) => string }} [options]
   * @returns {Promise<TResult[]>}
   */
  async runBoundedSubtasks(parentTaskId, specs, maxParallel, runner, options = {}) {
    const parent = this.tasks.get(parentTaskId);
    if (!parent) {
      throw new Error(`Parent task '${parentTaskId}' not found.`);
    }
    const ownerPrefix = options.ownerPrefix ?? 'subtask';

    return runWithConcurrencyLimit(specs, maxParallel, async (spec, index) => {
      const child = this.registerChildTask({
        parentTaskId,
        ownerId: `${ownerPrefix}-${index + 1}`,
        resourceScope: options.resourceScopeFor ? options.resourceScopeFor(spec, index) : parent.resourceScope,
      });

      if (child.controller.signal.aborted) {
        throw new Error(`Subtask '${child.taskId}' aborted before start: ${child.cancelReason}`);
      }

      try {
        const result = await runner(spec, child, index);
        this.completeTask(child.taskId, child.controller.signal.aborted ? 'cancelled' : 'completed');
        return result;
      } catch (err) {
        this.completeTask(child.taskId, child.controller.signal.aborted ? 'cancelled' : 'failed');
        throw err;
      }
    });
  }
}
