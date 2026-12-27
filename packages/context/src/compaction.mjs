/**
 * Conversation compaction with tool-call / tool-result boundary preservation
 * and strict side-effect non-replay guarantees.
 *
 * Ported & adapted from PerplexiCode-Kilo/src/core/compaction.ts.
 */

export const COMPACT_INSTRUCTIONS = `You are compacting the transcript of a coding-agent session so the work can continue in a fresh context.
Write a dense, factual Markdown summary using these four structured headings:
## Modified files
- Every file created, modified, or deleted (exact workspace-relative paths and what changed).
## Verified hypotheses
- Files inspected, commands/tests executed, exit codes, and root causes confirmed or ruled out.
## Constraints
- User goal, explicit instructions, architectural constraints, denied actions, and safety boundaries.
## Todo status
- Completed items, in-progress step, and remaining items.

Do not invent anything. Do not call tools. Output only the summary.`;

/**
 * @typedef {{
 *   role: 'user' | 'assistant' | 'system',
 *   content: string,
 *   toolCallId?: string,
 *   toolResultFor?: string,
 *   hasToolCall?: boolean,
 *   isToolResult?: boolean,
 * }} ContextMessage
 *
 * @typedef {{
 *   id?: string,
 *   content: string,
 *   status: 'pending' | 'in_progress' | 'completed' | 'cancelled',
 * }} TodoItem
 */

/**
 * @param {readonly ContextMessage[]} messages
 * @returns {number}
 */
export function estimateMessagesChars(messages) {
  return messages.reduce((sum, message) => sum + (message.content?.length || 0) + 32, 0);
}

/**
 * Checks whether the upcoming prompt exceeds `maxPromptChars * thresholdRatio`.
 * @param {{
 *   systemChars: number,
 *   messages: readonly ContextMessage[],
 *   maxPromptChars: number,
 *   thresholdRatio: number,
 * }} params
 */
export function checkAutoCompactThreshold(params) {
  const ratio = Number.isFinite(params.thresholdRatio) ? params.thresholdRatio : 0.8;
  const estimatedChars = params.systemChars + estimateMessagesChars(params.messages);
  if (ratio <= 0 || params.maxPromptChars <= 0) {
    return {
      shouldCompact: false,
      estimatedChars,
      thresholdChars: params.maxPromptChars,
      thresholdRatio: ratio,
    };
  }
  const clampedRatio = Math.min(0.98, Math.max(0.3, ratio));
  const thresholdChars = Math.floor(params.maxPromptChars * clampedRatio);
  return {
    shouldCompact: estimatedChars >= thresholdChars,
    estimatedChars,
    thresholdChars,
    thresholdRatio: clampedRatio,
  };
}

/**
 * @param {ContextMessage} msg
 * @returns {boolean}
 */
