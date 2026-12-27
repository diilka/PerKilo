/**
 * Skill resolution, staging, verification, controlled installation, lockfile, and Full Auto rules.
 * Ported & hardened from PerplexiCode-Kilo (src/core/skillSources.ts, src/agent/task.ts:2515-2685)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  LIBRARY_NAME_RE,
  SKILL_PRESETS,
  installSkillPreset,
  normalizeName,
  parseFrontmatter,
  scopeBaseDir,
  stripBom,
} from '@perkilo/library';
import { isInsideWorkspace } from '@perkilo/policy';
import { atomicWriteFileSync } from '@perkilo/storage';
import { SKILL_ARCHIVE_LIMITS, hashSkillFiles, readZip } from './archive.mjs';
import { createSafeSkillFetch, getJson, getOk } from './http-fetch.mjs';
import { describeResolvedSkill, scanResolvedSkill, scanSkill } from './scanner.mjs';
import { DEFAULT_SKILL_API_BASES, cleanRepoPath, parseSkillSource, safeRelativePath } from './sources.mjs';

export const FULL_AUTO_MAX_SKILL_INSTALLS = 3;

/**
 * @typedef {import('@perkilo/library').LibraryScope} LibraryScope
 * @typedef {import('@perkilo/library').LibraryPaths} LibraryPaths
 * @typedef {import('./archive.mjs').SkillFile} SkillFile
 * @typedef {import('./scanner.mjs').SkillScanReport} SkillScanReport
 * @typedef {import('./sources.mjs').SkillSourceSpec} SkillSourceSpec
 * @typedef {import('./sources.mjs').SkillApiBases} SkillApiBases
 * @typedef {import('./http-fetch.mjs').SkillHttpFetch} SkillHttpFetch
 *
 * @typedef {{
 *   name: string,
 *   description: string,
 *   files: SkillFile[],
 *   source: string,
 *   resolved: string,
 *   sha256: string,
 *   registryWarnings: string[],
 * }} ResolvedSkill
 *
 * @typedef {{
 *   source: string,
 *   resolved: string,
 *   sha256: string,
 *   files: number,
 *   verdict: SkillScanReport['verdict'],
 *   installedAt: string,
 * }} SkillLockEntry
 *
 * @typedef {{
 *   version: 1,
 *   skills: Record<string, SkillLockEntry>,
 * }} SkillLockFile
 */

/**
 * @param {SkillFile[]} files
 * @param {string} source
 * @param {string} resolved
 * @param {string} fallbackName
 * @param {string[]} [registryWarnings]
 * @returns {ResolvedSkill}
 */
function finalize(files, source, resolved, fallbackName, registryWarnings = []) {
  const skillFile = files.find((file) => file.path === 'SKILL.md')
    || files.find((file) => file.path.toLowerCase() === 'skill.md');
  if (!skillFile) throw new Error(`No SKILL.md found at ${resolved}.`);
  if (skillFile.path !== 'SKILL.md') skillFile.path = 'SKILL.md';
  const { data } = parseFrontmatter(skillFile.content.toString('utf8'));
  const name = normalizeName(data.name || '') || normalizeName(fallbackName);
  if (!name) throw new Error('SKILL.md has no valid "name" in its frontmatter.');
  const description = (data.description || '').trim();
  if (!description) {
    throw new Error(`SKILL.md of "${name}" has no "description" in its frontmatter; the agent needs it to know when to load the skill.`);
  }
  return {
    name,
    description,
    files,
    source,
    resolved,
    sha256: hashSkillFiles(files),
    registryWarnings,
  };
}

/**
 * @param {{ owner: string, repo: string, path?: string, ref?: string, slug?: string }} spec
 * @param {string} source
 * @param {SkillHttpFetch} fetcher
 * @param {SkillApiBases} bases
 * @param {AbortSignal} [signal]
 * @returns {Promise<ResolvedSkill>}
 */
