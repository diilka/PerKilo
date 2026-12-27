import * as path from 'node:path';
import { ENV_TEMPLATE_RE, SECRET_PATTERNS } from './constants.mjs';
import {
  claudeToolName,
  fullAutoRefuses,
  isInsideWorkspace,
  isProtectedAgentConfigPath,
  parseRule,
  pathMatches,
  resolveRealPathSafe,
  resolveTarget,
  resolveWorkspacePath,
  ruleCoversTool,
  toolCategory,
} from './rules.mjs';
import {
  analyzeShellCommand,
  commandMatches,
  commandTouchesProtectedConfig,
  commandTouchesSecret,
  fullAutoCommandBlock,
  hasFileOutputRedirection,
  isCommandAutoApproved,
  shellCommandPositions,
  splitCommandChain,
} from './shell-parser.mjs';

/**
 * @typedef {'allow' | 'ask' | 'deny'} PermissionDecision
 * @typedef {'default' | 'acceptEdits' | 'plan' | 'bypassPermissions'} PermissionMode
 * @typedef {'code' | 'architect' | 'ask' | 'debug' | 'orchestrator' | 'review'} AgentMode
 * @typedef {{
 *   enabled: boolean,
 *   read: boolean,
 *   readOutsideWorkspace: boolean,
 *   write: boolean,
 *   execute: boolean,
 *   modeSwitch: boolean,
 *   subtasks: boolean,
 *   todo: boolean,
 *   retry: boolean,
 *   mcp: boolean,
 *   web: boolean,
 * }} AutoApproveSettings
 * @typedef {{
 *   allow: string[],
 *   ask: string[],
 *   deny: string[],
 *   mode: PermissionMode,
 *   protectSecrets: boolean,
 *   additionalDirectories?: string[],
 *   toolAllowList?: string[],
 *   home?: string,
 * }} PermissionConfig
 * @typedef {{
 *   decision?: PermissionDecision,
 *   reason?: string,
 *   source?: string,
 *   stopTask?: boolean,
 *   humanRule?: string,
 * }} GateVerdict
 * @typedef {{
 *   permission?: PermissionDecision,
 *   reason?: string,
 *   stopTask?: boolean,
 *   stopReason?: string,
 * }} PreToolHookResult
 * @typedef {{
 *   mode: AgentMode,
 *   permissionMode: PermissionMode,
 *   autoApprove: AutoApproveSettings,
 *   fullAuto: boolean,
 *   allow?: string[],
 *   ask?: string[],
 *   deny?: string[],
 *   allowedCommands?: string[],
 *   deniedCommands?: string[],
 *   extraAllow?: string[],
 *   extraDeny?: string[],
 *   protectSecrets?: boolean,
 *   additionalDirectories?: string[],
 *   toolAllowList?: string[],
 *   worktreeIsolation?: { worktreeRoot: string, mainRepoRoot?: string },
 *   home?: string,
 *   hookResult?: PreToolHookResult,
 * }} BrokerPolicyContext
 * @typedef {{
 *   decision: PermissionDecision,
 *   source: string,
 *   reason?: string,
 *   stopTask?: boolean,
 *   fullAutoRefused: boolean,
 *   mode: AgentMode,
 *   permissionMode: PermissionMode,
 *   fullAuto: boolean,
 *   target: import('./rules.mjs').ResolvedToolTarget,
 *   rawVerdict: GateVerdict,
 * }} BrokerPolicyDecision
 */

/**
 * @param {string[] | undefined} list
 * @param {import('./rules.mjs').GateToolCall} tool
 * @returns {boolean}
 */
function toolAllowed(list, tool) {
  const nativeName = tool.name;
  if (!list || toolCategory(nativeName) === 'meta') {
    return true;
  }
  return list.some((entry) => {
    const rule = parseRule(entry);
    return Boolean(rule && ruleCoversTool(rule.tool, nativeName, tool));
  });
}

/**
 * @param {import('./rules.mjs').PermissionRule} rule
 * @param {import('./rules.mjs').GateToolCall} tool
 * @param {import('./rules.mjs').ResolvedToolTarget} target
 * @param {string} cwd
 * @param {string | undefined} homeDir
 * @param {string} [segment]
 * @returns {boolean}
 */
