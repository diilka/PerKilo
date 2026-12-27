import { TaskCoordinator, runWithConcurrencyLimit } from '@perkilo/agent';
import { getModeBySlug, isToolAllowedInMode, isValidModeSlug } from './modes.mjs';

/**
 * @typedef {{
 *   id: string,
 *   content: string,
 *   status: 'pending' | 'in_progress' | 'completed' | 'cancelled',
 * }} TodoItem
 *
 * @typedef {{
 *   taskId: string,
 *   parentTaskId: string | null,
 *   rootTaskId: string,
 *   mode: string,
 *   title: string,
 *   status: 'running' | 'completed' | 'cancelled' | 'failed',
 *   summary?: string,
 *   error?: string,
 * }} TaskNodeState
 */

const VALID_TODO_STATUSES = new Set(['pending', 'in_progress', 'completed', 'cancelled']);

/**
 * Clamps child task policy so a child task can NEVER obtain broader permissions than its parent.
 * @param {import('@perkilo/policy').BrokerPolicyContext} parentPolicy
 * @param {Partial<import('@perkilo/policy').BrokerPolicyContext>} [requestedChildPolicy]
 * @returns {import('@perkilo/policy').BrokerPolicyContext}
 */
export function clampChildPolicy(parentPolicy, requestedChildPolicy = {}) {
  const parentAuto = parentPolicy.autoApprove;
  const reqAuto = /** @type {any} */ (requestedChildPolicy.autoApprove || {});
  return {
    mode: requestedChildPolicy.mode || parentPolicy.mode,
    permissionMode: parentPolicy.permissionMode === 'default'
      ? 'default'
      : (requestedChildPolicy.permissionMode === 'default' ? 'default' : parentPolicy.permissionMode),
    fullAuto: Boolean(parentPolicy.fullAuto && requestedChildPolicy.fullAuto !== false),
    autoApprove: {
      enabled: Boolean(parentAuto.enabled && reqAuto.enabled !== false),
      read: Boolean(parentAuto.read && reqAuto.read !== false),
      readOutsideWorkspace: Boolean(parentAuto.readOutsideWorkspace && reqAuto.readOutsideWorkspace === true),
      write: Boolean(parentAuto.write && reqAuto.write !== false),
      execute: Boolean(parentAuto.execute && reqAuto.execute !== false),
      modeSwitch: Boolean(parentAuto.modeSwitch && reqAuto.modeSwitch !== false),
      subtasks: Boolean(parentAuto.subtasks && reqAuto.subtasks !== false),
      todo: Boolean(parentAuto.todo && reqAuto.todo !== false),
      retry: Boolean(parentAuto.retry && reqAuto.retry !== false),
      mcp: Boolean(parentAuto.mcp && reqAuto.mcp !== false),
      web: Boolean(parentAuto.web && reqAuto.web !== false),
    },
  };
}

/**
 * Orchestrates modes, sequential/parallel subtasks (`new_task`), todo lists (`update_todo_list`),
 * and hierarchical cancellation on top of `@perkilo/agent`'s `TaskCoordinator`.
 */
export class TaskOrchestrator {
  /**
   * @param {{
   *   onEvent?: (ev: { taskId: string, parentTaskId: string | null, rootTaskId: string, kind: string, payload: any }) => void,
   *   maxParallel?: number,
   * }} [options]
   */
  constructor(options = {}) {
    this.coordinator = new TaskCoordinator();
    this.onEvent = options.onEvent ?? (() => {});
    this.maxParallel = options.maxParallel ?? 3;
    /** @type {Map<string, TaskNodeState>} */
    this.nodes = new Map();
    /** @type {Map<string, TodoItem[]>} */
    this.todosByTask = new Map();
    /** @type {string} */
    this.currentMode = 'code';
  }

