/**
 * Desktop LibraryService replacing VS Code controller.ts library/preset handlers.
 * Ported & adapted from PerplexiCode-Kilo (src/core/library.ts, src/agent/controller.ts:2379-2620)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MODES } from '@perkilo/orchestration';
import { isInsideWorkspace } from '@perkilo/policy';
import { atomicWriteFileSync, hasSecretFieldName } from '@perkilo/storage';
import {
  AGENT_PRESETS,
  BUILTIN_TASK_PRESETS,
  SKILL_PRESETS,
  renderAgentMarkdown,
  renderSkillMarkdown,
} from './catalog.mjs';
import { LIBRARY_NAME_RE, normalizeName } from './frontmatter.mjs';
import { formatSessionContext, loadSkills, loadSubagents } from './loader.mjs';
import {
  applyPresetPrompt,
  deletePresetFromFile,
  loadTaskPresets,
  sanitizePreset,
  savePresetToFile,
  scopeBaseDir,
} from './presets.mjs';

/**
 * @typedef {import('./presets.mjs').LibraryScope} LibraryScope
 * @typedef {import('./presets.mjs').LibraryPaths} LibraryPaths
 * @typedef {import('./catalog.mjs').TaskPreset} TaskPreset
 */

/**
 * @param {string} name
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @returns {string}
 */
export function agentFilePath(name, scope, paths) {
  return path.join(scopeBaseDir(scope, paths), 'agents', `${name}.md`);
}

/**
 * @param {string} name
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @returns {string}
 */
export function skillFilePath(name, scope, paths) {
  return path.join(scopeBaseDir(scope, paths), 'skills', name, 'SKILL.md');
}

/**
 * @param {string} file
 * @param {string} content
 * @param {boolean} overwrite
 * @returns {{ file: string, created: boolean }}
 */
