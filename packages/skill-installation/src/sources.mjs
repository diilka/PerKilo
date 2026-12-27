/**
 * Skill source parsing and path confinement.
 * Ported from PerplexiCode-Kilo (src/core/skillSources.ts)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * @typedef {'clawhub' | 'skills-sh' | 'github' | 'url' | 'local'} SkillSourceKind
 * @typedef {'clawhub' | 'skills-sh'} SkillRegistry
 * @typedef {{
 *   kind: SkillSourceKind,
 *   spec: string,
 *   owner?: string,
 *   repo?: string,
 *   path?: string,
 *   slug?: string,
 *   ref?: string,
 *   url?: string,
 *   localPath?: string,
 * }} SkillSourceSpec
 * @typedef {{
 *   clawhub: string,
 *   skillsSh: string,
 *   githubApi: string,
 *   githubRaw: string,
 * }} SkillApiBases
 */

/** @type {SkillRegistry[]} */
export const SKILL_REGISTRIES = ['clawhub', 'skills-sh'];

/** @type {SkillApiBases} */
export const DEFAULT_SKILL_API_BASES = {
  clawhub: 'https://clawhub.ai',
  skillsSh: 'https://skills.sh',
  githubApi: 'https://api.github.com',
  githubRaw: 'https://raw.githubusercontent.com',
};

const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const OWNER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;

/**
 * @param {string} value
 * @returns {string}
 */
export function cleanRepoPath(value) {
  const parts = value.split('/').filter(Boolean);
  if (parts.some((part) => part === '..' || part === '.')) {
    throw new Error(`Invalid path "${value}" in skill source.`);
  }
  return parts.join('/');
}

/**
 * @param {string} rest
 * @param {string} raw
 * @returns {SkillSourceSpec}
 */
function parseGithubRest(rest, raw) {
  /** @type {string | undefined} */
  let ref;
  const at = rest.lastIndexOf('@');
  if (at > 0) {
    ref = rest.slice(at + 1).trim();
    rest = rest.slice(0, at);
  }
  const parts = rest.split('/').filter(Boolean);
  if (parts.length < 2 || !OWNER_RE.test(parts[0]) || !OWNER_RE.test(parts[1].replace(/\.git$/, ''))) {
    throw new Error(`Expected git:owner/repo[/path][@ref], got "${raw}".`);
  }
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/, '');
  let sub = cleanRepoPath(parts.slice(2).join('/'));
  if (/(^|\/)SKILL\.md$/i.test(sub)) sub = sub.replace(/\/?SKILL\.md$/i, '');
  if (ref !== undefined && !/^[A-Za-z0-9._/-]{1,200}$/.test(ref)) {
    throw new Error(`Invalid git ref "${ref}".`);
  }
  return {
    kind: 'github',
    owner,
    repo,
    path: sub || undefined,
    ref: ref || undefined,
    spec: `git:${owner}/${repo}${sub ? `/${sub}` : ''}${ref ? `@${ref}` : ''}`,
  };
}

/**
 * Parses a source string typed by the user, the agent, or stored in the lock file.
 * Rejects insecure `http://` URLs and unknown source formats.
 *
 * @param {string} input
 * @param {string} [cwd]
 * @param {string} [home]
 * @returns {SkillSourceSpec}
 */
export function parseSkillSource(input, cwd, home = os.homedir()) {
  const raw = (input || '').trim();
  if (!raw) throw new Error('Skill source is empty.');
  /** @type {RegExpMatchArray | null} */
  let match;

  if ((match = raw.match(/^(?:clawhub:)@?([^/\s]+)\/([^/\s]+)$/i)) || (match = raw.match(/^@([^/\s]+)\/([^/\s]+)$/))) {
    const [, owner, slug] = match;
    if (!OWNER_RE.test(owner) || !SLUG_RE.test(slug)) throw new Error(`Invalid ClawHub reference "${raw}".`);
    return { kind: 'clawhub', owner, slug, spec: `clawhub:${owner}/${slug}` };
  }
  if ((match = raw.match(/^clawhub:([^/\s]+)$/i))) {
    if (!SLUG_RE.test(match[1])) throw new Error(`Invalid ClawHub slug "${raw}".`);
    return { kind: 'clawhub', slug: match[1], spec: `clawhub:${match[1]}` };
  }
  if ((match = raw.match(/^https:\/\/(?:www\.)?clawhub\.ai\/([^/\s]+)\/skills\/([^/\s?#]+)/i))) {
    return parseSkillSource(`clawhub:${match[1]}/${match[2]}`, cwd, home);
  }
  if ((match = raw.match(/^skills-sh:([^/\s]+)\/([^/\s]+)\/([^/\s]+)$/i)) || (match = raw.match(/^https:\/\/(?:www\.)?skills\.sh\/([^/\s]+)\/([^/\s]+)\/([^/\s?#]+)/i))) {
    const [, owner, repo, slug] = match;
    if (!OWNER_RE.test(owner) || !OWNER_RE.test(repo) || !SLUG_RE.test(slug)) {
      throw new Error(`Invalid skills.sh reference "${raw}".`);
    }
    return { kind: 'skills-sh', owner, repo, slug, spec: `skills-sh:${owner}/${repo}/${slug}` };
  }
  if ((match = raw.match(/^(?:git|github):(.+)$/i))) {
    return parseGithubRest(match[1].replace(/^https:\/\/github\.com\//i, ''), raw);
  }
  if ((match = raw.match(/^https:\/\/github\.com\/([^/\s]+)\/([^/\s#?]+)(?:\/(?:tree|blob)\/([^/\s]+)(\/[^\s#?]*)?)?\/?$/i))) {
    const [, owner, repo, ref, sub] = match;
    return parseGithubRest(`${owner}/${repo}${sub || ''}${ref ? `@${ref}` : ''}`, raw);
  }
  if (/^http:\/\//i.test(raw)) {
    throw new Error('Insecure http:// skill sources are not allowed; use https://.');
  }
  if (/^https:\/\//i.test(raw)) {
    if (!/\.md(?:[?#].*)?$/i.test(raw)) {
      throw new Error('A URL source must point to a SKILL.md file (or use git:owner/repo/path for a folder).');
    }
    return { kind: 'url', url: raw, spec: raw };
  }
  if (/^(?:file:|\.{1,2}[\\/]|[\\/]|~[\\/])/.test(raw) || raw === '.' || raw === '..') {
    let local = /^file:\/\//i.test(raw)
      ? fileURLToPath(raw)
      : raw.replace(/^file:(\/\/)?/i, '');
    if (local.startsWith('~')) local = path.join(home, local.slice(1));
    const resolved = path.resolve(cwd || process.cwd(), local);
    const folder = /^SKILL\.md$/i.test(path.basename(resolved)) ? path.dirname(resolved) : resolved;
    return { kind: 'local', localPath: folder, spec: folder };
  }
  throw new Error(
    `Unknown skill source "${raw}". Use clawhub:owner/slug, skills-sh:owner/repo/slug, git:owner/repo[/path][@ref], an https://…/SKILL.md URL or a local folder.`
  );
}

/**
 * Normalizes an archive/repo path; returns undefined for anything that could escape the folder.
 * @param {string} value
 * @returns {string | undefined}
 */
export function safeRelativePath(value) {
  const normalized = value.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized) || normalized.includes('\0')) return undefined;
  const parts = normalized.split('/').filter((part) => part && part !== '.');
  if (parts.length === 0 || parts.some((part) => part === '..')) return undefined;
  return parts.join('/');
}
