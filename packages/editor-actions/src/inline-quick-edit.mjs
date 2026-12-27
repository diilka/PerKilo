import { formatLineDiff } from '@perkilo/host-files';
import { resolveActionModelSelection } from '@perkilo/models-routing';

/**
 * Builds focused inline-selection transformation prompt (`src/agent/inlineQuickEdit.ts`).
 * @param {{
 *   filePath: string,
 *   languageId: string,
 *   instruction: string,
 *   selectedText: string,
 *   prefixContext: string,
 *   suffixContext: string,
 * }} input
 * @returns {string}
 */
export function buildQuickEditPrompt(input) {
  return [
    'You are performing an inline editor quick-edit (Cmd/Ctrl+I).',
    `File: ${input.filePath} (${input.languageId || 'plaintext'})`,
    '',
    'Instruction from user:',
    input.instruction.trim(),
    '',
    'Surrounding context BEFORE selection (read-only, DO NOT repeat in output):',
    '<<<PREFIX_CONTEXT',
    input.prefixContext,
    'PREFIX_CONTEXT>>>',
    '',
    'Selected code to replace:',
    '<<<SELECTED_CODE',
    input.selectedText,
    'SELECTED_CODE>>>',
    '',
    'Surrounding context AFTER selection (read-only, DO NOT repeat in output):',
    '<<<SUFFIX_CONTEXT',
    input.suffixContext,
    'SUFFIX_CONTEXT>>>',
    '',
    'Output ONLY the replacement code for <<<SELECTED_CODE ... SELECTED_CODE>>> inside a single fenced code block.',
    'Do not include explanations, prose, or the surrounding prefix/suffix lines.',
  ].join('\n');
}

/**
 * Extracts live replacement code from a partial or completed model response,
 * stripping `<think>` blocks and markdown code fences cleanly as chunks stream in.
 *
 * @param {string} rawStreamedText
 * @param {string} [originalIndent]
 * @returns {string}
 */