function ruleMatches(rule, tool, target, cwd, homeDir, segment) {
  if (!ruleCoversTool(rule.tool, tool.name, tool)) {
    return false;
  }
  if (rule.specifier === undefined) {
    return true;
  }
  if (target.category === 'read' || target.category === 'edit') {
    return Boolean(
      target.absPath &&
        (pathMatches(rule.specifier, target.absPath, cwd, homeDir) ||
          (target.realPath && pathMatches(rule.specifier, target.realPath, cwd, homeDir)))
    );
  }
  if (target.category === 'bash') {
    const command = segment ?? target.command ?? '';
    return commandMatches(rule.specifier, command);
  }
  if (target.category === 'task') {
    return rule.specifier === target.subagent;
  }
  return false;
}

/**
 * Checks if a file tool stays within the isolated git worktree.
 * @param {import('./rules.mjs').GateToolCall} tool
 * @param {{ worktreeRoot: string, mainRepoRoot?: string }} isolation
 * @param {string} cwd
 * @param {string} [homeDir]
 * @returns {{ ok: boolean, reason?: string }}
 */
export function enforceWorktreeToolCall(tool, isolation, cwd, homeDir) {
  const category = toolCategory(tool.name);
  if (category === 'bash') {
    const rawCmdCwd = (tool.params.cwd || '').trim();
    if (!rawCmdCwd) {
      return { ok: true };
    }
    const absCwd = resolveWorkspacePath(cwd, rawCmdCwd, homeDir);
    const realCwd = resolveRealPathSafe(absCwd) || absCwd;
    const worktreeReal = resolveRealPathSafe(isolation.worktreeRoot) || path.resolve(isolation.worktreeRoot);
    if (!isInsideWorkspace(isolation.worktreeRoot, absCwd) || !isInsideWorkspace(worktreeReal, realCwd)) {
      return {
        ok: false,
        reason: `Worktree isolation blocks command cwd outside '${isolation.worktreeRoot}'.`,
      };
    }
    return { ok: true };
  }
  if (category !== 'read' && category !== 'edit') {
    return { ok: true };
  }
  const rawPath = (tool.params.path || '.').trim() || '.';
  const absPath = resolveWorkspacePath(cwd, rawPath, homeDir);
  const realPath = resolveRealPathSafe(absPath) || absPath;
  const worktreeReal = resolveRealPathSafe(isolation.worktreeRoot) || path.resolve(isolation.worktreeRoot);
  if (!isInsideWorkspace(isolation.worktreeRoot, absPath) || !isInsideWorkspace(worktreeReal, realPath)) {
    return {
      ok: false,
      reason: `Worktree isolation blocks access outside '${isolation.worktreeRoot}'.`,
    };
  }
  return { ok: true };
}

/**
 * Parity with `evaluatePermission` in `src/core/permissions.ts:635-763` for file, meta, task and MCP/web tools.
 * @param {PermissionConfig} config
 * @param {import('./rules.mjs').GateToolCall} tool
 * @param {string} cwd
 * @returns {GateVerdict}
 */
