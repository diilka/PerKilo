/**
 * Независимый Cross-Model Review перед завершением задачи (P-005.3).
 * Адаптация `src/core/crossReview.ts` (PerplexiCode-Kilo 4.5.2, MIT).
 *
 * Отличия desktop-версии:
 *  - не вызывает `git` напрямую из пакета (diff передаётся вызывающей стороной);
 *  - строгая обработка `AbortSignal` до и во время вызова провайдера (никаких скрытых платных вызовов);
 *  - ошибки провайдера не маскируются под тихое одобрение, а возвращают явный статус сбоя.
 */

/**
 * @typedef {'anthropic' | 'openai' | 'google' | 'xai' | 'moonshot' | 'deepseek' | 'zhipu' | 'perplexity' | 'other'} ModelFamily
 * @typedef {{ approved: boolean, summary: string, findings: string[] }} CrossReviewVerdict
 */

const CROSS_FAMILY_CANDIDATES = ['claude55sonnet', 'gpt6_1_sol', 'gemini38flash', 'grok47'];

/**
 * @param {string} modelId
 * @param {import('@perkilo/models-catalog').ModelCatalog} [catalog]
 * @returns {ModelFamily}
 */
export function inferModelFamily(modelId, catalog) {
  const id = (modelId || '').trim().toLowerCase();
  if (!id) return 'perplexity';

  if (id.includes('claude') || id.includes('sonnet') || id.includes('opus') || id.includes('haiku') || id.includes('fable')) {
    return 'anthropic';
  }
  if (id.includes('gpt') || id.includes('astra') || /(?:^|[_-])sol(?:$|[_-])/.test(id) || /^o[134](?:$|[-_])/.test(id)) {
    return 'openai';
  }
  if (id.includes('gemini') || id.includes('argon')) return 'google';
  if (id.includes('grok')) return 'xai';
  if (id.includes('kimi') || id.includes('moonshot')) return 'moonshot';
  if (id.includes('deepseek')) return 'deepseek';
  if (id.includes('glm')) return 'zhipu';

  const entry = catalog?.getModelById(modelId);
  const meta = `${entry?.provider || ''} ${entry?.category || ''}`.toLowerCase();
  if (meta.includes('anthropic')) return 'anthropic';
  if (meta.includes('openai')) return 'openai';
  if (meta.includes('google')) return 'google';
  if (meta.includes('xai')) return 'xai';
  if (meta.includes('moonshot')) return 'moonshot';
  if (meta.includes('deepseek')) return 'deepseek';
  if (meta.includes('zhipu')) return 'zhipu';

  if (id === 'turbo' || id === 'best' || id === 'default' || id.startsWith('sonar') || id.startsWith('pplx_')) {
    return 'perplexity';
  }
  return 'other';
}

/**
 * Выбирает модель-ревьювера из другого семейства, чем автор.
 * @param {string} authorModelId
 * @param {string} [preferredReviewerModelId]
 * @param {import('@perkilo/models-catalog').ModelCatalog} [catalog]
 */
export function selectCrossReviewModel(authorModelId, preferredReviewerModelId, catalog) {
  const authorFamily = inferModelFamily(authorModelId, catalog);
  const preferred = preferredReviewerModelId?.trim();
  if (preferred) {
    const preferredFamily = inferModelFamily(preferred, catalog);
    if (preferredFamily !== authorFamily || authorFamily === 'other') {
      return { reviewerModelId: preferred, authorFamily, reviewerFamily: preferredFamily };
    }
  }

  for (const candidate of CROSS_FAMILY_CANDIDATES) {
    const candidateFamily = inferModelFamily(candidate, catalog);
    if (candidateFamily !== authorFamily) {
      return { reviewerModelId: candidate, authorFamily, reviewerFamily: candidateFamily };
    }
  }

  return { reviewerModelId: 'gpt6_1_sol', authorFamily, reviewerFamily: /** @type {ModelFamily} */ ('openai') };
}

/**
 * @param {string} rawText
 * @returns {CrossReviewVerdict}
 */
