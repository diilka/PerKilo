import { applyCoreGateHook } from '@perkilo/policy';
import { redactSecrets } from '@perkilo/protocol';

export const HOOK_EVENTS = Object.freeze([
  'PreToolUse',
  'PostToolUse',
  'UserPromptSubmit',
  'SessionStart',
  'Stop',
  'WorktreeCreate',
  'WorktreeRemove',
]);

export const DEFAULT_HOOK_TIMEOUT_MS = 10_000;
export const MAX_HOOK_OUTPUT_BYTES = 256 * 1024;

/**
 * @typedef {{
 *   matcher?: string,
 *   command: string,
 *   timeoutMs?: number,
 * }} HookEntry
 *
 * @typedef {{
 *   command: string,
 *   exitCode: number | null,
 *   stdout: string,
 *   stderr: string,
 *   timedOut: boolean,
 *   cancelled: boolean,
 *   durationMs: number,
 * }} HookRunResult
 *
 * @typedef {{
 *   permission?: 'allow' | 'ask' | 'deny',
 *   reason?: string,
 *   block?: boolean,
 *   additionalContext?: string,
 *   stopTask?: boolean,
 *   stopReason?: string,
 *   worktreePath?: string,
 *   results: HookRunResult[],
 *   blockedByUntrustedConfig?: boolean,
 * }} HookDecision
 */

/**
 * Matches a hook matcher against a tool name (exact, wildcard `*`, or regex `/.../`).
 * @param {string | undefined} matcher
 * @param {string | undefined} toolName
 * @returns {boolean}
 */
export function matchesHookTarget(matcher, toolName) {
  if (!matcher || matcher === '*') return true;
  if (!toolName) return false;
  if (matcher.startsWith('/') && matcher.endsWith('/') && matcher.length > 2) {
    try {
      return new RegExp(matcher.slice(1, -1)).test(toolName);
    } catch {
      return false;
    }
  }
  return matcher === toolName;
}

/**
 * Executes configured hooks with WorkspaceTrust enforcement, ProcessBroker / runner support,
 * timeout & AbortSignal cancellation, output bounds, and CoreGate mandatory-ask protection.
 */
export class HookEngine {
  /**
   * @param {{
   *   hooksConfig?: Record<string, HookEntry[]>,
   *   projectRoot: string,
   *   trusted?: boolean,
   *   processBroker?: import('@perkilo/host-processes').ProcessBroker | null,
   *   hookRunner?: ((req: { command: string, inputJson: string, cwd: string, timeoutMs: number, signal?: AbortSignal }) => Promise<HookRunResult>) | null,
   *   onAuditEvent?: (ev: Record<string, unknown>) => void,
   * }} options
   */
  constructor(options) {
    this.hooksConfig = options.hooksConfig || {};
    this.projectRoot = options.projectRoot;
    this.trusted = Boolean(options.trusted);
    this.processBroker = options.processBroker ?? null;
    this.hookRunner = options.hookRunner ?? null;
    this.onAuditEvent = options.onAuditEvent ?? (() => {});
    /** @type {Array<Record<string, unknown>>} */
    this.journal = [];
  }

  /**
   * @param {boolean} trusted
   */
  setTrusted(trusted) {
    this.trusted = Boolean(trusted);
  }

  /**
   * @param {string} eventName
   * @returns {boolean}
   */
  has(eventName) {
    const entries = this.hooksConfig[eventName];
    return Array.isArray(entries) && entries.length > 0;
  }

  /**
   * Records a redacted hook audit event.
   * @param {Record<string, unknown>} event
   */
  recordAudit(event) {
    const sanitized = {
      ts: Date.now(),
      ...event,
      ...(typeof event.reason === 'string' ? { reason: redactSecrets(event.reason) } : {}),
      ...(typeof event.stdout === 'string' ? { stdout: redactSecrets(event.stdout).slice(0, 500) } : {}),
      ...(typeof event.stderr === 'string' ? { stderr: redactSecrets(event.stderr).slice(0, 500) } : {}),
    };
    this.journal.push(sanitized);
    if (this.journal.length > 500) {
      this.journal.shift();
    }
    this.onAuditEvent(sanitized);
  }