async function resolveGithub(spec, source, fetcher, bases, signal) {
  const repoId = `${spec.owner}/${spec.repo}`;
  const ref = spec.ref || 'HEAD';
  let commit = ref;
  if (!/^[0-9a-f]{40}$/i.test(ref)) {
    const res = await getOk(
      fetcher,
      `${bases.githubApi}/repos/${repoId}/commits/${encodeURIComponent(ref)}`,
      `GitHub repository ${repoId}@${ref}`,
      'application/vnd.github.sha',
      undefined,
      signal,
    );
    commit = res.body.toString('utf8').trim();
    if (!/^[0-9a-f]{40}$/i.test(commit)) {
      try {
        commit = String((/** @type {{ sha?: string }} */ (JSON.parse(commit))).sha || '');
      } catch {
        commit = '';
      }
    }
    if (!/^[0-9a-f]{40}$/i.test(commit)) throw new Error(`Could not resolve ${repoId}@${ref} to a commit.`);
  }
  /** @type {{ tree?: Array<{ path: string, type: string, size?: number }> }} */
  const tree = await getJson(
    fetcher,
    `${bases.githubApi}/repos/${repoId}/git/trees/${commit}?recursive=1`,
    `File list of ${repoId}`,
    signal,
  );
  const blobs = (tree.tree || []).filter((entry) => entry.type === 'blob');
  const skillDirs = blobs
    .filter((entry) => /(^|\/)SKILL\.md$/.test(entry.path))
    .map((entry) => path.posix.dirname(entry.path))
    .map((dir) => (dir === '.' ? '' : dir));
  /** @param {string} file */
  const raw = (file) => `${bases.githubRaw}/${repoId}/${commit}/${file.split('/').map(encodeURIComponent).join('/')}`;

  /** @type {string | undefined} */
  let dir;
  if (spec.path !== undefined) {
    dir = spec.path;
    if (!skillDirs.includes(dir)) {
      const nested = skillDirs.filter((candidate) => candidate.startsWith(`${dir}/`));
      if (nested.length === 1) dir = nested[0];
      else throw new Error(`No SKILL.md in ${repoId}/${spec.path}${nested.length ? `. Skills below it: ${nested.slice(0, 10).join(', ')}` : ''}.`);
    }
  } else if (spec.slug) {
    const byFolder = skillDirs.filter((candidate) => path.posix.basename(candidate) === spec.slug);
    if (byFolder.length >= 1) {
      dir = byFolder.sort((a, b) => a.length - b.length)[0];
    } else {
      for (const candidate of skillDirs.slice(0, 40)) {
        const res = await getOk(fetcher, raw(candidate ? `${candidate}/SKILL.md` : 'SKILL.md'), `SKILL.md in ${repoId}`, 'text/plain', undefined, signal);
        if (normalizeName(parseFrontmatter(res.body.toString('utf8')).data.name || '') === normalizeName(spec.slug)) {
          dir = candidate;
          break;
        }
      }
    }
    if (dir === undefined) throw new Error(`Skill "${spec.slug}" not found in ${repoId}.`);
  } else if (skillDirs.includes('')) {
    dir = '';
  } else if (skillDirs.length === 1) {
    dir = skillDirs[0];
  } else if (skillDirs.length === 0) {
    throw new Error(`${repoId} has no SKILL.md.`);
  } else {
    throw new Error(`${repoId} has ${skillDirs.length} skills; pick one with git:${repoId}/<path>.`);
  }

  const prefix = dir ? `${dir}/` : '';
  const nestedSkillDirs = skillDirs.filter((candidate) => candidate !== dir && (dir === '' || candidate.startsWith(prefix)));
  const own = blobs.filter((entry) => entry.path.startsWith(prefix) && !nestedSkillDirs.some((nested) => entry.path.startsWith(`${nested}/`)));
  if (own.length > SKILL_ARCHIVE_LIMITS.maxFiles) {
    throw new Error(`Skill folder has too many files (${own.length}, limit ${SKILL_ARCHIVE_LIMITS.maxFiles}).`);
  }
  const wanted = own
    .filter((entry) => (entry.size || 0) <= SKILL_ARCHIVE_LIMITS.maxFileBytes)
    .map((entry) => ({ entry, rel: safeRelativePath(entry.path.slice(prefix.length)) }))
    .filter((item) => Boolean(item.rel));
  if (wanted.reduce((sum, item) => sum + (item.entry.size || 0), 0) > SKILL_ARCHIVE_LIMITS.maxTotalBytes) {
    throw new Error('Skill is larger than 8 MB.');
  }
  /** @type {SkillFile[]} */
  const files = new Array(wanted.length);
  let next = 0;
  const worker = async () => {
    while (next < wanted.length) {
      const index = next++;
      const item = wanted[index];
      const rel = /** @type {string} */ (item.rel);
      const res = await getOk(fetcher, raw(item.entry.path), `${repoId}/${item.entry.path}`, '*/*', SKILL_ARCHIVE_LIMITS.maxFileBytes, signal);
      files[index] = { path: rel, content: res.body };
    }
  };
  await Promise.all(Array.from({ length: Math.min(6, wanted.length) }, worker));
  return finalize(
    files,
    source,
    `https://github.com/${repoId}/tree/${commit}${dir ? `/${dir}` : ''}`,
    spec.slug || path.posix.basename(dir || spec.repo),
  );
}

