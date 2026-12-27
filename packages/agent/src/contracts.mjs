/**
 * Typed extension points for hooks, MCP, worktree isolation, and completion providers.
 * These contracts decouple CoreSession runtime from external integrations (STEP-009..STEP-023)
 * while enforcing policy boundaries at every boundary.
 */

/**
 * @typedef {{
 *   fullPrompt: string,
 *   signal: AbortSignal,
 *   onText?: (delta: string, full: string) => void,
 *   onReasoning?: (delta: string, full: string) => void,
 *   secret?: string | Buffer,
 * }} ProviderCompletionRequest
 */

/**
 * @typedef {{
 *   text: string,
 *   meta?: Record<string, unknown>,
 *   accountAlias?: string,
 *   modelLabel?: string,
 *   citations?: unknown[],
 *   usedFollowUp?: boolean,
 *   promptChars?: number,
 * }} ProviderCompletionResult
 */

/**
 * @typedef {{
 *   complete: (request: ProviderCompletionRequest) => Promise<ProviderCompletionResult>,
 * }} CompletionProvider
 */

/**
 * @typedef {{
 *   event: 'PreToolUse' | 'PostToolUse' | 'WorktreeCreate' | 'WorktreeRemove' | 'SessionStart' | 'SessionEnd',
 *   sessionId: string,
 *   taskId: string,
 *   toolName?: string,
 *   params?: Record<string, unknown>,
 *   cwd: string,
 * }} HookInvocationContext
 */

/**
 * @typedef {{
 *   decision?: 'allow' | 'deny' | 'ask',
 *   reason?: string,
 *   updatedInput?: Record<string, unknown>,
 * }} HookDecisionResult
 */

/**
 * @typedef {{
 *   runHook: (ctx: HookInvocationContext) => Promise<HookDecisionResult | void>,
 * }} HookAdapter
 */

/**
 * @typedef {{
 *   serverName: string,
 *   toolName: string,
 *   args: Record<string, unknown>,
 *   signal?: AbortSignal,
 * }} McpCallRequest
 */

/**
 * @typedef {{
 *   listTools: () => Promise<Array<{ serverName: string, toolName: string, description?: string }>>,
 *   callTool: (req: McpCallRequest) => Promise<{ content: string, isError?: boolean }>,
 *   closeAll?: () => Promise<void>,
 * }} McpAdapter
 */

/**
 * @typedef {{
 *   name: string,
 *   worktreePath: string,
 *   mainRepoRoot: string,
 *   baseCommit: string,
 *   dirtyMainCheckout?: boolean,
 *   dirtyMainFiles?: string[],
 *   warningMessage?: string,
 * }} WorktreeHandle
 */

/**
 * @typedef {{
 *   createWorktree: (opts: {
 *     cwd: string,
 *     name?: string,
 *     taskId: string,
 *   }) => Promise<WorktreeHandle>,
 *   applyChanges: (handle: WorktreeHandle, opts?: { removeAfterApply?: boolean }) => Promise<{
 *     ok: boolean,
 *     state: 'applied' | 'conflict' | 'no_changes',
 *     conflictFiles: string[],
 *     message: string,
 *   }>,
 *   discardChanges: (handle: WorktreeHandle) => Promise<{
 *     ok: boolean,
 *     worktreeName: string,
 *     message: string,
 *   }>,
 * }} WorktreeAdapter
 */

/**
 * Validates and normalizes an optional HookAdapter.
 * @param {HookAdapter | undefined | null} adapter
 * @returns {HookAdapter | null}
 */
export function normalizeHookAdapter(adapter) {
  if (!adapter) return null;
  if (typeof adapter.runHook !== 'function') {
    throw new TypeError('HookAdapter must implement runHook(ctx).');
  }
  return adapter;
}

/**
 * Validates and normalizes an optional McpAdapter.
 * @param {McpAdapter | undefined | null} adapter
 * @returns {McpAdapter | null}
 */
export function normalizeMcpAdapter(adapter) {
  if (!adapter) return null;
  if (typeof adapter.listTools !== 'function' || typeof adapter.callTool !== 'function') {
    throw new TypeError('McpAdapter must implement listTools() and callTool(req).');
  }
  return adapter;
}

/**
 * Validates and normalizes an optional WorktreeAdapter.
 * @param {WorktreeAdapter | undefined | null} adapter
 * @returns {WorktreeAdapter | null}
 */
export function normalizeWorktreeAdapter(adapter) {
  if (!adapter) return null;
  if (
    typeof adapter.createWorktree !== 'function' ||
    typeof adapter.applyChanges !== 'function' ||
    typeof adapter.discardChanges !== 'function'
  ) {
    throw new TypeError('WorktreeAdapter must implement createWorktree, applyChanges, and discardChanges.');
  }
  return adapter;
}