  /**
   * Runs all matching hooks for `eventName`.
   * Untrusted workspace configurations are refused without executing any shell command.
   *
   * @param {string} eventName
   * @param {Record<string, unknown>} payload
   * @param {{ toolName?: string, signal?: AbortSignal }} [opts]
   * @returns {Promise<HookDecision>}
   */
  async run(eventName, payload, opts = {}) {
    const entries = this.hooksConfig[eventName];
    if (!Array.isArray(entries) || entries.length === 0) {
      return { results: [] };
    }

    if (!this.trusted) {
      this.recordAudit({
        event: eventName,
        status: 'blocked_untrusted',
        reason: 'Workspace is not trusted; repository hooks were not executed.',
      });
      return {
        results: [],
        blockedByUntrustedConfig: true,
        reason: 'Workspace is not trusted; hooks disabled.',
      };
    }

    /** @type {HookRunResult[]} */
    const results = [];
    /** @type {HookDecision} */
    const decision = { results };
    const inputJson = JSON.stringify({
      ...payload,
      hook_event_name: eventName,
      cwd: this.projectRoot,
    });

    for (const entry of entries) {
      if (!matchesHookTarget(entry.matcher, opts.toolName)) {
        continue;
      }
      if (opts.signal?.aborted) {
        break;
      }

      const timeoutMs = Math.min(60_000, Math.max(200, entry.timeoutMs ?? DEFAULT_HOOK_TIMEOUT_MS));
      const started = Date.now();
      /** @type {HookRunResult} */
      let runRes;

      try {
        if (this.hookRunner) {
          runRes = await this.hookRunner({
            command: entry.command,
            inputJson,
            cwd: this.projectRoot,
            timeoutMs,
            signal: opts.signal,
          });
        } else if (this.processBroker) {
          const cmd = `printf %s ${JSON.stringify(inputJson)} | ${entry.command}`;
          const res = /** @type {any} */ (await this.processBroker.executeCommand({
            command: cmd,
            timeoutMs,
            signal: opts.signal,
          }));
          runRes = {
            command: entry.command,
            exitCode: res.exitCode ?? (res.timedOut ? null : 1),
            stdout: String(res.stdout || '').slice(0, MAX_HOOK_OUTPUT_BYTES),
            stderr: String(res.stderr || '').slice(0, MAX_HOOK_OUTPUT_BYTES),
            timedOut: Boolean(res.timedOut),
            cancelled: Boolean(res.cancelled),
            durationMs: Date.now() - started,
          };
        } else {
          throw new Error('No ProcessBroker or hookRunner configured for HookEngine');
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        runRes = {
          command: entry.command,
          exitCode: 1,
          stdout: '',
          stderr: msg,
          timedOut: /timed?out/i.test(msg),
          cancelled: Boolean(opts.signal?.aborted),
          durationMs: Date.now() - started,
        };
      }

      results.push(runRes);
      this.recordAudit({
        event: eventName,
        toolName: opts.toolName,
        exitCode: runRes.exitCode,
        timedOut: runRes.timedOut,
        cancelled: runRes.cancelled,
        durationMs: runRes.durationMs,
        stderr: runRes.stderr,
      });

      if (runRes.cancelled || runRes.timedOut) {
        continue;
      }

      // Exit code 2 = blocking error
      if (runRes.exitCode === 2) {
        decision.permission = 'deny';
        decision.block = true;
        decision.reason = redactSecrets(runRes.stderr.trim() || `Blocked by ${eventName} hook (exit 2)`);
        return decision;
      }

      // Exit code 0 = parse optional JSON decision
      if (runRes.exitCode === 0 && runRes.stdout.trim()) {
        try {
          const parsed = JSON.parse(runRes.stdout.trim());
          if (parsed && typeof parsed === 'object') {
            if (parsed.continue === false) {
              decision.stopTask = true;
              decision.stopReason = typeof parsed.stopReason === 'string'
                ? redactSecrets(parsed.stopReason)
                : 'Stopped by hook';
              return decision;
            }
            const specific = parsed.hookSpecificOutput && typeof parsed.hookSpecificOutput === 'object'
              ? parsed.hookSpecificOutput
              : parsed;
            const perm = specific.permissionDecision || parsed.decision;
            if (perm === 'allow' || perm === 'ask' || perm === 'deny') {
              decision.permission = perm;
            }
            if (typeof specific.permissionDecisionReason === 'string') {
              decision.reason = redactSecrets(specific.permissionDecisionReason);
            } else if (typeof parsed.reason === 'string') {
              decision.reason = redactSecrets(parsed.reason);
            }
            if (typeof specific.additionalContext === 'string') {
              decision.additionalContext = redactSecrets(specific.additionalContext);
            }
            if (typeof specific.worktreePath === 'string') {
              decision.worktreePath = specific.worktreePath;
            }
          }
        } catch {
          if (eventName === 'UserPromptSubmit' || eventName === 'SessionStart') {
            decision.additionalContext = redactSecrets(runRes.stdout.trim());
          }
        }
      }
    }

    return decision;
  }

  /**
   * Runs PreToolUse hooks and merges with CoreGate's `applyCoreGateHook` so that
   * mandatory `ask` verdicts (`protected-config:*`, `shell.unparseable`) can NEVER
   * be weakened into `allow` by a hook.
   *
   * @param {{
   *   baseVerdict: import('@perkilo/policy').GateVerdict,
   *   toolName: string,
   *   toolInput: Record<string, unknown>,
   *   sessionId: string,
   *   permissionMode: string,
   *   signal?: AbortSignal,
   * }} params
   */
  async evaluatePreToolUse(params) {
    if (params.baseVerdict.decision === 'deny' || !this.has('PreToolUse')) {
      return { verdict: params.baseVerdict, hookDecision: null };
    }
    const hookDecision = await this.run(
      'PreToolUse',
      {
        session_id: params.sessionId,
        permission_mode: params.permissionMode,
        tool_name: params.toolName,
        tool_input: params.toolInput,
      },
      { toolName: params.toolName, signal: params.signal }
    );
    const merged = applyCoreGateHook(params.baseVerdict, hookDecision);
    return { verdict: merged, hookDecision };
  }
}