/**
 * @param {SkillSourceSpec} spec
 * @param {SkillHttpFetch} fetcher
 * @param {SkillApiBases} bases
 * @param {AbortSignal} [signal]
 * @returns {Promise<ResolvedSkill>}
 */
async function resolveClawhub(spec, fetcher, bases, signal) {
  const slug = /** @type {string} */ (spec.slug);
  const query = `slug=${encodeURIComponent(slug)}${spec.owner ? `&ownerHandle=${encodeURIComponent(spec.owner)}` : ''}`;
  /** @type {string[]} */
  const warnings = [];
  let canonical = spec.owner ? `${bases.clawhub}/${spec.owner}/skills/${slug}` : `${bases.clawhub}/skills/${slug}`;
  try {
    /** @type {Record<string, any>} */
    const meta = await getJson(
      fetcher,
      `${bases.clawhub}/api/v1/skills/${encodeURIComponent(slug)}${spec.owner ? `?ownerHandle=${encodeURIComponent(spec.owner)}` : ''}`,
      `ClawHub skill ${spec.spec}`,
      signal,
    );
    const skill = meta.skill || meta;
    if (skill?.isSuspicious || meta?.moderation?.isSuspicious) {
      warnings.push('ClawHub marks this skill as suspicious.');
    }
    const owner = meta.owner?.handle || skill?.ownerHandle;
    if (owner) canonical = `${bases.clawhub}/${owner}/skills/${slug}`;
  } catch {
    // Metadata is informational; download is authoritative.
  }
  const res = await fetcher(`${bases.clawhub}/api/v1/download?${query}`, {
    accept: 'application/zip, application/json',
    maxBytes: SKILL_ARCHIVE_LIMITS.maxTotalBytes,
    signal,
  });
  if (res.status === 409) throw new Error(`${res.body.toString('utf8').slice(0, 200)} Use clawhub:<owner>/${slug}.`);
  if (res.status === 404) throw new Error(`ClawHub skill ${spec.spec} not found.`);
  if (res.status === 410) throw new Error(`ClawHub skill ${spec.spec} was removed.`);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`ClawHub download of ${spec.spec}: HTTP ${res.status} ${res.body.toString('utf8').slice(0, 160)}`);
  }
  if (res.contentType.includes('json')) {
    /** @type {Record<string, any>} */
    const handoff = JSON.parse(res.body.toString('utf8'));
    if (handoff.sourceRef !== 'public-github') {
      throw new Error(`ClawHub returned an unknown handoff for ${spec.spec}.`);
    }
    const repo = typeof handoff.repo === 'string'
      ? handoff.repo
      : `${handoff.repo?.owner}/${handoff.repo?.name || handoff.repo?.repo}`;
    const [owner, name] = repo.replace(/^https?:\/\/github\.com\//, '').split('/');
    const resolved = await resolveGithub(
      { owner, repo: name, path: handoff.path ? cleanRepoPath(String(handoff.path)) : undefined, ref: handoff.commit },
      spec.spec,
      fetcher,
      bases,
      signal,
    );
    resolved.registryWarnings.push(...warnings);
    return resolved;
  }
  const files = readZip(res.body);
  return finalize(files, spec.spec, canonical, slug, warnings);
}