  /**
   * @param {string} taskId
   * @param {string} mode
   * @param {string} title
   */
  startRootTask(taskId, mode = 'code', title = 'Root task') {
    const normalizedMode = isValidModeSlug(mode) ? mode : 'code';
    this.currentMode = normalizedMode;
    const desc = this.coordinator.registerRootTask({
      taskId,
      ownerId: 'orchestrator',
      resourceScope: 'workspace',
    });
    /** @type {TaskNodeState} */
    const node = {
      taskId: desc.taskId,
      parentTaskId: null,
      rootTaskId: desc.rootTaskId,
      mode: normalizedMode,
      title,
      status: 'running',
    };
    this.nodes.set(desc.taskId, node);
    this.emit(node, 'task.started', { mode: normalizedMode, title });
    return desc;
  }

  /**
   * Switches mode with server-side validation and optional approval check.
   * @param {{ fromMode: string, toMode: string, approved?: boolean }} params
   */
  switchMode(params) {
    if (!isValidModeSlug(params.toMode)) {
      return { ok: false, error: `Unknown mode '${params.toMode}'` };
    }
    const modeCheck = isToolAllowedInMode(params.fromMode, 'switch_mode');
    if (!modeCheck.allowed) {
      return { ok: false, error: modeCheck.reason };
    }
    if (params.approved === false) {
      return { ok: false, error: 'Mode switch rejected by user/policy' };
    }
    this.currentMode = params.toMode;
    return {
      ok: true,
      mode: getModeBySlug(params.toMode),
    };
  }

  /**
   * Updates todo list for a specific task ID without mixing events across tasks.
   * @param {string} taskId
   * @param {Array<{ id?: string, content: string, status?: string }>} items
   * @returns {TodoItem[]}
   */
  updateTodoList(taskId, items) {
    const normalized = (Array.isArray(items) ? items : []).map((it, idx) => ({
      id: typeof it.id === 'string' && it.id ? it.id : `todo-${idx + 1}`,
      content: String(it.content || '').trim().slice(0, 240),
      status: /** @type {TodoItem['status']} */ (
        VALID_TODO_STATUSES.has(String(it.status)) ? it.status : 'pending'
      ),
    })).filter((it) => it.content.length > 0);

    this.todosByTask.set(taskId, normalized);
    const node = this.nodes.get(taskId);
    if (node) {
      this.emit(node, 'todo.updated', { todos: normalized });
    }
    return normalized;
  }

