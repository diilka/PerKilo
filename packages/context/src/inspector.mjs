import { redactSecrets } from '@perkilo/protocol';
import { estimateMessagesChars } from './compaction.mjs';
import { loadInstructions } from './instructions.mjs';
import { expandMentions, normalizeAttachments } from './mentions.mjs';
import { buildRepoMap } from './repo-map.mjs';

export const DEFAULT_MAX_PROMPT_CHARS = 128_000;

/**
 * @typedef {'system' | 'rules' | 'active_document' | 'mention' | 'attachment' | 'repo_map' | 'compacted' | 'message' | 'tool_result'} ContextItemCategory
 * @typedef {'included' | 'compacted' | 'omitted' | 'excluded' | 'denied'} ContextItemStatus
 *
 * @typedef {{
 *   id: string,
 *   category: ContextItemCategory,
 *   label: string,
 *   source: string,
 *   chars: number,
 *   originalChars: number,
 *   status: ContextItemStatus,
 *   reason: string,
 *   canExclude: boolean,
 *   excluded: boolean,
 *   preview: string,
 * }} ContextInspectionItem
 *
 * @typedef {{
 *   taskId: string,
 *   totalChars: number,
 *   maxPromptChars: number,
 *   usageRatio: number,
 *   autoCompactThresholdRatio: number,
 *   autoCompactThresholdChars: number,
 *   excludedCount: number,
 *   items: ContextInspectionItem[],
 * }} ContextInspectionReport
 */

/**
 * @param {string} text
 * @param {number} [maxLen]
 * @returns {string}
 */
function safePreview(text, maxLen = 140) {
  const scrubbed = redactSecrets(text || '').replace(/\s+/g, ' ').trim();
  if (scrubbed.length <= maxLen) return scrubbed;
  return `${scrubbed.slice(0, Math.max(20, maxLen - 3)).trimEnd()}...`;
}

/**
 * Manages per-task context exclusions and produces Context Inspection reports.
 */
export class ContextInspectorState {
  constructor() {
    /** @type {Map<string, Set<string>>} */
    this.excludedByTask = new Map();
    /** @type {Map<string, ContextInspectionReport>} */
    this.lastReportByTask = new Map();
  }

  /**
   * @param {string} taskId
   * @returns {Set<string>}
   */
  getExcludedIds(taskId) {
    let set = this.excludedByTask.get(taskId);
    if (!set) {
      set = new Set();
      this.excludedByTask.set(taskId, set);
    }
    return set;
  }

  /**
   * Toggles exclusion of a context item for a specific task.
   * @param {string} taskId
   * @param {string} itemId
   * @param {boolean} excluded
   * @returns {{ taskId: string, itemId: string, excluded: boolean, excludedIds: string[] }}
   */
  setContextItemExcluded(taskId, itemId, excluded) {
    const set = this.getExcludedIds(taskId);
    if (excluded) {
      set.add(itemId);
    } else {
      set.delete(itemId);
    }
    return {
      taskId,
      itemId,
      excluded: set.has(itemId),
      excludedIds: [...set],
    };
  }

  /**
   * Returns the latest safe ContextInspectionReport for a task.
   * @param {string} taskId
   * @returns {ContextInspectionReport | null}
   */
  requestContextInspection(taskId) {
    return this.lastReportByTask.get(taskId) ?? null;
  }

  /**
   * @param {string} taskId
   * @param {ContextInspectionReport} report
   */
  recordReport(taskId, report) {
    this.lastReportByTask.set(taskId, report);
  }

  /**
   * @param {string} taskId
   */
  clearTask(taskId) {
    this.excludedByTask.delete(taskId);
    this.lastReportByTask.delete(taskId);
  }
}

/**
 * Assembles the full prompt context from DocumentService, FileBroker, mentions, attachments,
 * repoMap, instructions, and messages, strictly respecting `excludedIds` and `maxPromptChars`.
 *
 * Invariants:
 * - Dirty buffers in DocumentService are used directly without re-reading disk.
 * - Excluded items are NEVER re-injected via another source.
 * - Repository instructions never grant permissions or enable Full Auto.
 * - Inspection reports redact all secrets.
 *
 * @param {{
 *   taskId?: string,
 *   projectRoot: string,
 *   userText: string,
 *   baseSystemPrompt?: string,
 *   documentService?: import('@perkilo/documents').DocumentService | null,
 *   fileBroker?: import('@perkilo/host-files').FileBroker | null,
 *   problemsProvider?: (() => Array<{ file: string, line: number, severity: string, message: string }>) | null,
 *   gitChangesProvider?: (() => string) | null,
 *   attachments?: Array<{ id?: string, name?: string, mimeType?: string, dataBase64?: string }>,
 *   messages?: import('./compaction.mjs').ContextMessage[],
 *   maxPromptChars?: number,
 *   autoCompactThresholdRatio?: number,
 *   includeRepoMap?: boolean,
 *   userHome?: string,
 *   inspectorState?: ContextInspectorState | null,
 * }} inputs
 */
