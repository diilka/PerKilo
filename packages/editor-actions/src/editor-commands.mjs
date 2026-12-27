import { spawnShellProcess } from '@perkilo/host-processes';
import { resolveActionModelSelection } from '@perkilo/models-routing';

/**
 * Formats an `@/rel/path (lines X-Y)` fenced block and action prompt matching
 * `PerplexiCode-Kilo/src/agent/controller.ts:1540-1567`.
 *
 * @param {{
 *   kind: 'explainCode' | 'fixCode' | 'improveCode' | 'askAboutSelection' | 'askAboutFile' | 'addToContext',
 *   tab: NonNullable<ReturnType<import('@perkilo/documents').DocumentService['getActiveTab']>>,
 *   diagnostics?: Array<{ line?: number, message?: string, severity?: string }>,
 * }} input
 * @returns {{
 *   kind: string,
 *   target: 'composer' | 'task',
 *   mode: 'ask' | 'code',
 *   text: string,
 *   path: string,
 *   version: number,
 * }}
 */
export function buildEditorActionPayload(input) {
  const { kind, tab, diagnostics = [] } = input;
  const hasSelection = tab.selection.startOffset < tab.selection.endOffset;
  const useFullFile = kind === 'askAboutFile' || !hasSelection;

  const startOffset = useFullFile ? 0 : tab.selection.startOffset;
  const endOffset = useFullFile ? tab.content.length : tab.selection.endOffset;
  const startLine = useFullFile ? 1 : tab.selection.startLine;
  const endLine = useFullFile
    ? Math.max(1, tab.content.split('\n').length)
    : tab.selection.endLine;

  const code = tab.content.slice(startOffset, endOffset).replace(/\r\n/g, '\n');
  const rel = tab.relativePath || tab.path;
  const lineRange = `${startLine}-${endLine}`;
  const block = `@/${rel} (lines ${lineRange}):\n\`\`\`${tab.languageId}\n${code}\n\`\`\``;
  const codeOnlyFence = `\`\`\`${tab.languageId}\n${code}\n\`\`\``;

  if (kind === 'addToContext' || kind === 'askAboutSelection' || kind === 'askAboutFile') {
    const prefix =
      kind === 'askAboutSelection'
        ? `Вопрос по выделенному фрагменту ${rel}:${lineRange}:\n`
        : kind === 'askAboutFile'
          ? `Вопрос по файлу ${rel}:\n`
          : '';
    return {
      kind,
      target: 'composer',
      mode: 'ask',
      text: `${prefix}${block}`,
      path: tab.path,
      version: tab.version,
    };
  }

  const relevantDiags = diagnostics
    .filter((d) => {
      const ln = Number(d.line || 0);
      return ln === 0 || (ln >= startLine && ln <= endLine);
    })
    .map((d) => `- Line ${d.line ?? '?'}: ${d.message ?? ''}`)
    .join('\n');

  if (kind === 'explainCode') {
    return {
      kind,
      target: 'task',
      mode: 'ask',
      text: `Explain the following code from file path ${rel}:${lineRange}\n\n${codeOnlyFence}\n\nPlease provide a clear and concise explanation of what this code does, including its purpose, key components and any important patterns.`,
      path: tab.path,
      version: tab.version,
    };
  }

  if (kind === 'fixCode') {
    return {
      kind,
      target: 'task',
      mode: 'code',
      text: `Fix any issues in the following code from file path ${rel}:${lineRange}\n${relevantDiags ? `\nCurrent problems detected:\n${relevantDiags}\n` : ''}\n${codeOnlyFence}\n\nPlease address all detected problems and explain the fix.`,
      path: tab.path,
      version: tab.version,
    };
  }

  return {
    kind: 'improveCode',
    target: 'task',
    mode: 'code',
    text: `Improve the following code from file path ${rel}:${lineRange}\n\n${codeOnlyFence}\n\nSuggest improvements for readability, performance, best practices and error handling, then apply them.`,
    path: tab.path,
    version: tab.version,
  };
}