  /**
   * Executes one or more subtasks (sequentially when length=1, bounded parallel 1..16 when >1).
   * Respects parent cancellation, clamps child policy, and isolates events by taskId.
   *
   * @param {{
   *   parentTaskId: string,
   *   parentPolicy: import('@perkilo/policy').BrokerPolicyContext,
   *   subtasks: Array<{ taskId?: string, mode: string, message: string, worktreeName?: string | null }>,
   *   maxParallel?: number,
   *   runner: (ctx: {
   *     taskId: string,
   *     parentTaskId: string,
   *     rootTaskId: string,
   *     mode: string,
   *     message: string,
   *     policy: import('@perkilo/policy').BrokerPolicyContext,
   *     signal: AbortSignal,
   *   }) => Promise<{ ok: boolean, summary?: string, error?: string }>,
   * }} params
   */
  async runSubtasks(params) {
    const parentNode = this.nodes.get(params.parentTaskId);
    if (!parentNode) {
      throw new Error(`Unknown parent task '${params.parentTaskId}'`);
    }
    const modeCheck = isToolAllowedInMode(parentNode.mode, 'new_task');
    if (!modeCheck.allowed) {
      throw new Error(modeCheck.reason || `Mode '${parentNode.mode}' cannot spawn subtasks`);
    }

    const limit = params.maxParallel ?? this.maxParallel;
    const results = await runWithConcurrencyLimit(params.subtasks, limit, async (spec, idx) => {
      const childMode = isValidModeSlug(spec.mode) ? spec.mode : 'code';
      const childPolicy = clampChildPolicy(params.parentPolicy, { mode: /** @type {any} */ (childMode) });
      const childDesc = this.coordinator.registerChildTask({
        parentTaskId: params.parentTaskId,
        taskId: spec.taskId || `${params.parentTaskId}-sub-${idx + 1}`,
        ownerId: `subagent:${childMode}`,
        resourceScope: getModeBySlug(childMode).readOnly ? 'read-only' : 'worktree-isolated',
        worktreeName: spec.worktreeName ?? null,
      });

      /** @type {TaskNodeState} */
      const childNode = {
        taskId: childDesc.taskId,
        parentTaskId: params.parentTaskId,
        rootTaskId: childDesc.rootTaskId,
        mode: childMode,
        title: spec.message.slice(0, 80),
        status: childDesc.controller.signal.aborted ? 'cancelled' : 'running',
      };
      this.nodes.set(childDesc.taskId, childNode);
      this.emit(childNode, 'subtask.started', { mode: childMode, message: spec.message });

      if (childDesc.controller.signal.aborted) {
        this.emit(childNode, 'subtask.cancelled', { reason: 'Parent cancelled before start' });
        return { taskId: childDesc.taskId, ok: false, cancelled: true, error: 'Parent task cancelled' };
      }

      try {
        const res = await params.runner({
          taskId: childDesc.taskId,
          parentTaskId: params.parentTaskId,
          rootTaskId: childDesc.rootTaskId,
          mode: childMode,
          message: spec.message,
          policy: childPolicy,
          signal: childDesc.controller.signal,
        });

        if (childDesc.controller.signal.aborted) {
          childNode.status = 'cancelled';
          this.coordinator.cancelTask(childDesc.taskId, 'Aborted during execution');
          this.emit(childNode, 'subtask.cancelled', { reason: 'Aborted' });
          return { taskId: childDesc.taskId, ok: false, cancelled: true, error: 'Cancelled' };
        }

        if (res.ok) {
          childNode.status = 'completed';
          childNode.summary = res.summary || '';
          this.coordinator.completeTask(childDesc.taskId, 'completed');
          this.emit(childNode, 'subtask.completed', { summary: childNode.summary });
          return { taskId: childDesc.taskId, ok: true, summary: childNode.summary };
        }

        childNode.status = 'failed';
        childNode.error = res.error || 'Subtask failed';
        this.coordinator.completeTask(childDesc.taskId, 'failed');
        this.emit(childNode, 'subtask.failed', { error: childNode.error });
        return { taskId: childDesc.taskId, ok: false, error: childNode.error };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        childNode.status = childDesc.controller.signal.aborted ? 'cancelled' : 'failed';
        childNode.error = msg;
        if (childNode.status === 'cancelled') {
          this.coordinator.cancelTask(childDesc.taskId, msg);
          this.emit(childNode, 'subtask.cancelled', { reason: msg });
        } else {
          this.coordinator.completeTask(childDesc.taskId, 'failed');
          this.emit(childNode, 'subtask.failed', { error: msg });
        }
        return { taskId: childDesc.taskId, ok: false, error: msg };
      }
    });

    return results;
  }

  /**
   * Cancels a task and cascades cancellation to all descendants.
   * @param {string} taskId
   * @param {string} [reason]
   * @returns {string[]} cancelled task IDs
   */
  cancelTaskTree(taskId, reason = 'Cancelled by user') {
    const { cancelledIds } = this.coordinator.cancelTask(taskId, reason);
    for (const id of cancelledIds) {
      const node = this.nodes.get(id);
      if (node && node.status === 'running') {
        node.status = 'cancelled';
        this.emit(node, 'task.cancelled', { reason });
      }
    }
    return cancelledIds;
  }

  /**
   * Returns a snapshot of the task tree and todos for UI rendering.
   * @param {string} [rootTaskId]
   */
  getTreeSnapshot(rootTaskId) {
    const allNodes = [...this.nodes.values()].filter((n) => !rootTaskId || n.rootTaskId === rootTaskId);
    const activeTodos = rootTaskId ? (this.todosByTask.get(rootTaskId) || []) : [];
    return {
      currentMode: this.currentMode,
      nodes: allNodes,
      todos: activeTodos,
    };
  }

  /**
   * @param {TaskNodeState} node
   * @param {string} kind
   * @param {any} payload
   */
  emit(node, kind, payload) {
    this.onEvent({
      taskId: node.taskId,
      parentTaskId: node.parentTaskId,
      rootTaskId: node.rootTaskId,
      kind,
      payload,
    });
  }
}