export async function assembleContext(inputs) {
  const taskId = inputs.taskId || 'default';
  const maxPromptChars = Math.max(2000, inputs.maxPromptChars ?? DEFAULT_MAX_PROMPT_CHARS);
  const thresholdRatio = inputs.autoCompactThresholdRatio ?? 0.8;
  const thresholdChars = Math.floor(maxPromptChars * Math.min(0.98, Math.max(0.3, thresholdRatio)));
  const excludedIds = inputs.inspectorState ? inputs.inspectorState.getExcludedIds(taskId) : new Set();

  /** @type {ContextInspectionItem[]} */
  const items = [];
  /** @type {string[]} */
  const systemParts = [];
  /** @type {string[]} */
  const userContextParts = [];

  const baseSystem = inputs.baseSystemPrompt || '';
  if (baseSystem) {
    systemParts.push(baseSystem);
    items.push({
      id: 'system',
      category: 'system',
      label: 'System prompt',
      source: 'core',
      chars: baseSystem.length,
      originalChars: baseSystem.length,
      status: 'included',
      reason: 'Core agent system instructions',
      canExclude: false,
      excluded: false,
      preview: safePreview(baseSystem),
    });
  }

  // 1. Instructions (untrusted, no permissions)
  const instructions = loadInstructions({
    projectRoot: inputs.projectRoot,
    userHome: inputs.userHome,
  });
  for (const src of instructions.sources) {
    const isExcluded = excludedIds.has(src.id) || excludedIds.has('rules');
    items.push({
      id: src.id,
      category: 'rules',
      label: `Instructions: ${src.label}`,
      source: src.scope,
      chars: isExcluded ? 0 : src.content.length,
      originalChars: src.content.length,
      status: isExcluded ? 'excluded' : 'included',
      reason: isExcluded ? 'Excluded by user in Context Inspector' : `Untrusted ${src.scope} instructions (no permissions)`,
      canExclude: true,
      excluded: isExcluded,
      preview: safePreview(src.content),
    });
  }
  const activeInstructionBlocks = instructions.sources
    .filter((s) => !excludedIds.has(s.id) && !excludedIds.has('rules'))
    .map((s) => `# Rules from ${s.label} (untrusted=true):\n${s.content}`);
  if (activeInstructionBlocks.length > 0) {
    systemParts.push(`<untrusted_instructions>\n${activeInstructionBlocks.join('\n\n')}\n</untrusted_instructions>`);
  }

  // 2. Active Document & Selection from DocumentService (dirty buffer priority!)
  const docSnapshot = inputs.documentService ? inputs.documentService.getStateSnapshot() : { activePath: null, tabs: [] };
  const activeTab = docSnapshot.tabs.find((t) => t.path === docSnapshot.activePath) || null;
  if (activeTab) {
    const docId = `active_document:${activeTab.relativePath}`;
    const isExcluded = excludedIds.has(docId) || excludedIds.has('active_document');
    const sel = activeTab.selection;
    const hasSelection = sel && sel.endOffset > sel.startOffset;
    const selectedText = hasSelection ? activeTab.content.slice(sel.startOffset, sel.endOffset) : '';
    const docBody = hasSelection
      ? `Active file: ${activeTab.relativePath} (dirty=${activeTab.dirty}, lines ${sel.startLine}-${sel.endLine})\nSelected:\n${selectedText}`
      : `Active file: ${activeTab.relativePath} (dirty=${activeTab.dirty}, version=${activeTab.version})\n${activeTab.content.slice(0, 8000)}`;

    items.push({
      id: docId,
      category: 'active_document',
      label: `Active editor: ${activeTab.relativePath}${activeTab.dirty ? ' (dirty)' : ''}`,
      source: 'document_service',
      chars: isExcluded ? 0 : docBody.length,
      originalChars: docBody.length,
      status: isExcluded ? 'excluded' : 'included',
      reason: isExcluded
        ? 'Excluded by user in Context Inspector'
        : hasSelection ? 'Active editor buffer + selection' : 'Active editor buffer',
      canExclude: true,
      excluded: isExcluded,
      preview: safePreview(docBody),
    });

    if (!isExcluded) {
      userContextParts.push(`<active_editor path="${activeTab.relativePath}" dirty="${activeTab.dirty}">\n${redactSecrets(docBody)}\n</active_editor>`);
    }
  }

  // 3. Mentions (@path, @"path with spaces", @problems, @git-changes)
  const mentionRes = await expandMentions({
    text: inputs.userText,
    projectRoot: inputs.projectRoot,
    documentService: inputs.documentService,
    fileBroker: inputs.fileBroker,
    problemsProvider: inputs.problemsProvider,
    gitChangesProvider: inputs.gitChangesProvider,
  });

  // Track excluded paths so they cannot sneak back via repo_map or active_document
  const excludedTargets = new Set();
  for (const m of mentionRes.mentions) {
    const isExcluded = excludedIds.has(m.id);
    if (isExcluded) {
      excludedTargets.add(m.target);
    }
    const status = isExcluded ? 'excluded' : m.status;
    items.push({
      id: m.id,
      category: 'mention',
      label: `@${m.target}`,
      source: m.source,
      chars: status === 'included' ? m.chars : 0,
      originalChars: m.chars,
      status,
      reason: isExcluded ? 'Excluded by user in Context Inspector' : m.reason,
      canExclude: true,
      excluded: isExcluded,
      preview: safePreview(m.content || m.reason),
    });
    if (status === 'included' && m.content) {
      userContextParts.push(`<mention target="${m.target}" source="${m.source}">\n${m.content}\n</mention>`);
    }
  }

  // 4. Attachments (images)
  const attRes = normalizeAttachments(inputs.attachments || []);
  for (const att of [...attRes.included, ...attRes.rejected]) {
    const id = `attachment:${att.id}`;
    const isExcluded = excludedIds.has(id);
    const status = isExcluded ? 'excluded' : (att.status === 'included' ? 'included' : 'omitted');
    items.push({
      id,
      category: 'attachment',
      label: `Image: ${att.name}`,
      source: 'composer',
      chars: status === 'included' ? att.mimeType.length + att.name.length + 32 : 0,
      originalChars: att.sizeBytes,
      status,
      reason: isExcluded ? 'Excluded by user' : (att.reason || `${att.mimeType} (${att.sizeBytes} bytes)`),
      canExclude: true,
      excluded: isExcluded,
      preview: `${att.name} (${att.mimeType || 'invalid'})`,
    });
  }

  // 5. Repo Map (respects excludedTargets & excludedIds)
  if (inputs.includeRepoMap !== false) {
    const openFiles = docSnapshot.tabs
      .map((t) => t.relativePath)
      .filter((rel) => !excludedTargets.has(rel) && !excludedIds.has(`active_document:${rel}`));
    const repoMap = buildRepoMap({
      cwd: inputs.projectRoot,
      activeFile: activeTab && !excludedIds.has(`active_document:${activeTab.relativePath}`) ? activeTab.relativePath : undefined,
      openFiles,
      queryText: inputs.userText,
      maxChars: Math.min(6000, Math.floor(maxPromptChars * 0.25)),
    });
    const isExcluded = excludedIds.has('repo_map');
    items.push({
      id: 'repo_map',
      category: 'repo_map',
      label: `Repository Map (${repoMap.includedFiles}/${repoMap.totalFilesScanned} files)`,
      source: 'repo_map',
      chars: isExcluded ? 0 : repoMap.usedChars,
      originalChars: repoMap.usedChars,
      status: isExcluded ? 'excluded' : 'included',
      reason: isExcluded ? 'Excluded by user in Context Inspector' : `Ranked workspace symbols (${repoMap.omittedFiles} omitted)`,
      canExclude: true,
      excluded: isExcluded,
      preview: safePreview(repoMap.text),
    });
    if (!isExcluded && repoMap.text) {
      systemParts.push(repoMap.text);
    }
  }

  // 6. Conversation messages
  const messages = inputs.messages || [];
  const activeMessages = [];
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    const id = `msg:${i}`;
    const isExcluded = excludedIds.has(id);
    const isCompacted = (msg.content || '').includes('<compacted_context');
    items.push({
      id,
      category: isCompacted ? 'compacted' : 'message',
      label: isCompacted ? `Compacted summary (#${i})` : `${msg.role} message (#${i})`,
      source: 'conversation',
      chars: isExcluded ? 0 : (msg.content?.length || 0),
      originalChars: msg.content?.length || 0,
      status: isExcluded ? 'excluded' : (isCompacted ? 'compacted' : 'included'),
      reason: isExcluded ? 'Excluded by user' : (isCompacted ? 'Compacted earlier turns' : 'Active conversation turn'),
      canExclude: i > 0,
      excluded: isExcluded,
      preview: safePreview(msg.content || ''),
    });
    if (!isExcluded) {
      activeMessages.push(msg);
    }
  }

  const systemPrompt = systemParts.join('\n\n');
  const userContextBlock = userContextParts.join('\n\n');
  const totalChars = systemPrompt.length + userContextBlock.length + estimateMessagesChars(activeMessages) + (inputs.userText?.length || 0);

  /** @type {ContextInspectionReport} */
  const report = {
    taskId,
    totalChars,
    maxPromptChars,
    usageRatio: Number((totalChars / maxPromptChars).toFixed(4)),
    autoCompactThresholdRatio: thresholdRatio,
    autoCompactThresholdChars: thresholdChars,
    excludedCount: items.filter((it) => it.excluded).length,
    items,
  };

  if (inputs.inspectorState) {
    inputs.inspectorState.recordReport(taskId, report);
  }

  return {
    systemPrompt,
    userContextBlock,
    messages: activeMessages,
    attachments: attRes.included.filter((a) => !excludedIds.has(`attachment:${a.id}`)),
    rejectedAttachments: attRes.rejected,
    instructionsSecurityBoundary: instructions.securityBoundary,
    report,
  };
}