export function extractStreamingQuickEditCode(rawStreamedText, originalIndent = '') {
  let cleaned = (rawStreamedText || '')
    .replace(/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi, '')
    .replace(/<think(?:ing)?>[\s\S]*$/gi, '');

  const trimmedStart = cleaned.trimStart();
  const fenceOpen = /^```[^\r\n]*\r?\n/.exec(trimmedStart);
  if (fenceOpen) {
    let body = trimmedStart.slice(fenceOpen[0].length);
    const fenceCloseIdx = body.lastIndexOf('\n```');
    if (fenceCloseIdx !== -1 && body.slice(fenceCloseIdx + 4).trim() === '') {
      body = body.slice(0, fenceCloseIdx).replace(/\r$/, '');
    } else if (body.endsWith('```')) {
      body = body.slice(0, -3).replace(/\r?\n$/, '');
    }
    return body;
  }

  cleaned = cleaned.replace(/^```[^\r\n]*$/m, '').trim();
  if (!cleaned && originalIndent) {
    return '';
  }
  return cleaned;
}

/**
 * Pure stateful streaming diff assembler for `Cmd+I` quick-edit.
 */
export class QuickEditStreamAssembler {
  /**
   * @param {string} fullDocumentText
   * @param {number} selectionStartOffset
   * @param {number} selectionEndOffset
   */
  constructor(fullDocumentText, selectionStartOffset, selectionEndOffset) {
    this.fullDocumentText = fullDocumentText;
    this.selectionStartOffset = selectionStartOffset;
    this.selectionEndOffset = selectionEndOffset;
    this.latestRaw = '';
  }

  get _selectedOriginal() {
    return this.fullDocumentText.slice(this.selectionStartOffset, this.selectionEndOffset);
  }

  /**
   * @param {string} accumulatedModelText
   */
  update(accumulatedModelText) {
    this.latestRaw = accumulatedModelText;
    const rawReplacement = extractStreamingQuickEditCode(accumulatedModelText);
    const replacementCode = this.fullDocumentText.includes('\r\n')
      ? rawReplacement.replace(/\r?\n/g, '\r\n')
      : rawReplacement;
    const before = this.fullDocumentText.slice(0, this.selectionStartOffset);
    const after = this.fullDocumentText.slice(this.selectionEndOffset);
    const previewFullDocument = `${before}${replacementCode}${after}`;

    const diffText = formatLineDiff(this._selectedOriginal, replacementCode, 3);
    const diffLines = diffText ? diffText.split('\n') : [];
    let added = 0;
    let removed = 0;
    for (const line of diffLines) {
      if (line.startsWith('+') && !line.startsWith('+++')) {
        added += 1;
      } else if (line.startsWith('-') && !line.startsWith('---')) {
        removed += 1;
      }
    }

    return {
      replacementCode,
      previewFullDocument,
      unifiedPreviewLines: diffLines,
      added,
      removed,
    };
  }

  finalize() {
    return this.update(this.latestRaw);
  }
}

/**
 * Coordinates inline Quick Edit (`Cmd+I`) over DocumentService with version binding,
 * model routing (STEP-015), streaming diff preview, cancellation, and safe apply.
 */
export class QuickEditCoordinator {
  /**
   * @param {{
   *   documentService: import('@perkilo/documents').DocumentService,
   *   completeStream: (req: {
   *     fullPrompt: string,
   *     baseModelId: string,
   *     thinking: boolean,
   *     webSearch: boolean | null,
   *     computeMode?: string,
   *     signal: AbortSignal,
   *     onText: (accumulated: string) => void,
   *   }) => Promise<{ text: string }>,
   *   getModelContext: () => {
   *     modelSelection: Record<string, unknown>,
   *     modelRouting: Record<string, unknown>,
   *   },
   *   onEvent?: (ev: Record<string, unknown>) => void,
   * }} options
   */
  constructor(options) {
    this.documentService = options.documentService;
    this.completeStream = options.completeStream;
    this.getModelContext = options.getModelContext;
    this.onEvent = options.onEvent;
    /** @type {{
     *   id: string,
     *   path: string,
     *   expectedVersion: number,
     *   selectionStartOffset: number,
     *   selectionEndOffset: number,
     *   controller: AbortController,
     *   status: 'streaming' | 'ready' | 'cancelled' | 'applied' | 'error',
     *   snapshot: ReturnType<QuickEditStreamAssembler['update']> | null,
     *   route: Record<string, unknown>,
     * } | null} */
    this.activeSession = null;
    this.seq = 0;
  }

  /**
   * Starts a streaming Quick Edit on the active or specified document.
   * @param {{
   *   path?: string,
   *   instruction: string,
   *   selectionStartOffset?: number,
   *   selectionEndOffset?: number,
   * }} request
   */
  async start(request) {
    this.cancel('superseded');

    const tab = request.path
      ? this.documentService.getTab(request.path)
      : this.documentService.getActiveTab();
    if (!tab) {
      return { ok: false, error: { code: 'ERR_NO_ACTIVE_DOCUMENT', message: 'No open document for Quick Edit.' } };
    }
    const instruction = typeof request.instruction === 'string' ? request.instruction.trim() : '';
    if (!instruction) {
      return { ok: false, error: { code: 'ERR_INVALID_INSTRUCTION', message: 'Quick Edit instruction is required.' } };
    }

    const startOffset = Number.isFinite(request.selectionStartOffset)
      ? Math.max(0, Math.min(Number(request.selectionStartOffset), tab.content.length))
      : tab.selection.startOffset;
    const endOffset = Number.isFinite(request.selectionEndOffset)
      ? Math.max(startOffset, Math.min(Number(request.selectionEndOffset), tab.content.length))
      : tab.selection.endOffset;

    const { modelSelection, modelRouting } = this.getModelContext();
    const resolvedRoute = resolveActionModelSelection({
      role: 'quickEdit',
      baseSelection: /** @type {any} */ (modelSelection),
      routing: /** @type {any} */ (modelRouting),
    });

    const controller = new AbortController();
    this.seq += 1;
    const id = `qe-${this.seq}`;
    /** @type {{
     *   id: string,
     *   path: string,
     *   expectedVersion: number,
     *   selectionStartOffset: number,
     *   selectionEndOffset: number,
     *   controller: AbortController,
     *   status: 'streaming' | 'ready' | 'cancelled' | 'applied' | 'error',
     *   snapshot: ReturnType<QuickEditStreamAssembler['update']> | null,
     *   route: Record<string, unknown>,
     * }} */
    const session = {
      id,
      path: tab.path,
      expectedVersion: tab.version,
      selectionStartOffset: startOffset,
      selectionEndOffset: endOffset,
      controller,
      status: 'streaming',
      snapshot: null,
      route: resolvedRoute,
    };
    this.activeSession = session;

    const prefixStart = Math.max(0, startOffset - 2000);
    const suffixEnd = Math.min(tab.content.length, endOffset + 2000);
    const prompt = buildQuickEditPrompt({
      filePath: tab.relativePath || tab.path,
      languageId: tab.languageId,
      instruction,
      selectedText: tab.content.slice(startOffset, endOffset),
      prefixContext: tab.content.slice(prefixStart, startOffset),
      suffixContext: tab.content.slice(endOffset, suffixEnd),
    });

    const assembler = new QuickEditStreamAssembler(tab.content, startOffset, endOffset);

    try {
      const completion = await this.completeStream({
        fullPrompt: prompt,
        baseModelId: resolvedRoute.selection.baseModelId,
        thinking: Boolean(resolvedRoute.selection.thinking),
        webSearch: false,
        computeMode: resolvedRoute.selection.computeMode ?? undefined,
        signal: controller.signal,
        onText: (accumulated) => {
          if (this.activeSession?.id !== id || controller.signal.aborted) return;
          const currentTab = this.documentService.getTab(tab.path);
          if (!currentTab || currentTab.version !== session.expectedVersion) {
            controller.abort();
            return;
          }
          const snap = assembler.update(accumulated);
          session.snapshot = snap;
          this.onEvent?.({
            type: 'quickEdit.preview',
            id,
            path: tab.path,
            expectedVersion: session.expectedVersion,
            ...snap,
          });
        },
      });

      if (this.activeSession?.id !== id || controller.signal.aborted) {
        return { ok: false, cancelled: true, id };
      }

      const currentTab = this.documentService.getTab(tab.path);
      if (!currentTab || currentTab.version !== session.expectedVersion) {
        session.status = 'cancelled';
        return {
          ok: false,
          stale: true,
          id,
          error: { code: 'ERR_STALE_DOCUMENT', message: 'Document changed while Quick Edit was streaming.' },
        };
      }

      const finalSnap = assembler.update(completion.text);
      session.snapshot = finalSnap;
      session.status = 'ready';
      this.onEvent?.({
        type: 'quickEdit.ready',
        id,
        path: tab.path,
        expectedVersion: session.expectedVersion,
        modelUsed: resolvedRoute.selection.baseModelId,
        ...finalSnap,
      });

      return {
        ok: true,
        id,
        path: tab.path,
        expectedVersion: session.expectedVersion,
        modelUsed: resolvedRoute.selection.baseModelId,
        snapshot: finalSnap,
      };
    } catch (err) {
      if (controller.signal.aborted || session.status === 'cancelled') {
        return { ok: false, cancelled: true, id };
      }
      session.status = 'error';
      const message = err instanceof Error ? err.message : String(err);
      this.onEvent?.({ type: 'quickEdit.error', id, path: tab.path, message });
      return { ok: false, id, error: { code: 'ERR_QUICK_EDIT_FAILED', message } };
    }
  }

  /**
   * Applies the active Quick Edit preview to DocumentService only if document & version still match.
   * @param {string} [sessionId]
   */
  accept(sessionId) {
    const session = this.activeSession;
    if (!session || (sessionId && session.id !== sessionId)) {
      return { ok: false, error: { code: 'ERR_NO_QUICK_EDIT', message: 'No active Quick Edit session.' } };
    }
    if (session.status !== 'ready' || !session.snapshot) {
      return { ok: false, error: { code: 'ERR_QUICK_EDIT_NOT_READY', message: 'Quick Edit is not ready to apply.' } };
    }

    const currentTab = this.documentService.getTab(session.path);
    if (!currentTab || currentTab.version !== session.expectedVersion) {
      this.activeSession = null;
      return {
        ok: false,
        error: {
          code: 'ERR_STALE_DOCUMENT',
          message: 'Document version changed before Quick Edit could be applied.',
        },
      };
    }

    const endCursor = session.selectionStartOffset + session.snapshot.replacementCode.length;
    const res = this.documentService.updateBuffer({
      path: session.path,
      content: session.snapshot.previewFullDocument,
      expectedVersion: session.expectedVersion,
      selection: { startOffset: session.selectionStartOffset, endOffset: endCursor },
    });

    if (!res.ok) {
      return res;
    }

    session.status = 'applied';
    this.activeSession = null;
    this.onEvent?.({ type: 'quickEdit.applied', id: session.id, path: session.path, tab: res.tab });
    return { ok: true, tab: res.tab };
  }

  /**
   * Cancels/rejects the active Quick Edit without modifying the document.
   * @param {string} [reason]
   */
  cancel(reason = 'user_cancelled') {
    if (!this.activeSession) return { ok: true, cancelled: false };
    const session = this.activeSession;
    session.status = 'cancelled';
    session.controller.abort();
    this.activeSession = null;
    this.onEvent?.({ type: 'quickEdit.cancelled', id: session.id, path: session.path, reason });
    return { ok: true, cancelled: true, id: session.id };
  }
}
