/**
 * Online skill search across ClawHub, skills.sh, and GitHub fallback.
 * Ported from PerplexiCode-Kilo (src/core/skillSources.ts)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */
import { createSafeSkillFetch, getJson } from './http-fetch.mjs';
import { DEFAULT_SKILL_API_BASES, SKILL_REGISTRIES } from './sources.mjs';

/**
 * @typedef {import('./sources.mjs').SkillRegistry} SkillRegistry
 * @typedef {import('./sources.mjs').SkillApiBases} SkillApiBases
 * @typedef {import('./http-fetch.mjs').SkillHttpFetch} SkillHttpFetch
 *
 * @typedef {{
 *   registry: SkillRegistry,
 *   name: string,
 *   install: string,
 *   description?: string,
 *   owner?: string,
 *   installs?: number,
 *   suspicious?: boolean,
 *   url: string,
 * }} SkillSearchResult
 *
 * @typedef {{
 *   results: SkillSearchResult[],
 *   errors: Array<{ registry: SkillRegistry, message: string }>,
 * }} SkillSearchResponse
 */

const QUERY_STOP_WORDS = new Set([
  'a', 'an', 'the', 'for', 'with', 'and', 'or', 'to', 'in', 'of', 'on', 'by', 'from', 'how', 'use', 'using', 'skill', 'skills', 'agent', 'guide', 'best', 'practices',
]);

/**
 * @param {string} rawQuery
 * @returns {string[]}
 */