function isToolResultMessage(msg) {
  if (!msg) return false;
  if (msg.isToolResult || msg.toolResultFor) return true;
  if (msg.role !== 'user') return false;
  return /\[[a-z_]+(?:\s+for\s+'[^']+')?\]\s*Result:/i.test(msg.content || '')
    || /<tool_result\b/i.test(msg.content || '');
}

/**
 * @param {ContextMessage} msg
 * @returns {boolean}
 */
function isToolCallMessage(msg) {
  if (!msg) return false;
  if (msg.hasToolCall || msg.toolCallId) return true;
  if (msg.role !== 'assistant') return false;
  return /<(read_file|write_to_file|apply_diff|search_and_replace|execute_command|search_files|list_files|attempt_completion|ask_followup_question|web_fetch|use_mcp_tool|new_task|switch_mode|update_todo_list)\b/.test(msg.content || '');
}

/**
 * Finds a safe split index in `messages` so that:
 * 1) At least `keepLast` tail messages remain verbatim.
 * 2) A `tool-call` (assistant) and its immediately following `tool-result` (user) are NEVER split apart.
 *
 * @param {readonly ContextMessage[]} messages
 * @param {number} keepLast
 * @returns {number}
 */
export function findSafeCompactionBoundary(messages, keepLast = 4) {
  if (messages.length <= keepLast + 1) {
    return 0;
  }
  let splitIdx = Math.max(1, messages.length - keepLast);

  // If the first kept message is a tool-result, pull the split back by 1 to keep its tool-call!
  while (splitIdx > 1 && isToolResultMessage(messages[splitIdx])) {
    splitIdx -= 1;
  }
  // Also if the message right before splitIdx is an unpaired tool-call followed by tool-result, keep pair together
  if (splitIdx > 1 && isToolCallMessage(messages[splitIdx - 1]) && isToolResultMessage(messages[splitIdx])) {
    splitIdx -= 1;
  }
  return splitIdx;
}

/**
 * @param {readonly ContextMessage[]} headMessages
 * @param {readonly TodoItem[]} [todos]
 */
function extractStructuredSections(headMessages, todos) {
  /** @type {string[]} */
  const modifiedFiles = [];
  const seenFiles = new Set();
  /** @type {string[]} */
  const verifiedHypotheses = [];
  /** @type {string[]} */
  const constraints = [];

  for (const msg of headMessages) {
    const content = msg.content || '';
    const fileMatches = content.matchAll(/(?:write_to_file|apply_diff|edited|created)\s+([^\s<>'"]+)/gi);
    for (const m of fileMatches) {
      if (!seenFiles.has(m[1])) {
        seenFiles.add(m[1]);
        modifiedFiles.push(`${m[1]}: modified`);
      }
    }
    if (/exitCode|exit code|Result:/i.test(content)) {
      const firstLine = content.replace(/\s+/g, ' ').trim().slice(0, 160);
      if (firstLine && verifiedHypotheses.length < 10) {
        verifiedHypotheses.push(firstLine);
      }
    }
    if (msg.role === 'user' && !isToolResultMessage(msg) && constraints.length < 6) {
      const firstLine = content.replace(/\s+/g, ' ').trim().slice(0, 160);
      if (firstLine) {
        constraints.push(firstLine);
      }
    }
  }

  const todoStatus = (todos || []).map((t) => `[${t.status}] ${t.content}`);

  return {
    modifiedFiles,
    verifiedHypotheses,
    constraints,
    todoStatus,
  };
}

/**
 * Compacts older conversation turns into a structured `<compacted_context>` block
 * while preserving tool-call/tool-result pairs in the recent tail.
 * Never grants permission to replay side-effecting commands.
 *
 * @param {{
 *   messages: readonly ContextMessage[],
 *   keepLast?: number,
 *   todos?: readonly TodoItem[],
 *   completeFn?: ((req: { system: string, prompt: string, signal?: AbortSignal }) => Promise<{ text: string } | string>) | null,
 *   signal?: AbortSignal,
 * }} params
 * @returns {Promise<{
 *   compacted: boolean,
 *   beforeChars: number,
 *   afterChars: number,
 *   compactedMessages: number,
 *   keptMessages: number,
 *   summary: string,
 *   messages: ContextMessage[],
 *   noReplaySideEffects: true,
 *   isSummaryNotFullLog: true,
 * }>}
 */
export async function compactConversation(params) {
  const { messages, keepLast = 4, todos, completeFn = null, signal } = params;
  const beforeChars = estimateMessagesChars(messages);
  const splitIdx = findSafeCompactionBoundary(messages, keepLast);

  if (splitIdx <= 1) {
    return {
      compacted: false,
      beforeChars,
      afterChars: beforeChars,
      compactedMessages: 0,
      keptMessages: messages.length,
      summary: '',
      messages: [...messages],
      noReplaySideEffects: true,
      isSummaryNotFullLog: true,
    };
  }

  // Keep message[0] (original task) if it's user prompt, compact [1..splitIdx) or [0..splitIdx)
  const head = messages.slice(0, splitIdx);
  const tail = messages.slice(splitIdx);
  const sections = extractStructuredSections(head, todos);

  let summary = [
    '## Modified files',
    ...(sections.modifiedFiles.length > 0 ? sections.modifiedFiles.map((x) => `- ${x}`) : ['- (none)']),
    '',
    '## Verified hypotheses',
    ...(sections.verifiedHypotheses.length > 0 ? sections.verifiedHypotheses.map((x) => `- ${x}`) : ['- (none)']),
    '',
    '## Constraints',
    ...(sections.constraints.length > 0 ? sections.constraints.map((x) => `- ${x}`) : ['- (none)']),
    '',
    '## Todo status',
    ...(sections.todoStatus.length > 0 ? sections.todoStatus.map((x) => `- ${x}`) : ['- (none)']),
  ].join('\n');

  if (completeFn && !signal?.aborted) {
    try {
      const transcript = head.map((m, i) => `[${i}:${m.role}] ${m.content}`).join('\n\n').slice(0, 32_000);
      const res = await completeFn({
        system: COMPACT_INSTRUCTIONS,
        prompt: transcript,
        signal,
      });
      const candidate = typeof res === 'string' ? res : res?.text;
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        summary = candidate.trim();
      }
    } catch {
      // Fallback to deterministic structured summary without failing compaction
    }
  }

  const compactedMessage = /** @type {ContextMessage} */ ({
    role: 'user',
    content: [
      '<compacted_context summary_only="true" replay_side_effects="forbidden">',
      'Note: This is a structured summary of earlier turns, NOT the full raw transcript.',
      'Do NOT re-run or replay earlier side-effecting commands unless explicitly confirmed by the user.',
      '',
      summary,
      '</compacted_context>',
    ].join('\n'),
  });

  const nextMessages = [compactedMessage, ...tail];
  const afterChars = estimateMessagesChars(nextMessages);

  return {
    compacted: true,
    beforeChars,
    afterChars,
    compactedMessages: head.length,
    keptMessages: tail.length,
    summary,
    messages: nextMessages,
    noReplaySideEffects: true,
    isSummaryNotFullLog: true,
  };
}