/**
 * Reads a local skill folder strictly confined to `folder` (rejects symlinks escaping the folder).
 * @param {string} folder
 * @param {{ rejectSymlinks?: boolean }} [options]
 * @returns {SkillFile[]}
 */
export function readLocalSkillFolder(folder, options = {}) {
  const realRoot = fs.realpathSync(folder);
  /** @type {SkillFile[]} */
  const files = [];
  let total = 0;
  /**
   * @param {string} dir
   * @param {string} rel
   */
  const walk = (dir, rel) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.name === '.git' || entry.name === 'node_modules') continue;
      const abs = path.join(dir, entry.name);
      const relPath = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) {
        if (options.rejectSymlinks) {
          throw new Error(`Symlink "${relPath}" is not allowed inside a skill folder.`);
        }
        continue;
      }
      if (!isInsideWorkspace(realRoot, fs.realpathSync(abs))) {
        throw new Error(`Path "${relPath}" escapes the skill folder.`);
      }
      if (entry.isDirectory()) {
        walk(abs, relPath);
        continue;
      }
      if (!entry.isFile()) continue;
      const size = fs.statSync(abs).size;
      if (size > SKILL_ARCHIVE_LIMITS.maxFileBytes) {
        throw new Error(`File "${relPath}" exceeds the per-file size limit.`);
      }
      total += size;
      if (files.length >= SKILL_ARCHIVE_LIMITS.maxFiles || total > SKILL_ARCHIVE_LIMITS.maxTotalBytes) {
        throw new Error('Local skill folder is too large (200 files / 8 MB).');
      }
      files.push({ path: relPath, content: fs.readFileSync(abs) });
    }
  };
  walk(realRoot, '');
  return files;
}

/**
 * Resolves a skill source (remote or local) into memory without writing anything to disk.
 * @param {string | SkillSourceSpec} input
 * @param {{
 *   fetch?: SkillHttpFetch,
 *   cwd?: string,
 *   home?: string,
 *   bases?: Partial<SkillApiBases>,
 *   signal?: AbortSignal,
 * }} [options]
 * @returns {Promise<ResolvedSkill>}
 */
export async function resolveSkillSource(input, options = {}) {
  const spec = typeof input === 'string' ? parseSkillSource(input, options.cwd, options.home) : input;
  if (options.signal?.aborted) throw new Error('Aborted');
  const fetcher = options.fetch || createSafeSkillFetch({ signal: options.signal });
  const bases = { ...DEFAULT_SKILL_API_BASES, ...(options.bases || {}) };
  switch (spec.kind) {
    case 'clawhub':
      return resolveClawhub(spec, fetcher, bases, options.signal);
    case 'skills-sh':
      return resolveGithub(
        { owner: /** @type {string} */ (spec.owner), repo: /** @type {string} */ (spec.repo), slug: spec.slug },
        spec.spec,
        fetcher,
        bases,
        options.signal,
      );
    case 'github':
      return resolveGithub(
        { owner: /** @type {string} */ (spec.owner), repo: /** @type {string} */ (spec.repo), path: spec.path, ref: spec.ref },
        spec.spec,
        fetcher,
        bases,
        options.signal,
      );
    case 'url': {
      const url = /** @type {string} */ (spec.url);
      const res = await getOk(fetcher, url, url, 'text/markdown, text/plain', SKILL_ARCHIVE_LIMITS.maxFileBytes, options.signal);
      const fallback = path.posix.basename(path.posix.dirname(new URL(url).pathname)) || 'skill';
      return finalize([{ path: 'SKILL.md', content: res.body }], spec.spec, url, fallback);
    }
    case 'local': {
      const folder = /** @type {string} */ (spec.localPath);
      const skillMd = path.join(folder, 'SKILL.md');
      if (!fs.existsSync(skillMd)) throw new Error(`No SKILL.md in ${folder}.`);
      if (fs.lstatSync(skillMd).isSymbolicLink()) {
        throw new Error('Symlink SKILL.md is not allowed.');
      }
      return finalize(readLocalSkillFolder(folder, { rejectSymlinks: true }), spec.spec, folder, path.basename(folder));
    }
    default:
      throw new Error('Unsupported skill source.');
  }
}