export function parseCrossReviewVerdict(rawText) {
  const text = (rawText || '').trim();
  if (!text) {
    return { approved: true, summary: 'Empty review response (non-blocking).', findings: [] };
  }

  const unfenced = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
  if (unfenced.startsWith('{') && unfenced.endsWith('}')) {
    try {
      const parsed = JSON.parse(unfenced);
      const rawVerdict = String(parsed.verdict || '').toUpperCase().trim();
      const rawIssues = Array.isArray(parsed.issues) ? parsed.issues : Array.isArray(parsed.findings) ? parsed.findings : [];
      const findings = rawIssues.map((/** @type {unknown} */ x) => String(x).trim()).filter(Boolean);
      const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
        ? parsed.summary.trim()
        : findings[0] || 'Cross-model review completed.';
      if (['REQUEST_CHANGES', 'CHANGES_REQUESTED', 'REJECT', 'BLOCK'].includes(rawVerdict)) {
        return { approved: false, summary, findings: findings.length > 0 ? findings : [summary] };
      }
      if (['APPROVE', 'APPROVED', 'LGTM', 'PASS'].includes(rawVerdict)) {
        return { approved: true, summary, findings };
      }
    } catch {
      // fall through
    }
  }

  const requestChangesMatch = /VERDICT\s*:\s*(REQUEST_CHANGES|CHANGES_REQUESTED|REJECT|BLOCK)/i.test(text);
  const approveMatch = /VERDICT\s*:\s*(APPROVE|APPROVED|LGTM|PASS)/i.test(text);
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const findings = lines
    .filter((line) => /^[-*•]\s+/.test(line) || /^\d+[.)]\s+/.test(line))
    .map((line) => line.replace(/^(?:[-*•]|\d+[.)])\s+/, '').trim())
    .filter(Boolean);

  if (requestChangesMatch && !approveMatch) {
    const summaryLine = lines.find((l) => !/^VERDICT\s*:/i.test(l)) || 'Reviewer requested fixes before completion.';
    return { approved: false, summary: summaryLine, findings: findings.length > 0 ? findings : [summaryLine] };
  }

  if (approveMatch) {
    const summaryLine = lines.find((l) => !/^VERDICT\s*:/i.test(l)) || 'Cross-model review approved the changes.';
    return { approved: true, summary: summaryLine, findings };
  }

  return { approved: true, summary: lines[0] || 'Cross-model review completed with no blocking verdict.', findings };
}

/**
 * Запускает cross-model review с гарантией отсутствия скрытых вызовов при отмене.
 * @param {{
 *   provider: { complete: (req: any) => Promise<{ text: string, modelLabel?: string }> },
 *   authorModelId: string,
 *   preferredReviewerModelId?: string,
 *   catalog?: import('@perkilo/models-catalog').ModelCatalog,
 *   diff: string,
 *   verifySummary: string,
 *   completionSummary: string,
 *   signal?: AbortSignal
 * }} options
 */
export async function runCrossModelReview(options) {
  if (options.signal?.aborted) {
    return {
      status: /** @type {const} */ ('cancelled'),
      approved: false,
      summary: 'Cross-model review cancelled before start.',
      findings: [],
      authorModelId: options.authorModelId,
      authorFamily: inferModelFamily(options.authorModelId, options.catalog),
      reviewerModelId: '',
      reviewerFamily: /** @type {ModelFamily} */ ('other'),
    };
  }

  const { reviewerModelId, authorFamily, reviewerFamily } = selectCrossReviewModel(
    options.authorModelId,
    options.preferredReviewerModelId,
    options.catalog
  );

  const prompt = [
    'You are performing an independent pre-completion code review from a different model family than the author.',
    `Author model: ${options.authorModelId} (family: ${authorFamily})`,
    `Reviewer model: ${reviewerModelId} (family: ${reviewerFamily})`,
    '',
    'Inspect the diff and verification status below ONLY for concrete bugs, broken edge cases, security vulnerabilities, or unverified claims.',
    'Do NOT nitpick formatting, comments, or style.',
    '',
    'Reply in plain text starting on line 1 with EXACTLY one of:',
    'VERDICT: APPROVE',
    'VERDICT: REQUEST_CHANGES',
    '',
    'If REQUEST_CHANGES, list each concrete blocking defect as a `- file:line — issue and how to fix` bullet.',
    '',
    '=== Proposed completion summary ===',
    (options.completionSummary || '').slice(0, 4000),
    '',
    '=== Verification status ===',
    (options.verifySummary || '').slice(0, 4000) || 'No verification command output recorded.',
    '',
    '=== Diff ===',
    options.diff || '(no textual diff captured)',
  ].join('\n');

  try {
    const completion = await options.provider.complete({
      fullPrompt: prompt,
      baseModelId: reviewerModelId,
      thinking: false,
      webSearch: false,
      computeMode: 'search',
      signal: options.signal,
    });
    if (options.signal?.aborted) {
      return {
        status: /** @type {const} */ ('cancelled'),
        approved: false,
        summary: 'Cross-model review cancelled.',
        findings: [],
        authorModelId: options.authorModelId,
        authorFamily,
        reviewerModelId,
        reviewerFamily,
      };
    }
    const verdict = parseCrossReviewVerdict(completion.text);
    return {
      status: /** @type {const} */ ('completed'),
      ...verdict,
      authorModelId: options.authorModelId,
      authorFamily,
      reviewerModelId,
      reviewerFamily,
      reviewerLabel: completion.modelLabel,
    };
  } catch (err) {
    if (options.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return {
        status: /** @type {const} */ ('cancelled'),
        approved: false,
        summary: 'Cross-model review cancelled.',
        findings: [],
        authorModelId: options.authorModelId,
        authorFamily,
        reviewerModelId,
        reviewerFamily,
      };
    }
    return {
      status: /** @type {const} */ ('failed'),
      approved: false,
      summary: err instanceof Error ? err.message : 'Cross-model review failed.',
      findings: [],
      error: err instanceof Error ? err.message : String(err),
      authorModelId: options.authorModelId,
      authorFamily,
      reviewerModelId,
      reviewerFamily,
    };
  }
}