/**
 * Generates a Conventional Commits message from `git diff --cached` (or unstaged fallback)
 * WITHOUT ever executing `git commit` or `git push` (P-011.4).
 *
 * @param {{
 *   canonicalProjectRoot: string,
 *   runGitDiff?: (args: string[], cwd: string, signal?: AbortSignal) => Promise<{ exitCode: number | null, stdout: string, stderr: string }>,
 *   completePrompt?: (req: { fullPrompt: string, baseModelId: string, thinking: boolean, webSearch: boolean, signal?: AbortSignal }) => Promise<{ text: string }>,
 *   modelSelection?: Record<string, unknown>,
 *   modelRouting?: Record<string, unknown>,
 *   signal?: AbortSignal,
 * }} options
 * @returns {Promise<{
 *   ok: boolean,
 *   scope?: 'staged' | 'unstaged',
 *   message?: string,
 *   modelUsed?: string,
 *   reason?: string,
 *   error?: string,
 * }>}
 */
export async function generateCommitMessage(options) {
  const cwd = options.canonicalProjectRoot;
  const runGit =
    options.runGitDiff ??
    (async (args, targetCwd, signal) => {
      const cmd = `git ${args.join(' ')}`;
      const handle = spawnShellProcess(cmd, targetCwd, {
        timeoutMs: 10_000,
        signal,
      });
      const res = await handle.promise;
      return {
        exitCode: res.exitCode,
        stdout: res.output,
        stderr: res.exitCode === 0 ? '' : res.output,
      };
    });

  let scope = /** @type {'staged' | 'unstaged'} */ ('staged');
  let diffRes;
  try {
    diffRes = await runGit(['--no-pager', 'diff', '--cached', '--no-color'], cwd, options.signal);
  } catch (err) {
    return {
      ok: false,
      reason: 'git_unavailable',
      error: err instanceof Error ? err.message : 'Git is not available.',
    };
  }

  if (diffRes.exitCode !== 0 && /not a git repository|command not found|ENOENT/i.test(diffRes.stderr)) {
    return {
      ok: false,
      reason: /not a git repository/i.test(diffRes.stderr) ? 'not_a_git_repo' : 'git_unavailable',
      error: diffRes.stderr.trim() || 'Git repository not found.',
    };
  }

  let diffText = diffRes.stdout || '';
  if (!diffText.trim()) {
    const unstagedRes = await runGit(['--no-pager', 'diff', '--no-color'], cwd, options.signal);
    if (unstagedRes.exitCode === 0 && unstagedRes.stdout.trim()) {
      diffText = unstagedRes.stdout;
      scope = 'unstaged';
    }
  }

  if (!diffText.trim()) {
    return {
      ok: false,
      reason: 'no_changes',
      error: 'No staged or unstaged changes to describe.',
    };
  }

  const truncatedDiff = diffText.length > 30_000 ? `${diffText.slice(0, 30_000)}\n... [truncated]` : diffText;
  const prompt = [
    `Write a git commit message in Conventional Commits format for the following ${scope} changes.`,
    'Reply with ONLY the commit message (a subject line up to 72 characters, a blank line, then a short bullet list body if useful).',
    'No code fences, no explanations.',
    '',
    truncatedDiff,
  ].join('\n');

  const route = resolveActionModelSelection({
    role: 'code',
    baseSelection: /** @type {any} */ (options.modelSelection || { baseModelId: 'turbo', thinking: false, webSearch: null }),
    routing: /** @type {any} */ (options.modelRouting || { enabled: false, roles: {} }),
  });

  if (options.completePrompt) {
    const completion = await options.completePrompt({
      fullPrompt: prompt,
      baseModelId: route.selection.baseModelId,
      thinking: false,
      webSearch: false,
      signal: options.signal,
    });
    const cleaned = completion.text.replace(/^```[a-z]*\n?|```$/gi, '').trim();
    return {
      ok: true,
      scope,
      message: cleaned,
      modelUsed: route.selection.baseModelId,
    };
  }

  // Deterministic offline summary when no remote provider is attached
  const changedFiles = Array.from(diffText.matchAll(/^diff --git a\/.+ b\/(.+)$/gm)).map((m) => m[1]);
  const summaryTarget =
    changedFiles.length === 1
      ? changedFiles[0]
      : `${changedFiles.length || 1} files`;
  const fallbackMsg = `chore: update ${summaryTarget}\n\n- ${scope} changes across ${changedFiles.slice(0, 5).join(', ') || 'workspace'}`;
  return {
    ok: true,
    scope,
    message: fallbackMsg,
    modelUsed: route.selection.baseModelId,
  };
}