export function evaluatePermission(config, tool, cwd) {
  const target = resolveTarget(tool, cwd, config.additionalDirectories, config.home);
  /** @param {string[]} list @returns {import('./rules.mjs').PermissionRule[]} */
  const parse = (list) =>
    list.map(parseRule).filter(/** @returns {r is import('./rules.mjs').PermissionRule} */ (r) => Boolean(r));
  const deny = parse(config.deny || []);
  const ask = parse(config.ask || []);
  const allow = parse(config.allow || []);

  if (!toolAllowed(config.toolAllowList, tool)) {
    return {
      decision: 'deny',
      reason: `Tool '${claudeToolName(tool)}' is not in this agent's tool list (${(config.toolAllowList || []).join(', ')}).`,
      source: 'agent.tools',
    };
  }
  if (target.category === 'meta') {
    return {};
  }

  const shellAnalysis = target.category === 'bash' ? analyzeShellCommand(target.command || '') : undefined;
  const rawSegments = target.category === 'bash' ? splitCommandChain(target.command || '') : [];
  const denyCheckSegments =
    target.category === 'bash'
      ? Array.from(
          new Set(
            [
              ...(shellAnalysis?.segments || []),
              ...rawSegments,
              ...shellCommandPositions(target.command || ''),
              target.command || '',
            ].filter(Boolean)
          )
        )
      : [undefined];
  const segments = target.category === 'bash' ? shellAnalysis?.segments || [] : [undefined];

  // 1. Deny rules win.
  for (const rule of deny) {
    if (denyCheckSegments.some((segment) => ruleMatches(rule, tool, target, cwd, config.home, segment))) {
      return {
        decision: 'deny',
        reason: `Blocked by permission rule ${rule.raw}.`,
        source: `permissions.deny: ${rule.raw}`,
      };
    }
  }

  // 1b. Built-in secret protection.
  if (config.protectSecrets && (target.category === 'read' || target.category === 'edit') && target.absPath) {
    const absTargetPath = target.absPath;
    const realTargetPath = target.realPath;
    const explicitlyAllowed = allow.some(
      (rule) => rule.specifier !== undefined && ruleMatches(rule, tool, target, cwd, config.home)
    );
    const hit = SECRET_PATTERNS.find(
      (pattern) =>
        pathMatches(pattern, absTargetPath, cwd, config.home) ||
        (realTargetPath && pathMatches(pattern, realTargetPath, cwd, config.home))
    );
    const isTemplate = ENV_TEMPLATE_RE.test(absTargetPath);
    if (hit && !explicitlyAllowed && !isTemplate) {
      return {
        decision: 'deny',
        reason: `'${tool.params.path}' looks like a secret (${hit}). Secrets are protected; add an explicit allow rule to permit it.`,
        source: `secrets: ${hit}`,
      };
    }
  }

  // 2. Plan mode is read-only.
  if (config.mode === 'plan' && (target.category === 'edit' || target.category === 'bash')) {
    return {
      decision: 'deny',
      reason: 'Plan mode is read-only: do not edit files or run commands.',
      source: 'mode: plan',
    };
  }
  if (
    config.mode === 'plan' &&
    tool.name === 'use_mcp_tool' &&
    !allow.some((rule) => ruleMatches(rule, tool, target, cwd, config.home))
  ) {
    return {
      decision: 'deny',
      reason: `Plan mode: MCP tool ${claudeToolName(tool)} is not allowed unless a permission rule allows it explicitly.`,
      source: 'mode: plan',
    };
  }

  // 2b. Protected agent/MCP/hooks config files ALWAYS require interactive confirmation.
  if (target.category === 'edit' && target.absPath) {
    const protectedHit =
      isProtectedAgentConfigPath(target.absPath, cwd, config.home) ||
      (target.realPath ? isProtectedAgentConfigPath(target.realPath, cwd, config.home) : undefined);
    if (protectedHit) {
      return {
        decision: 'ask',
        reason: `Protected config (${protectedHit}) always requires explicit approval.`,
        source: `protected-config: ${protectedHit}`,
      };
    }
  }
  if (target.category === 'bash') {
    const protectedCmdHit = commandTouchesProtectedConfig(target.command || '');
    if (protectedCmdHit) {
      return {
        decision: 'ask',
        reason: `The command touches a protected config (${protectedCmdHit}) and requires explicit approval.`,
        source: `protected-config: ${protectedCmdHit}`,
      };
    }
    if (!shellAnalysis || !shellAnalysis.valid) {
      const askRule = ask.find((rule) =>
        denyCheckSegments.some((segment) => ruleMatches(rule, tool, target, cwd, config.home, segment))
      );
      const secret = config.protectSecrets ? commandTouchesSecret(target.command || '') : undefined;
      return {
        decision: 'ask',
        reason: shellAnalysis?.reason || 'Unparseable shell syntax requires manual approval.',
        source: 'shell.unparseable',
        humanRule: askRule ? `permissions.ask: ${askRule.raw}` : secret ? 'secrets: command' : undefined,
      };
    }
  }

  // 3. Ask rules.
  for (const rule of ask) {
    if (denyCheckSegments.some((segment) => ruleMatches(rule, tool, target, cwd, config.home, segment))) {
      return {
        decision: 'ask',
        reason: `Permission rule ${rule.raw} requires approval.`,
        source: `permissions.ask: ${rule.raw}`,
      };
    }
  }

  // Secrets mentioned in shell commands are never auto-approved.
  if (config.protectSecrets && target.category === 'bash') {
    const secret = commandTouchesSecret(target.command || '');
    if (
      secret &&
      !allow.some(
        (rule) =>
          rule.specifier !== undefined &&
          segments.length > 0 &&
          segments.every((segment) => ruleMatches(rule, tool, target, cwd, config.home, segment))
      )
    ) {
      return {
        decision: 'ask',
        reason: `The command references '${secret}', which looks like a secret.`,
        source: 'secrets: command',
      };
    }
  }

  // 4. Allow rules.
  const wildcardBashAllowed = allow.some(
    (rule) => rule.tool === 'Bash' && (!rule.specifier || rule.specifier.trim() === '*')
  );
  const redirectionBlocked =
    target.category === 'bash' && !wildcardBashAllowed && hasFileOutputRedirection(target.command || '');
  const allowed =
    target.category === 'bash'
      ? !redirectionBlocked &&
        segments.length > 0 &&
        segments.every((segment) => allow.some((rule) => ruleMatches(rule, tool, target, cwd, config.home, segment)))
      : allow.some((rule) => ruleMatches(rule, tool, target, cwd, config.home));
  if (allowed) {
    const matchedAllow = allow.find((rule) => ruleMatches(rule, tool, target, cwd, config.home, segments[0]));
    if (target.category === 'bash' && !target.insideWorkspace && !wildcardBashAllowed) {
      return {
        decision: 'ask',
        reason: 'Commands with a working directory outside the workspace require approval.',
        source: 'workspace',
      };
    }
    if (target.category === 'edit' && !target.insideWorkspace && !matchedAllow?.specifier) {
      return {
        decision: 'ask',
        reason: 'Edits outside the workspace always need approval unless a path rule allows them.',
        source: 'workspace',
      };
    }
    return {
      decision: 'allow',
      source: `permissions.allow: ${matchedAllow?.raw || 'rules'}`,
    };
  }

  // 5. Permission modes.
  if (config.mode === 'bypassPermissions') {
    return { decision: 'allow', source: 'mode: bypassPermissions' };
  }
  if (target.category === 'bash' && !target.insideWorkspace) {
    return {
      decision: 'ask',
      reason: 'Command working directory resolves outside the workspace.',
      source: 'workspace',
    };
  }
  if (config.mode === 'acceptEdits' && target.category === 'edit' && target.insideWorkspace) {
    return { decision: 'allow', source: 'mode: acceptEdits' };
  }
  if ((target.category === 'read' || target.category === 'edit') && !target.insideWorkspace) {
    return {
      decision: 'ask',
      reason: 'The path resolves outside the workspace.',
      source: 'workspace',
    };
  }

  return {};
}