function deriveFallbackQueries(rawQuery) {
  const tokens = rawQuery
    .toLowerCase()
    .replace(/[^a-z0-9._+-]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((token) => token.length >= 2 && !QUERY_STOP_WORDS.has(token));
  /** @type {string[]} */
  const candidates = [];
  if (tokens.length > 2) {
    candidates.push(tokens.slice(0, 2).join(' '));
  }
  if (tokens.length >= 2) {
    candidates.push(tokens[0]);
  }
  const normalizedRaw = rawQuery.trim().toLowerCase();
  return [...new Set(candidates)].filter((entry) => entry.length >= 2 && entry !== normalizedRaw);
}

/**
 * @param {string} q
 * @param {SkillRegistry[]} registries
 * @param {number} limit
 * @param {SkillHttpFetch} fetcher
 * @param {SkillApiBases} bases
 * @param {AbortSignal} [signal]
 * @returns {Promise<{ lists: SkillSearchResult[][], errors: SkillSearchResponse['errors'] }>}
 */
async function queryRegistriesOnce(q, registries, limit, fetcher, bases, signal) {
  /** @type {SkillSearchResponse['errors']} */
  const errors = [];
  const lists = await Promise.all(registries.map(async (registry) => {
    try {
      if (registry === 'clawhub') {
        /** @type {{ results?: Array<Record<string, any>> }} */
        const data = await getJson(
          fetcher,
          `${bases.clawhub}/api/v1/search?q=${encodeURIComponent(q)}&limit=${limit}`,
          'ClawHub search',
          signal,
        );
        return (data.results || []).map((item) => {
          const slug = String(item.slug || item.native?.skill?.slug || '');
          const owner = String(item.ownerHandle || item.owner?.handle || item.native?.ownerHandle || item.native?.owner?.handle || '');
          if (!slug) return undefined;
          const ref = item.install?.reference ? String(item.install.reference) : '';
          const install = item.install?.kind === 'skills-sh' && ref.startsWith('skills-sh:')
            ? ref
            : owner ? `clawhub:${owner}/${slug}` : `clawhub:${slug}`;
          const canonical = item.canonicalUrl
            ? new URL(String(item.canonicalUrl), bases.clawhub).toString()
            : `${bases.clawhub}/${owner}/skills/${slug}`;
          /** @type {SkillSearchResult} */
          const entry = {
            registry,
            name: slug,
            install,
            description: String(item.summary || item.description || item.native?.skill?.summary || '').slice(0, 300) || undefined,
            owner: owner || undefined,
            installs: typeof item.downloads === 'number' ? item.downloads : undefined,
            suspicious: Boolean(item.native?.skill?.isSuspicious),
            url: item.install?.sourceUrl || canonical,
          };
          return entry;
        }).filter((/** @type {SkillSearchResult | undefined} */ entry) => Boolean(entry));
      }
      /** @type {{ skills?: Array<Record<string, any>> }} */
      const data = await getJson(
        fetcher,
        `${bases.skillsSh}/api/search?q=${encodeURIComponent(q)}&limit=${limit}`,
        'skills.sh search',
        signal,
      );
      return (data.skills || []).map((item) => {
        const repo = String(item.source || '');
        const skillId = String(item.skillId || item.name || '');
        if (!/^[^/\s]+\/[^/\s]+$/.test(repo) || !skillId) return undefined;
        /** @type {SkillSearchResult} */
        const entry = {
          registry,
          name: String(item.name || skillId),
          install: `skills-sh:${repo}/${skillId}`,
          owner: repo.split('/')[0],
          installs: typeof item.installs === 'number' ? item.installs : undefined,
          url: `${bases.skillsSh}/${repo}/${skillId}`,
        };
        return entry;
      }).filter((/** @type {SkillSearchResult | undefined} */ entry) => Boolean(entry));
    } catch (error) {
      errors.push({ registry, message: error instanceof Error ? error.message : String(error) });
      return [];
    }
  }));
  return { lists: /** @type {SkillSearchResult[][]} */ (lists), errors };
}

/**
 * @param {SkillSearchResult[][]} lists
 * @param {number} limit
 * @returns {SkillSearchResult[]}
 */
function mergeSearchLists(lists, limit) {
  const seen = new Set();
  /** @type {SkillSearchResult[]} */
  const results = [];
  for (let i = 0; results.length < limit && lists.some((list) => i < list.length); i += 1) {
    for (const list of lists) {
      const item = list[i];
      if (!item || seen.has(item.install.toLowerCase())) continue;
      seen.add(item.install.toLowerCase());
      results.push(item);
      if (results.length >= limit) break;
    }
  }
  return results;
}

/**
 * Searches configured skill registries for matching skills.
 * @param {string} query
 * @param {{
 *   fetch?: SkillHttpFetch,
 *   registries?: SkillRegistry[],
 *   limit?: number,
 *   bases?: Partial<SkillApiBases>,
 *   signal?: AbortSignal,
 * }} [options]
 * @returns {Promise<SkillSearchResponse>}
 */
export async function searchSkills(query, options = {}) {
  const q = String(query || '').trim();
  if (q.length < 2) throw new Error('Search query must have at least 2 characters.');
  if (options.signal?.aborted) throw new Error('Aborted');
  const fetcher = options.fetch || createSafeSkillFetch({ signal: options.signal });
  const bases = { ...DEFAULT_SKILL_API_BASES, ...(options.bases || {}) };
  const limit = Math.max(1, Math.min(options.limit || 10, 50));
  const registries = (options.registries && options.registries.length ? options.registries : SKILL_REGISTRIES)
    .filter((entry) => SKILL_REGISTRIES.includes(entry));

  const primary = await queryRegistriesOnce(q, registries, limit, fetcher, bases, options.signal);
  const errors = [...primary.errors];
  let results = mergeSearchLists(primary.lists, limit);

  if (results.length === 0 && !options.signal?.aborted) {
    const healthyRegistries = registries.filter((reg) => !errors.some((err) => err.registry === reg));
    if (healthyRegistries.length > 0) {
      for (const fallbackQ of deriveFallbackQueries(q)) {
        if (options.signal?.aborted) throw new Error('Aborted');
        const retry = await queryRegistriesOnce(fallbackQ, healthyRegistries, limit, fetcher, bases, options.signal);
        const merged = mergeSearchLists(retry.lists, limit);
        if (merged.length > 0) {
          results = merged;
          break;
        }
      }
    }
  }

  if (results.length === 0 && !options.signal?.aborted) {
    try {
      const ghQuery = `${q} SKILL.md`;
      /** @type {{ items?: Array<Record<string, any>> }} */
      const ghData = await getJson(
        fetcher,
        `${bases.githubApi}/search/repositories?q=${encodeURIComponent(ghQuery)}&sort=stars&per_page=${Math.min(limit, 5)}`,
        'GitHub skill search',
        options.signal,
      );
      const ghResults = (ghData.items || []).map((item) => {
        const fullName = String(item.full_name || '');
        if (!/^[^/\s]+\/[^/\s]+$/.test(fullName)) return undefined;
        /** @type {SkillSearchResult} */
        const entry = {
          registry: registries[0] || 'skills-sh',
          name: String(item.name || fullName.split('/')[1]),
          install: `git:${fullName}`,
          description: item.description ? String(item.description).slice(0, 300) : undefined,
          owner: fullName.split('/')[0],
          installs: typeof item.stargazers_count === 'number' ? item.stargazers_count : undefined,
          url: String(item.html_url || `https://github.com/${fullName}`),
        };
        return entry;
      }).filter((/** @type {SkillSearchResult | undefined} */ entry) => Boolean(entry));
      if (ghResults.length > 0) {
        results = /** @type {SkillSearchResult[]} */ (ghResults).slice(0, limit);
      }
    } catch {
      // GitHub search is strictly best-effort; ignore rate limits or offline mocks.
    }
  }

  return { results, errors };
}