function writeFileSafe(file, content, overwrite) {
  const exists = fs.existsSync(file);
  if (exists && !overwrite) {
    throw Object.assign(new Error(`${file} already exists`), { code: 'EEXIST', file });
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWriteFileSync(file, content);
  return { file, created: !exists };
}

/**
 * @param {string} id
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @param {boolean} [overwrite]
 * @returns {{ file: string, created: boolean }}
 */
export function installAgentPreset(id, scope, paths, overwrite = false) {
  const preset = AGENT_PRESETS.find((entry) => entry.id === id);
  if (!preset) {
    throw new Error(`Unknown subagent preset "${id}". Known: ${AGENT_PRESETS.map((entry) => entry.id).join(', ')}`);
  }
  return writeFileSafe(agentFilePath(preset.id, scope, paths), renderAgentMarkdown({ name: preset.id, ...preset }), overwrite);
}

/**
 * @param {string} id
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @param {boolean} [overwrite]
 * @returns {{ file: string, created: boolean }}
 */
export function installSkillPreset(id, scope, paths, overwrite = false) {
  const preset = SKILL_PRESETS.find((entry) => entry.id === id);
  if (!preset) {
    throw new Error(`Unknown skill preset "${id}". Known: ${SKILL_PRESETS.map((entry) => entry.id).join(', ')}`);
  }
  return writeFileSafe(
    skillFilePath(preset.id, scope, paths),
    renderSkillMarkdown({ name: preset.id, description: preset.description, body: preset.body }),
    overwrite,
  );
}

/**
 * @param {{ name: string, description: string, tools?: string[], mode?: string, model?: string, prompt: string }} input
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @param {boolean} [overwrite]
 * @returns {{ file: string, created: boolean, name: string }}
 */
export function createCustomAgent(input, scope, paths, overwrite = false) {
  const name = normalizeName(input.name);
  if (!LIBRARY_NAME_RE.test(name)) {
    throw new Error('Agent name must use a-z, 0-9, "-" or "_".');
  }
  if (MODES.some((mode) => mode.slug === name)) {
    throw new Error(`"${name}" is a built-in mode name; choose another.`);
  }
  if (!String(input.description || '').trim()) {
    throw new Error('Description is required: the orchestrator uses it to decide when to delegate.');
  }
  if (!String(input.prompt || '').trim()) {
    throw new Error('System prompt is required.');
  }
  const mode = input.mode && MODES.some((entry) => entry.slug === input.mode) ? input.mode : undefined;
  const tools = (input.tools || []).map((entry) => entry.trim()).filter(Boolean);
  const res = writeFileSafe(
    agentFilePath(name, scope, paths),
    renderAgentMarkdown({
      name,
      description: input.description,
      tools: tools.length ? tools : undefined,
      mode,
      model: input.model?.trim() || undefined,
      prompt: input.prompt,
    }),
    overwrite,
  );
  return { ...res, name };
}

/**
 * @param {{ name: string, description: string, body: string }} input
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @param {boolean} [overwrite]
 * @returns {{ file: string, created: boolean, name: string }}
 */
export function createCustomSkill(input, scope, paths, overwrite = false) {
  const name = normalizeName(input.name);
  if (!LIBRARY_NAME_RE.test(name)) {
    throw new Error('Skill name must use a-z, 0-9, "-" or "_".');
  }
  if (!String(input.description || '').trim()) {
    throw new Error('Description is required: the agent uses it to decide when to load the skill.');
  }
  if (!String(input.body || '').trim()) {
    throw new Error('Skill instructions are required.');
  }
  const res = writeFileSafe(
    skillFilePath(name, scope, paths),
    renderSkillMarkdown({ name, description: input.description, body: input.body }),
    overwrite,
  );
  return { ...res, name };
}

/**
 * @param {LibraryPaths} paths
 * @returns {string[]}
 */
export function libraryRoots(paths) {
  const home = paths.home || os.homedir();
  const roots = [path.join(home, '.perplexicode'), path.join(home, '.claude')];
  if (paths.cwd) {
    roots.push(path.join(paths.cwd, '.perplexicode'), path.join(paths.cwd, '.claude'));
  }
  return roots.flatMap((root) => [path.join(root, 'agents'), path.join(root, 'skills')]);
}

/**
 * Deletes an installed subagent file or skill folder strictly within validated library roots.
 * Rejects symlinks or paths escaping the library roots.
 *
 * @param {'agent' | 'skill'} kind
 * @param {string} file
 * @param {LibraryPaths} paths
 * @returns {string}
 */
export function removeLibraryItem(kind, file, paths) {
  const resolved = path.resolve(file);
  const roots = libraryRoots(paths);
  const root = roots.find((entry) => resolved.startsWith(entry + path.sep));
  if (!root) {
    throw new Error('Refusing to delete a file outside the agents/skills folders.');
  }
  const realRoot = fs.existsSync(root) ? fs.realpathSync(root) : root;
  if (fs.existsSync(resolved)) {
    const lstat = fs.lstatSync(resolved);
    if (lstat.isSymbolicLink()) {
      throw new Error('Refusing to delete through a symlink.');
    }
    const realTarget = fs.realpathSync(resolved);
    if (!isInsideWorkspace(realRoot, realTarget)) {
      throw new Error('Refusing to delete a file outside the agents/skills folders.');
    }
  }
  if (kind === 'agent') {
    if (!resolved.endsWith('.md') || !root.endsWith(`${path.sep}agents`)) {
      throw new Error('Not a subagent file.');
    }
    fs.rmSync(resolved, { force: true });
    return resolved;
  }
  if (path.basename(resolved) !== 'SKILL.md' || !root.endsWith(`${path.sep}skills`)) {
    throw new Error('Not a SKILL.md file.');
  }
  const folder = path.dirname(resolved);
  if (path.dirname(folder) !== root) {
    throw new Error('Unexpected skill folder layout.');
  }
  fs.rmSync(folder, { recursive: true, force: true });
  return folder;
}

/**
 * Builds the UI snapshot of installed agents, skills, presets, and missing dependencies.
 * @param {LibraryPaths} paths
 * @param {unknown[]} [settingPresets]
 * @param {Record<string, unknown>} [skillOrigins]
 */
export function librarySnapshot(paths, settingPresets = [], skillOrigins = {}) {
  const home = paths.home || os.homedir();
  const cwd = paths.cwd;
  const agents = loadSubagents(cwd, home);
  const skills = loadSkills(cwd, home);
  const agentNames = new Map(agents.map((agent) => [agent.name, agent.scope]));
  const skillNames = new Map(skills.map((skill) => [skill.name, skill.scope]));
  const agentPresetIds = new Set(AGENT_PRESETS.map((entry) => entry.id));
  const skillPresetIds = new Set(SKILL_PRESETS.map((entry) => entry.id));
  return {
    workspace: cwd || null,
    agents: agents.map((agent) => ({
      name: agent.name,
      description: agent.description,
      mode: agent.mode,
      file: agent.file,
      scope: agent.scope,
      tools: agent.tools || null,
      preset: agentPresetIds.has(agent.name),
      untrusted: agent.untrusted,
    })),
    skills: skills.map((skill) => {
      const originKey = `${skill.scope}:${skill.name}`;
      return {
        name: skill.name,
        description: skill.description,
        file: skill.file,
        scope: skill.scope,
        preset: skillPresetIds.has(skill.name),
        origin: skillOrigins[originKey] || undefined,
        untrusted: skill.untrusted,
      };
    }),
    agentPresets: AGENT_PRESETS.map((preset) => ({
      id: preset.id,
      description: preset.description,
      mode: preset.mode,
      tools: preset.tools || null,
      tags: preset.tags,
      installed: agentNames.get(preset.id) || null,
    })),
    skillPresets: SKILL_PRESETS.map((preset) => ({
      id: preset.id,
      description: preset.description,
      tags: preset.tags,
      installed: skillNames.get(preset.id) || null,
    })),
    taskPresets: loadTaskPresets(paths, settingPresets).map((preset) => ({
      ...preset,
      missing: {
        agents: [...new Set([...(preset.requires?.agents || []), ...(preset.agent ? [preset.agent] : [])])]
          .filter((name) => !agentNames.has(name)),
        skills: (preset.requires?.skills || []).filter((name) => !skillNames.has(name)),
      },
    })),
  };
}

/**
 * High-level Desktop LibraryService orchestrating library refresh, CRUD, bundles, and task presets.
 */
export class LibraryService {
  /**
   * @param {{
   *   cwd?: string,
   *   home?: string,
   *   getSettingPresets?: () => unknown[],
   *   setSettingPresets?: (next: unknown[]) => Promise<void> | void,
   *   getSkillOrigins?: () => Record<string, unknown>,
   *   onRefresh?: (snapshot: ReturnType<typeof librarySnapshot>) => void,
   * }} [options]
   */
  constructor(options = {}) {
    this.cwd = options.cwd;
    this.home = options.home || os.homedir();
    this.getSettingPresets = options.getSettingPresets || (() => []);
    this.setSettingPresets = options.setSettingPresets || (() => {});
    this.getSkillOrigins = options.getSkillOrigins || (() => ({}));
    this.onRefresh = options.onRefresh;
    /** @type {ReturnType<typeof librarySnapshot> | null} */
    this.snapshot = null;
  }

  /** @returns {LibraryPaths} */
  get paths() {
    return { cwd: this.cwd, home: this.home };
  }

  /**
   * @param {LibraryScope} requested
   * @returns {LibraryScope}
   */
  resolveScope(requested) {
    if (requested === 'project' && !this.cwd) {
      throw new Error('Open a folder to install into the project, or choose "user" (Global).');
    }
    return requested === 'user' ? 'user' : 'project';
  }

  /** @returns {ReturnType<typeof librarySnapshot>} */
  refreshLibrary() {
    const snap = librarySnapshot(this.paths, this.getSettingPresets(), this.getSkillOrigins());
    this.snapshot = snap;
    if (this.onRefresh) {
      this.onRefresh(snap);
    }
    return snap;
  }

  /** @returns {ReturnType<typeof librarySnapshot>} */
  getLibrary() {
    return this.snapshot || this.refreshLibrary();
  }

  /**
   * Checks whether `file` is a registered library item inside the allowed roots.
   * @param {string} file
   * @returns {boolean}
   */
  isLibraryFile(file) {
    const resolved = path.resolve(file);
    const library = this.getLibrary();
    const known = library.agents.some((agent) => path.resolve(agent.file) === resolved)
      || library.skills.some((skill) => path.resolve(skill.file) === resolved);
    if (!known) return false;
    const roots = libraryRoots(this.paths);
    return roots.some((root) => resolved.startsWith(root + path.sep));
  }

  /**
   * Validates and reads a library file for opening in the editor.
   * @param {string} file
   * @returns {{ ok: true, file: string, content: string } | { ok: false, error: string }}
   */
  openLibraryFile(file) {
    if (!this.isLibraryFile(file)) {
      return { ok: false, error: 'Refusing to open a file that is not a valid library item.' };
    }
    try {
      const resolved = path.resolve(file);
      const lstat = fs.lstatSync(resolved);
      if (lstat.isSymbolicLink() || !lstat.isFile()) {
        return { ok: false, error: 'Library file must be a regular file, not a symlink.' };
      }
      const content = fs.readFileSync(resolved, 'utf8');
      return { ok: true, file: resolved, content };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /**
   * Installs a single built-in agent or skill preset.
   * @param {'agent' | 'skill'} kind
   * @param {string} id
   * @param {LibraryScope} requestedScope
   * @param {{ overwrite?: boolean }} [options]
   */
  installPreset(kind, id, requestedScope, options = {}) {
    const scope = this.resolveScope(requestedScope);
    const overwrite = Boolean(options.overwrite);
    try {
      const result = kind === 'agent'
        ? installAgentPreset(id, scope, this.paths, overwrite)
        : installSkillPreset(id, scope, this.paths, overwrite);
      const snapshot = this.refreshLibrary();
      return { ok: true, status: 'installed', kind, id, scope, ...result, snapshot };
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err)?.code === 'EEXIST') {
        return {
          ok: false,
          status: 'collision',
          code: 'EEXIST',
          kind,
          id,
          scope,
          file: /** @type {{ file?: string }} */ (err).file,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      return {
        ok: false,
        status: 'error',
        kind,
        id,
        scope,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Installs a bundle of built-in agent and skill presets with explicit partial-failure reporting.
   * @param {string[]} agents
   * @param {string[]} skills
   * @param {LibraryScope} requestedScope
   * @param {{ overwrite?: boolean }} [options]
   */
  installBundle(agents, skills, requestedScope, options = {}) {
    const scope = this.resolveScope(requestedScope);
    const overwrite = Boolean(options.overwrite);
    /** @type {Array<{ kind: 'agent' | 'skill', id: string, file: string }>} */
    const installed = [];
    /** @type {Array<{ kind: 'agent' | 'skill', id: string }>} */
    const skippedExisting = [];
    /** @type {Array<{ kind: 'agent' | 'skill', id: string, error: string }>} */
    const failed = [];

    for (const id of agents) {
      try {
        const res = installAgentPreset(id, scope, this.paths, overwrite);
        installed.push({ kind: 'agent', id, file: res.file });
      } catch (err) {
        if (/** @type {NodeJS.ErrnoException} */ (err)?.code === 'EEXIST') {
          skippedExisting.push({ kind: 'agent', id });
        } else {
          failed.push({ kind: 'agent', id, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }
    for (const id of skills) {
      try {
        const res = installSkillPreset(id, scope, this.paths, overwrite);
        installed.push({ kind: 'skill', id, file: res.file });
      } catch (err) {
        if (/** @type {NodeJS.ErrnoException} */ (err)?.code === 'EEXIST') {
          skippedExisting.push({ kind: 'skill', id });
        } else {
          failed.push({ kind: 'skill', id, error: err instanceof Error ? err.message : String(err) });
        }
      }
    }

    const snapshot = this.refreshLibrary();
    return {
      ok: failed.length === 0,
      partialFailure: failed.length > 0 && (installed.length > 0 || skippedExisting.length > 0),
      scope,
      installed,
      skippedExisting,
      failed,
      snapshot,
    };
  }

  /**
   * Creates a custom agent or skill.
   * @param {{
   *   kind: 'agent' | 'skill',
   *   name: string,
   *   description: string,
   *   body?: string,
   *   prompt?: string,
   *   tools?: string[] | string,
   *   mode?: string,
   *   model?: string,
   *   scope?: LibraryScope,
   *   overwrite?: boolean,
   * }} input
   */
  createLibraryItem(input) {
    const scope = this.resolveScope(input.scope === 'user' ? 'user' : 'project');
    const overwrite = Boolean(input.overwrite);
    try {
      let result;
      if (input.kind === 'skill') {
        result = createCustomSkill(
          { name: input.name, description: input.description, body: input.body ?? input.prompt ?? '' },
          scope,
          this.paths,
          overwrite,
        );
      } else {
        const tools = Array.isArray(input.tools)
          ? input.tools
          : String(input.tools || '').split(/,(?![^(]*\))/).map((entry) => entry.trim()).filter(Boolean);
        result = createCustomAgent(
          {
            name: input.name,
            description: input.description,
            tools,
            mode: input.mode,
            model: input.model,
            prompt: input.prompt ?? input.body ?? '',
          },
          scope,
          this.paths,
          overwrite,
        );
      }
      const snapshot = this.refreshLibrary();
      return { ok: true, status: 'created', kind: input.kind, scope, ...result, snapshot };
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err)?.code === 'EEXIST') {
        return {
          ok: false,
          status: 'collision',
          code: 'EEXIST',
          kind: input.kind,
          scope,
          file: /** @type {{ file?: string }} */ (err).file,
          error: err instanceof Error ? err.message : String(err),
        };
      }
      return {
        ok: false,
        status: 'error',
        kind: input.kind,
        scope,
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }

  /**
   * Removes an installed agent or skill after verifying it belongs to the library.
   * @param {'agent' | 'skill'} kind
   * @param {string} file
   * @returns {{ ok: boolean, removed?: string, error?: string, snapshot: ReturnType<typeof librarySnapshot> }}
   */
  removeLibraryItem(kind, file) {
    if (!this.isLibraryFile(file)) {
      const snapshot = this.refreshLibrary();
      return { ok: false, error: 'Refusing to delete a file outside the registered library.', snapshot };
    }
    try {
      const removed = removeLibraryItem(kind, file, this.paths);
      const snapshot = this.refreshLibrary();
      return { ok: true, removed, snapshot };
    } catch (err) {
      const snapshot = this.refreshLibrary();
      return { ok: false, error: err instanceof Error ? err.message : String(err), snapshot };
    }
  }

  /**
   * Prepares and optionally installs missing bundled dependencies for a task preset.
   * @param {string} id
   * @param {string} text
   * @param {{
   *   fullAuto?: boolean,
   *   installMissing?: 'project' | 'user' | 'none' | 'ask',
   *   expandMentions?: (t: string) => Promise<string> | string,
   * }} [options]
   */
  async runPreset(id, text, options = {}) {
    const library = this.getLibrary();
    const preset = library.taskPresets.find((entry) => entry.id === id);
    if (!preset) {
      return { ok: false, status: 'not_found', error: `Preset "${id}" not found.` };
    }
    const missingAgents = preset.missing.agents.filter((name) => library.agentPresets.some((entry) => entry.id === name));
    const missingSkills = preset.missing.skills.filter((name) => library.skillPresets.some((entry) => entry.id === name));
    let bundleResult = null;
    if (missingAgents.length + missingSkills.length > 0) {
      if (options.fullAuto && (!options.installMissing || options.installMissing === 'ask')) {
        const autoScope = this.cwd ? 'project' : 'user';
        bundleResult = this.installBundle(missingAgents, missingSkills, autoScope);
      } else if (options.installMissing === 'project' || options.installMissing === 'user') {
        bundleResult = this.installBundle(missingAgents, missingSkills, options.installMissing);
      } else if (!options.installMissing || options.installMissing === 'ask') {
        return {
          ok: false,
          status: 'needs_dependency_choice',
          preset,
          missing: { agents: missingAgents, skills: missingSkills },
        };
      }
    }
    const expandedText = options.expandMentions ? await options.expandMentions(text) : text;
    const prompt = applyPresetPrompt(preset, expandedText);
    const mode = MODES.some((entry) => entry.slug === preset.mode) ? preset.mode : 'code';
    return {
      ok: true,
      status: 'ready',
      preset,
      mode,
      agent: preset.agent,
      prompt,
      bundleResult,
    };
  }

  /**
   * Saves a custom task preset into project presets.json or user settings, scrubbing any secrets.
   * @param {Record<string, unknown>} raw
   * @param {LibraryScope} [requestedScope]
   */
  async saveTaskPreset(raw, requestedScope = 'user') {
    if (hasSecretFieldName(raw)) {
      return { ok: false, error: 'Secrets cannot be saved in task presets.' };
    }
    const title = String(raw.title || '').trim();
    const prompt = String(raw.prompt || '');
    if (!title || !prompt.trim()) {
      return { ok: false, error: 'A preset needs a title and a prompt.' };
    }
    if (requestedScope === 'project') {
      const scope = this.resolveScope('project');
      const preset = savePresetToFile(raw, scope, this.paths);
      const snapshot = this.refreshLibrary();
      return { ok: true, preset, snapshot };
    }
    const preset = sanitizePreset(raw, 'user');
    if (!preset) {
      return { ok: false, error: 'A preset needs a title and a prompt.' };
    }
    const targetId = normalizeName(String(raw.id || title));
    const current = (this.getSettingPresets() || []).filter((entry) => {
      const rec = /** @type {Record<string, unknown>} */ (entry && typeof entry === 'object' ? entry : {});
      return normalizeName(String(rec.id || rec.title || '')) !== targetId;
    });
    const { source: _s, icon: _i, ...stored } = preset;
    void _s;
    void _i;
    await this.setSettingPresets([...current, stored]);
    const snapshot = this.refreshLibrary();
    return { ok: true, preset, snapshot };
  }

  /**
   * Deletes a custom task preset from project or user storage.
   * @param {string} id
   * @param {'user' | 'project' | 'builtin'} [source]
   */
  async deleteTaskPreset(id, source = 'user') {
    if (source === 'builtin') {
      return { ok: false, deleted: false, error: 'Built-in presets cannot be deleted.' };
    }
    let deleted = false;
    if (source === 'project') {
      deleted = deletePresetFromFile(id, 'project', this.paths);
    } else {
      const current = this.getSettingPresets() || [];
      const next = current.filter((entry) => {
        const rec = /** @type {Record<string, unknown>} */ (entry && typeof entry === 'object' ? entry : {});
        return normalizeName(String(rec.id || rec.title || '')) !== id;
      });
      if (next.length !== current.length) {
        await this.setSettingPresets(next);
        deleted = true;
      } else {
        deleted = deletePresetFromFile(id, 'user', this.paths);
      }
    }
    const snapshot = this.refreshLibrary();
    return { ok: deleted, deleted, snapshot };
  }

  /**
   * Builds untrusted session context for @perkilo/context / @perkilo/agent.
   * @param {{ includeAgents?: boolean }} [options]
   */
  buildSessionContext(options = {}) {
    return formatSessionContext(this.cwd, { home: this.home, includeAgents: options.includeAgents });
  }
}

export { BUILTIN_TASK_PRESETS };