/**
 * Applies CoreGate PreToolUse hook semantics on top of evaluatePermission verdict.
 * A hook cannot override `deny` or convert mandatory `ask` (`protected-config:` / `shell.unparseable`) into `allow`.
 * @param {GateVerdict} verdict
 * @param {PreToolHookResult | undefined} hookResult
 * @returns {GateVerdict}
 */
export function applyCoreGateHook(verdict, hookResult) {
  if (verdict.decision === 'deny' || !hookResult) {
    return verdict;
  }
  if (hookResult.stopTask) {
    return {
      decision: 'deny',
      reason: hookResult.stopReason || 'Stopped by PreToolUse hook.',
      source: 'hook: continue=false',
      stopTask: true,
    };
  }
  const mandatoryAsk =
    verdict.decision === 'ask' &&
    Boolean(verdict.source?.startsWith('protected-config:') || verdict.source === 'shell.unparseable');
  if (hookResult.permission) {
    if (mandatoryAsk && hookResult.permission === 'allow') {
      return verdict;
    }
    return {
      decision: hookResult.permission,
      reason: hookResult.reason || verdict.reason,
      source: 'hook: PreToolUse',
    };
  }
  return verdict;
}

/**
 * Evaluates full broker policy: CoreGate (worktree + evaluatePermission + PreToolUse hook)
 * + legacy autoApprove (only on `no opinion`) + Full Auto (never waits for human, refuses protected/ask/secret).
 * @param {BrokerPolicyContext} policyContext
 * @param {import('./rules.mjs').GateToolCall} tool
 * @param {string} cwd
 * @returns {BrokerPolicyDecision}
 */