/**
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @returns {string}
 */
export function skillLockPath(scope, paths) {
  return path.join(scopeBaseDir(scope, paths), 'skills-lock.json');
}

/**
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @returns {SkillLockFile}
 */
export function readSkillLock(scope, paths) {
  try {
    const data = /** @type {SkillLockFile} */ (
      JSON.parse(stripBom(fs.readFileSync(skillLockPath(scope, paths), 'utf8')))
    );
    if (data && typeof data.skills === 'object') return { version: 1, skills: data.skills };
  } catch {
    // No lock yet.
  }
  return { version: 1, skills: {} };
}

/**
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @param {SkillLockFile} lock
 */
function writeSkillLock(scope, paths, lock) {
  const file = skillLockPath(scope, paths);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  /** @type {SkillLockFile} */
  const sorted = {
    version: 1,
    skills: Object.fromEntries(Object.entries(lock.skills).sort(([a], [b]) => a.localeCompare(b))),
  };
  atomicWriteFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
}

/**
 * Writes a resolved & scanned skill into a staging directory, verifies confinement, and atomically applies it.
 * @param {ResolvedSkill} skill
 * @param {{
 *   scope: LibraryScope,
 *   paths: LibraryPaths,
 *   as?: string,
 *   overwrite?: boolean,
 *   allowRisky?: boolean,
 *   scan?: SkillScanReport,
 * }} options
 */
