/**
 * Enhances a user prompt via an isolated provider call with independent cancellation
 * and safe fallback to the original text on error or abort.
 *
 * @param {{
 *   text: string,
 *   mode?: string,
 *   projectRoot?: string,
 *   completeFn: (req: { system: string, prompt: string, signal?: AbortSignal }) => Promise<{ text: string } | string>,
 *   signal?: AbortSignal,
 * }} params
 * @returns {Promise<{
 *   ok: boolean,
 *   enhanced: boolean,
 *   text: string,
 *   originalText: string,
 *   cancelled?: boolean,
 *   error?: string,
 * }>}
 */
export async function enhancePrompt(params) {
  const originalText = typeof params.text === 'string' ? params.text : '';
  const trimmed = originalText.trim();
  if (!trimmed) {
    return {
      ok: false,
      enhanced: false,
      text: originalText,
      originalText,
      error: 'Prompt is empty',
    };
  }

  if (params.signal?.aborted) {
    return {
      ok: false,
      enhanced: false,
      text: originalText,
      originalText,
      cancelled: true,
      error: 'Enhance prompt cancelled',
    };
  }

  const system = [
    'You are a prompt refinement assistant for a coding agent.',
    'Rewrite the user request to be clearer, concrete, and well-structured while preserving exact intent, file paths, @mentions, and constraints.',
    'Do not execute tools, do not invent requirements, and return ONLY the improved prompt text.',
  ].join(' ');

  const prompt = [
    params.mode ? `Current mode: ${params.mode}` : '',
    params.projectRoot ? `Workspace: ${params.projectRoot}` : '',
    `Original prompt:\n${originalText}`,
  ].filter(Boolean).join('\n\n');

  try {
    const res = await params.completeFn({
      system,
      prompt,
      signal: params.signal,
    });
    if (params.signal?.aborted) {
      return {
        ok: false,
        enhanced: false,
        text: originalText,
        originalText,
        cancelled: true,
        error: 'Enhance prompt cancelled',
      };
    }
    const candidate = typeof res === 'string' ? res : res?.text;
    const cleaned = typeof candidate === 'string' ? candidate.trim() : '';
    if (!cleaned) {
      return {
        ok: false,
        enhanced: false,
        text: originalText,
        originalText,
        error: 'Provider returned an empty enhanced prompt',
      };
    }
    return {
      ok: true,
      enhanced: true,
      text: cleaned,
      originalText,
    };
  } catch (err) {
    const isAbort = params.signal?.aborted || (err instanceof Error && err.name === 'AbortError');
    return {
      ok: false,
      enhanced: false,
      text: originalText,
      originalText,
      cancelled: Boolean(isAbort),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