export function evaluateBrokerPolicy(policyContext, tool, cwd) {
  const target = resolveTarget(tool, cwd, policyContext.additionalDirectories, policyContext.home);

  if (policyContext.worktreeIsolation) {
    const iso = enforceWorktreeToolCall(tool, policyContext.worktreeIsolation, cwd, policyContext.home);
    if (!iso.ok) {
      return {
        decision: 'deny',
        source: 'worktree.isolation',
        reason: iso.reason,
        fullAutoRefused: false,
        mode: policyContext.mode,
        permissionMode: policyContext.permissionMode,
        fullAuto: Boolean(policyContext.fullAuto),
        target,
        rawVerdict: { decision: 'deny', source: 'worktree.isolation', reason: iso.reason },
      };
    }
  }

  let verdict = evaluatePermission(
    {
      allow: [...(policyContext.allow || []), ...(policyContext.extraAllow || [])],
      ask: policyContext.ask || [],
      deny: [...(policyContext.deny || []), ...(policyContext.extraDeny || [])],
      mode: policyContext.permissionMode,
      protectSecrets: policyContext.protectSecrets ?? true,
      additionalDirectories: policyContext.additionalDirectories,
      toolAllowList: policyContext.toolAllowList,
      home: policyContext.home,
    },
    tool,
    cwd
  );

  verdict = applyCoreGateHook(verdict, policyContext.hookResult);

  // Explicit deny is always final.
  if (verdict.decision === 'deny') {
    return {
      decision: 'deny',
      source: verdict.source || 'permissions.deny',
      reason: verdict.reason,
      stopTask: verdict.stopTask,
      fullAutoRefused: false,
      mode: policyContext.mode,
      permissionMode: policyContext.permissionMode,
      fullAuto: Boolean(policyContext.fullAuto),
      target,
      rawVerdict: verdict,
    };
  }

  // Full Auto never waits for human confirmation.
  if (policyContext.fullAuto) {
    if (target.category === 'bash') {
      const cmd = target.command || '';
      const allowedCmds = policyContext.allowedCommands || [];
      const deniedCmds = policyContext.deniedCommands || [];
      const ruleSource = verdict.humanRule || verdict.source;
      const block =
        !target.insideWorkspace
          ? {
              rule: 'workspace.outside',
              reason: 'Command working directory resolves outside the workspace.',
            }
          : verdict.decision === 'ask' && fullAutoRefuses(ruleSource)
            ? {
                rule: ruleSource || 'fullAuto.refused',
                reason: verdict.humanRule
                  ? 'The command hits a rule that needs a person to approve.'
                  : verdict.reason || 'This rule needs a person to approve.',
              }
            : fullAutoCommandBlock(cmd, allowedCmds, deniedCmds);
      if (block) {
        return {
          decision: 'deny',
          source: block.rule,
          reason: `[Full Auto] Not done: ${block.reason} (rule: ${block.rule}).`,
          fullAutoRefused: true,
          mode: policyContext.mode,
          permissionMode: policyContext.permissionMode,
          fullAuto: true,
          target,
          rawVerdict: verdict,
        };
      }
      return {
        decision: 'allow',
        source: verdict.decision === 'allow' ? verdict.source || 'fullAuto' : 'fullAuto',
        fullAutoRefused: false,
        mode: policyContext.mode,
        permissionMode: policyContext.permissionMode,
        fullAuto: true,
        target,
        rawVerdict: verdict,
      };
    }

    if (verdict.decision === 'ask') {
      const ruleSource = verdict.humanRule || verdict.source;
      const outsideEdit = target.category === 'edit' && !target.insideWorkspace;
      if (fullAutoRefuses(ruleSource) || outsideEdit) {
        const refusedRule = fullAutoRefuses(ruleSource) ? ruleSource : 'workspace.outside';
        const reason = verdict.reason || 'Action requires human confirmation and is refused in Full Auto.';
        return {
          decision: 'deny',
          source: refusedRule || 'fullAuto.refused',
          reason: `[Full Auto] Not done: ${reason} (rule: ${refusedRule}).`,
          fullAutoRefused: true,
          mode: policyContext.mode,
          permissionMode: policyContext.permissionMode,
          fullAuto: true,
          target,
          rawVerdict: verdict,
        };
      }
      // Non-refused ask (e.g. reading outside workspace without deny/secrets) proceeds in Full Auto.
      return {
        decision: 'allow',
        source: 'fullAuto',
        fullAutoRefused: false,
        mode: policyContext.mode,
        permissionMode: policyContext.permissionMode,
        fullAuto: true,
        target,
        rawVerdict: verdict,
      };
    }

    return {
      decision: 'allow',
      source: verdict.source || 'fullAuto',
      fullAutoRefused: false,
      mode: policyContext.mode,
      permissionMode: policyContext.permissionMode,
      fullAuto: true,
      target,
      rawVerdict: verdict,
    };
  }

  // Interactive / non-Full-Auto mode: honor explicit allow/ask.
  if (verdict.decision === 'allow' || verdict.decision === 'ask') {
    return {
      decision: verdict.decision,
      source: verdict.source || 'policy',
      reason: verdict.reason,
      fullAutoRefused: false,
      mode: policyContext.mode,
      permissionMode: policyContext.permissionMode,
      fullAuto: false,
      target,
      rawVerdict: verdict,
    };
  }

  // No opinion -> legacy autoApprove settings decide.
  if (target.category === 'meta') {
    return {
      decision: 'allow',
      source: 'meta',
      fullAutoRefused: false,
      mode: policyContext.mode,
      permissionMode: policyContext.permissionMode,
      fullAuto: false,
      target,
      rawVerdict: verdict,
    };
  }

  const aa = policyContext.autoApprove;
  if (aa && aa.enabled) {
    if (target.category === 'read') {
      const ok = target.insideWorkspace ? aa.read : aa.read && aa.readOutsideWorkspace;
      if (ok) {
        return {
          decision: 'allow',
          source: target.insideWorkspace ? 'autoApprove.read' : 'autoApprove.readOutsideWorkspace',
          fullAutoRefused: false,
          mode: policyContext.mode,
          permissionMode: policyContext.permissionMode,
          fullAuto: false,
          target,
          rawVerdict: verdict,
        };
      }
    }
    if (target.category === 'edit') {
      const ok = aa.write && (target.insideWorkspace || aa.readOutsideWorkspace);
      if (ok) {
        return {
          decision: 'allow',
          source: 'autoApprove.write',
          fullAutoRefused: false,
          mode: policyContext.mode,
          permissionMode: policyContext.permissionMode,
          fullAuto: false,
          target,
          rawVerdict: verdict,
        };
      }
    }
    if (target.category === 'bash' && aa.execute) {
      const cmd = target.command || '';
      const allowedCmds = policyContext.allowedCommands || [];
      const deniedCmds = policyContext.deniedCommands || [];
      if (isCommandAutoApproved(cmd, allowedCmds, deniedCmds)) {
        return {
          decision: 'allow',
          source: 'autoApprove.execute',
          fullAutoRefused: false,
          mode: policyContext.mode,
          permissionMode: policyContext.permissionMode,
          fullAuto: false,
          target,
          rawVerdict: verdict,
        };
      }
    }
  }

  return {
    decision: 'ask',
    source: 'manual',
    reason: 'Manual confirmation required.',
    fullAutoRefused: false,
    mode: policyContext.mode,
    permissionMode: policyContext.permissionMode,
    fullAuto: false,
    target,
    rawVerdict: verdict,
  };
}
