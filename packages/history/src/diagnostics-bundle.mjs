import * as os from 'node:os';
import { redactSecrets } from '@perkilo/protocol';

/**
 * Minimized, allowlisted diagnostic bundle (adapted from PerplexiCode-Kilo/src/core/diagnostics.ts).
 *
 * Security invariant:
 * - Strictly allowlisted fields only.
 * - NEVER includes credentials, cookies, session/CSRF tokens, HTTP headers, user prompts,
 *   assistant replies, file contents/diffs, source code, or terminal command strings/output.
 */

const EXCLUDED_CATEGORIES = [
  'credentials',
  'cookies',
  'csrf_tokens',
  'http_headers',
  'user_prompts',
  'assistant_replies',
  'source_code',
  'file_contents',
  'terminal_commands',
  'terminal_output',
];

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
function safeStr(value) {
  if (typeof value !== 'string') return undefined;
  return redactSecrets(value).slice(0, 160);
}

/**
 * Builds a strictly allowlisted, redacted diagnostic bundle.
 *
 * @param {{
 *   appVersion?: string,
 *   protocolVersion?: string,
 *   permissionMode?: string,
 *   protectSecrets?: boolean,
 *   stopOnFallback?: boolean,
 *   computeMode?: string,
 *   maxPromptChars?: number,
 *   ruleCounts?: { allow: number, ask: number, deny: number },
 *   hookEventCount?: number,
 *   accountCount?: number,
 *   activeAccountPlans?: string[],
 *   task?: { id: string, mode: string, state: string, requestCount?: number, routeLine?: string },
 *   stages?: Array<{ seq?: number, ts?: number, elapsedMs?: number, stage?: string, durationMs?: number, ok?: boolean, exitCode?: number | null, timedOut?: boolean, decision?: string, reason?: string, rule?: string, route?: string }>,
 * }} input
 */
export function buildDiagnosticBundle(input = {}) {
  const safeStages = Array.isArray(input.stages)
    ? input.stages.slice(-200).map((s, idx) => ({
        seq: typeof s.seq === 'number' ? s.seq : idx + 1,
        ts: typeof s.ts === 'number' ? s.ts : Date.now(),
        elapsedMs: typeof s.elapsedMs === 'number' ? s.elapsedMs : 0,
        stage: safeStr(s.stage) || 'unknown',
        ...(typeof s.durationMs === 'number' ? { durationMs: s.durationMs } : {}),
        ...(typeof s.ok === 'boolean' ? { ok: s.ok } : {}),
        ...(s.exitCode !== undefined ? { exitCode: s.exitCode } : {}),
        ...(typeof s.timedOut === 'boolean' ? { timedOut: s.timedOut } : {}),
        ...(s.decision ? { decision: safeStr(s.decision) } : {}),
        ...(s.reason ? { reason: safeStr(s.reason) } : {}),
        ...(s.rule ? { rule: safeStr(s.rule) } : {}),
        ...(s.route ? { route: safeStr(s.route) } : {}),
      }))
    : [];

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    redacted: true,
    excludedData: [...EXCLUDED_CATEGORIES],
    versions: {
      perkilo: safeStr(input.appVersion) || '0.1.0',
      protocol: safeStr(input.protocolVersion) || '1.0.0',
      node: process.version,
      platform: os.platform(),
      release: os.release(),
      arch: os.arch(),
    },
    settings: {
      permissionMode: safeStr(input.permissionMode) || 'default',
      protectSecrets: input.protectSecrets !== false,
      stopOnFallback: Boolean(input.stopOnFallback),
      computeMode: safeStr(input.computeMode) || 'auto',
      maxPromptChars: typeof input.maxPromptChars === 'number' ? input.maxPromptChars : 128_000,
      ruleCounts: {
        allow: input.ruleCounts?.allow ?? 0,
        ask: input.ruleCounts?.ask ?? 0,
        deny: input.ruleCounts?.deny ?? 0,
      },
      hookEventCount: input.hookEventCount ?? 0,
      accountCount: input.accountCount ?? 0,
      activeAccountPlans: Array.isArray(input.activeAccountPlans)
        ? input.activeAccountPlans.map((p) => safeStr(p) || 'unknown')
        : [],
    },
    ...(input.task
      ? {
          task: {
            id: safeStr(input.task.id) || 'unknown',
            mode: safeStr(input.task.mode) || 'code',
            state: safeStr(input.task.state) || 'idle',
            requestCount: input.task.requestCount ?? 0,
            ...(input.task.routeLine ? { routeLine: safeStr(input.task.routeLine) } : {}),
          },
        }
      : {}),
    stages: safeStages,
  };
}

/**
 * Serializes a diagnostic bundle to JSON and runs a final redaction pass.
 * @param {ReturnType<typeof buildDiagnosticBundle>} bundle
 * @returns {string}
 */
export function serializeDiagnosticBundle(bundle) {
  return redactSecrets(JSON.stringify(bundle, null, 2));
}