export function installResolvedSkill(skill, options) {
  const name = options.as ? normalizeName(options.as) : skill.name;
  if (!LIBRARY_NAME_RE.test(name)) {
    throw new Error(`Invalid skill name "${options.as || skill.name}".`);
  }
  const scan = options.scan || scanResolvedSkill(skill);
  if (!scan.checked || scan.verdict === 'unchecked') {
    throw new Error(`Skill "${name}" cannot be installed without a completed security scan.`);
  }
  if (scan.verdict === 'blocked' && !options.allowRisky) {
    throw Object.assign(new Error(`Skill "${name}" was not installed: the scan found high-risk patterns.`), {
      code: 'ESKILLBLOCKED',
      scan,
    });
  }
  const skillsDir = path.join(scopeBaseDir(options.scope, options.paths), 'skills');
  const dir = path.join(skillsDir, name);
  const exists = fs.existsSync(dir);
  if (exists && !options.overwrite) {
    throw Object.assign(new Error(`${dir} already exists`), { code: 'EEXIST', file: dir });
  }
  fs.mkdirSync(skillsDir, { recursive: true });
  const staging = fs.mkdtempSync(path.join(skillsDir, `.${name}.tmp-`));
  try {
    for (const file of skill.files) {
      const rel = safeRelativePath(file.path);
      if (!rel) throw new Error(`Refusing to write "${file.path}" outside the skill folder.`);
      const target = path.join(staging, ...rel.split('/'));
      if (!target.startsWith(staging + path.sep)) {
        throw new Error(`Refusing to write "${file.path}" outside the skill folder.`);
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      // Scripts are written non-executable (0644) and never executed automatically.
      fs.writeFileSync(target, file.content, { mode: 0o644 });
    }
    if (exists) {
      const backup = `${staging}.previous`;
      fs.renameSync(dir, backup);
      try {
        fs.renameSync(staging, dir);
      } catch (err) {
        fs.renameSync(backup, dir);
        throw err;
      }
      fs.rmSync(backup, { recursive: true, force: true });
    } else {
      fs.renameSync(staging, dir);
    }
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    throw error;
  }

  const lock = readSkillLock(options.scope, options.paths);
  lock.skills[name] = {
    source: skill.source,
    resolved: skill.resolved,
    sha256: skill.sha256,
    files: skill.files.length,
    verdict: scan.verdict,
    installedAt: new Date().toISOString(),
  };
  writeSkillLock(options.scope, options.paths, lock);
  return {
    name,
    dir,
    file: path.join(dir, 'SKILL.md'),
    scope: options.scope,
    replaced: exists,
    scan,
  };
}

/**
 * Verifies installed skills against skills-lock.json.
 * @param {LibraryPaths} paths
 * @param {LibraryScope[]} [scopes]
 * @returns {Array<{ name: string, scope: LibraryScope, source: string, status: 'ok' | 'modified' | 'missing' }>}
 */
export function verifyInstalledSkills(paths, scopes = ['project', 'user']) {
  /** @type {Array<{ name: string, scope: LibraryScope, source: string, status: 'ok' | 'modified' | 'missing' }>} */
  const out = [];
  for (const scope of scopes) {
    if (scope === 'project' && !paths.cwd) continue;
    const lock = readSkillLock(scope, paths);
    for (const [name, entry] of Object.entries(lock.skills)) {
      const dir = path.join(scopeBaseDir(scope, paths), 'skills', name);
      if (!fs.existsSync(path.join(dir, 'SKILL.md'))) {
        out.push({ name, scope, source: entry.source, status: 'missing' });
        continue;
      }
      /** @type {'ok' | 'modified' | 'missing'} */
      let status;
      try {
        status = hashSkillFiles(readLocalSkillFolder(dir)) === entry.sha256 ? 'ok' : 'modified';
      } catch {
        status = 'modified';
      }
      out.push({ name, scope, source: entry.source, status });
    }
  }
  return out;
}

/**
 * Removes an installed skill folder and its lock entry.
 * @param {string} name
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @returns {string}
 */
export function removeInstalledSkill(name, scope, paths) {
  const clean = normalizeName(name);
  if (!clean || clean !== name.trim().toLowerCase()) throw new Error(`Invalid skill name "${name}".`);
  const skillsDir = path.join(scopeBaseDir(scope, paths), 'skills');
  const dir = path.join(skillsDir, clean);
  if (!fs.existsSync(path.join(dir, 'SKILL.md'))) {
    throw new Error(`Skill "${clean}" is not installed in ${scope === 'project' ? 'the project' : '~/.perplexicode'}.`);
  }
  const realSkillsDir = fs.realpathSync(skillsDir);
  const realDir = fs.realpathSync(dir);
  if (!isInsideWorkspace(realSkillsDir, realDir)) {
    throw new Error('Refusing to remove skill outside the skills folder.');
  }
  fs.rmSync(dir, { recursive: true, force: true });
  const lock = readSkillLock(scope, paths);
  if (lock.skills[clean]) {
    delete lock.skills[clean];
    writeSkillLock(scope, paths, lock);
  }
  return dir;
}

/**
 * Checks upstream for updates to locked skills without modifying disk.
 * @param {LibraryPaths} paths
 * @param {{ names?: string[], scopes?: LibraryScope[], fetch?: SkillHttpFetch, bases?: Partial<SkillApiBases>, signal?: AbortSignal }} [options]
 */
export async function checkSkillUpdates(paths, options = {}) {
  /** @type {Array<{ name: string, scope: LibraryScope, source: string, status: 'up-to-date' | 'update-available' | 'error', skill?: ResolvedSkill, scan?: SkillScanReport, error?: string }>} */
  const out = [];
  for (const scope of options.scopes || ['project', 'user']) {
    if (scope === 'project' && !paths.cwd) continue;
    const lock = readSkillLock(scope, paths);
    for (const [name, entry] of Object.entries(lock.skills)) {
      if (options.names && options.names.length && !options.names.includes(name)) continue;
      try {
        const skill = await resolveSkillSource(entry.source, {
          fetch: options.fetch,
          bases: options.bases,
          cwd: paths.cwd,
          home: paths.home,
          signal: options.signal,
        });
        const changed = skill.sha256 !== entry.sha256;
        out.push({
          name,
          scope,
          source: entry.source,
          status: changed ? 'update-available' : 'up-to-date',
          skill: changed ? skill : undefined,
          scan: changed ? scanResolvedSkill(skill) : undefined,
        });
      } catch (error) {
        out.push({
          name,
          scope,
          source: entry.source,
          status: 'error',
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return out;
}

/**
 * Lock entries of both scopes keyed by `<scope>:<name>`.
 * @param {LibraryPaths} paths
 * @returns {Record<string, SkillLockEntry & { scope: LibraryScope }>}
 */
export function installedSkillOrigins(paths) {
  /** @type {Record<string, SkillLockEntry & { scope: LibraryScope }>} */
  const out = {};
  for (const scope of /** @type {LibraryScope[]} */ (['project', 'user'])) {
    if (scope === 'project' && !paths.cwd) continue;
    for (const [name, entry] of Object.entries(readSkillLock(scope, paths).skills)) {
      out[`${scope}:${name}`] = { ...entry, scope };
    }
  }
  return out;
}

/**
 * Path 1 (UI / User explicit install): resolves and scans into memory preview before any disk write.
 * @param {string} source
 * @param {{
 *   scope: LibraryScope,
 *   paths: LibraryPaths,
 *   as?: string,
 *   fetch?: SkillHttpFetch,
 *   bases?: Partial<SkillApiBases>,
 *   signal?: AbortSignal,
 * }} options
 */
export async function prepareSkillInstall(source, options) {
  const skill = await resolveSkillSource(source, {
    fetch: options.fetch,
    cwd: options.paths.cwd,
    home: options.paths.home,
    bases: options.bases,
    signal: options.signal,
  });
  const scan = scanResolvedSkill(skill);
  const name = options.as ? normalizeName(options.as) : skill.name;
  const dir = path.join(scopeBaseDir(options.scope, options.paths), 'skills', name);
  const collision = fs.existsSync(dir);
  const verified = verifyInstalledSkills(options.paths, [options.scope]);
  const existingEntry = verified.find((item) => item.name === name);
  const locallyModified = Boolean(collision && existingEntry && existingEntry.status === 'modified');
  return {
    skill,
    scan,
    name,
    scope: options.scope,
    targetDir: dir,
    collision,
    locallyModified,
    detail: describeResolvedSkill(skill, scan),
  };
}

/**
 * Path 1 commit: applies a prepared preview only when explicitly approved by the user.
 * @param {Awaited<ReturnType<typeof prepareSkillInstall>>} preview
 * @param {{
 *   paths: LibraryPaths,
 *   approved: boolean,
 *   overwrite?: boolean,
 *   allowRisky?: boolean,
 * }} options
 */
export function commitSkillInstall(preview, options) {
  if (!options.approved) {
    return { ok: false, status: 'cancelled', reason: 'User did not approve the skill installation.' };
  }
  if (preview.scan.verdict === 'blocked' && !options.allowRisky) {
    return { ok: false, status: 'blocked', scan: preview.scan, reason: 'Skill blocked by security scan.' };
  }
  if (preview.collision && !options.overwrite) {
    return {
      ok: false,
      status: 'collision',
      locallyModified: preview.locallyModified,
      targetDir: preview.targetDir,
      reason: preview.locallyModified
        ? `Skill "${preview.name}" already exists and has local modifications.`
        : `Skill "${preview.name}" already exists.`,
    };
  }
  const installed = installResolvedSkill(preview.skill, {
    scope: preview.scope,
    paths: options.paths,
    as: preview.name,
    overwrite: Boolean(options.overwrite),
    allowRisky: Boolean(options.allowRisky),
    scan: preview.scan,
  });
  return { ok: true, status: 'installed', installed };
}

/**
 * Path 2 (Agent runtime `find_skill` + `install_skill` with Full Auto enforcement).
 */
export class SkillInstallSession {
  /**
   * @param {{
   *   paths: LibraryPaths,
   *   fetch?: SkillHttpFetch,
   *   bases?: Partial<SkillApiBases>,
   * }} options
   */
  constructor(options) {
    this.paths = options.paths;
    this.fetch = options.fetch;
    this.bases = options.bases;
    /** @type {Set<string>} */
    this.foundSkillSources = new Set();
    this.fullAutoInstalls = 0;
  }

  /**
   * Records sources returned by `find_skill` in this task.
   * @param {Array<{ install: string }>} results
   */
  recordSearchResults(results) {
    for (const item of results) {
      if (!item.install) continue;
      this.foundSkillSources.add(item.install.toLowerCase());
      try {
        const parsed = parseSkillSource(item.install, this.paths.cwd, this.paths.home);
        this.foundSkillSources.add(parsed.spec.toLowerCase());
      } catch {
        // Keep raw spec.
      }
    }
  }

  /**
   * Installs a skill from the agent's `install_skill` tool call.
   * Enforces Full Auto restrictions: max 3 installs, only `find_skill` results or `catalog:<id>`,
   * and strictly `scan.verdict === 'clean'`.
   *
   * @param {{
   *   source: string,
   *   scope?: LibraryScope,
   *   name?: string,
   *   fullAuto?: boolean,
   *   approved?: boolean,
   *   signal?: AbortSignal,
   * }} params
   */
  async installFromAgent(params) {
    const source = String(params.source || '').trim();
    if (!source) {
      return { ok: false, status: 'invalid', error: 'Skill source is empty.' };
    }
    const scope = params.scope === 'user' ? 'user' : 'project';
    const fullAuto = Boolean(params.fullAuto);

    if (fullAuto && this.fullAutoInstalls >= FULL_AUTO_MAX_SKILL_INSTALLS) {
      return {
        ok: false,
        status: 'full_auto_refused',
        rule: 'skills.install limit',
        error: `Full Auto installs at most ${FULL_AUTO_MAX_SKILL_INSTALLS} skills per task.`,
      };
    }

    if (/^catalog:/i.test(source)) {
      const id = source.slice('catalog:'.length).trim();
      const preset = SKILL_PRESETS.find((entry) => entry.id === id);
      if (!preset) {
        return { ok: false, status: 'invalid', error: `Unknown catalog skill "${id}".` };
      }
      if (!fullAuto && !params.approved) {
        return { ok: false, status: 'needs_approval', source, scan: scanSkill([{ path: 'SKILL.md', content: Buffer.from(preset.body) }]) };
      }
      const written = installSkillPreset(preset.id, scope, this.paths, false);
      if (fullAuto) this.fullAutoInstalls += 1;
      return { ok: true, status: 'installed', name: preset.id, file: written.file, scope };
    }

    let spec;
    try {
      spec = parseSkillSource(source, this.paths.cwd, this.paths.home);
      if (spec.kind === 'local') {
        return {
          ok: false,
          status: 'invalid',
          error: 'install_skill only accepts remote sources (clawhub:, skills-sh:, git:, https://…/SKILL.md).',
        };
      }
    } catch (err) {
      if (fullAuto && !this.foundSkillSources.has(source.toLowerCase())) {
        return {
          ok: false,
          status: 'full_auto_refused',
          rule: 'skills.install source',
          error: 'Full Auto installs only skills returned by find_skill in this task.',
        };
      }
      return { ok: false, status: 'invalid', error: err instanceof Error ? err.message : String(err) };
    }

    if (fullAuto && !this.foundSkillSources.has(source.toLowerCase()) && !this.foundSkillSources.has(spec.spec.toLowerCase())) {
      return {
        ok: false,
        status: 'full_auto_refused',
        rule: 'skills.install source',
        error: 'Full Auto installs only skills returned by find_skill in this task.',
      };
    }

    const resolved = await resolveSkillSource(spec, {
      fetch: this.fetch,
      bases: this.bases,
      cwd: this.paths.cwd,
      home: this.paths.home,
      signal: params.signal,
    });
    const scan = scanResolvedSkill(resolved);
    if (scan.verdict === 'blocked') {
      return { ok: false, status: 'blocked', scan, error: 'Skill blocked by security scan.' };
    }
    if (fullAuto && scan.verdict !== 'clean') {
      return {
        ok: false,
        status: 'full_auto_refused',
        rule: 'skills.install scan',
        scan,
        error: 'Full Auto only installs skills with a clean security scan.',
      };
    }
    if (!fullAuto && !params.approved) {
      return {
        ok: false,
        status: 'needs_approval',
        skill: resolved,
        scan,
        detail: describeResolvedSkill(resolved, scan),
      };
    }

    const installed = installResolvedSkill(resolved, {
      scope,
      paths: this.paths,
      as: params.name,
      overwrite: false,
      scan,
    });
    if (fullAuto) this.fullAutoInstalls += 1;
    return { ok: true, status: 'installed', installed, scan };
  }
}
