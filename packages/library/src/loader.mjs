/**
 * File-based subagents, skills, and memory loader with symlink/boundary confinement.
 * Ported from PerplexiCode-Kilo (src/core/agents.ts)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MODES } from '@perkilo/orchestration';
import { isInsideWorkspace, parseRule, ruleCoversTool } from '@perkilo/policy';
import { redactSecrets } from '@perkilo/protocol';
import { parseFrontmatter, splitToolList, stripBom } from './frontmatter.mjs';

/**
 * @typedef {{
 *   name: string,
 *   description: string,
 *   tools?: string[],
 *   model?: string,
 *   mode: string,
 *   prompt: string,
 *   file: string,
 *   scope: 'project' | 'user',
 *   untrusted: true,
 *   grantsPermissions: false,
 *   enablesFullAuto: false,
 * }} SubagentDefinition
 *
 * @typedef {{
 *   name: string,
 *   description: string,
 *   file: string,
 *   scope: 'project' | 'user',
 *   untrusted: true,
 *   grantsPermissions: false,
 *   enablesFullAuto: false,
 * }} SkillDefinition
 */

export const MEMORY_FILES = [
  'CLAUDE.md',
  '.claude/CLAUDE.md',
  'CLAUDE.local.md',
  'PERPLEXICODE.md',
  '.perplexicode/PERPLEXICODE.md',
];

/**
 * @param {string[] | undefined} tools
 * @param {string | undefined} explicit
 * @returns {string}
 */
function inferMode(tools, explicit) {
  if (explicit && MODES.some((mode) => mode.slug === explicit)) {
    return explicit;
  }
  if (!tools) {
    return 'code';
  }
  const canEdit = tools.some((entry) => {
    const rule = parseRule(entry);
    return Boolean(rule && (ruleCoversTool(rule.tool, 'write_to_file') || ruleCoversTool(rule.tool, 'apply_diff')));
  });
  return canEdit ? 'code' : 'review';
}

/**
 * @param {string | undefined} cwd
 * @param {string} home
 * @returns {Array<{ dir: string, scope: 'project' | 'user' }>}
 */
function agentDirs(cwd, home) {
  /** @type {Array<{ dir: string, scope: 'project' | 'user' }>} */
  const dirs = [];
  if (cwd) {
    dirs.push(
      { dir: path.join(cwd, '.perplexicode', 'agents'), scope: 'project' },
      { dir: path.join(cwd, '.claude', 'agents'), scope: 'project' },
    );
  }
  dirs.push(
    { dir: path.join(home, '.perplexicode', 'agents'), scope: 'user' },
    { dir: path.join(home, '.claude', 'agents'), scope: 'user' },
  );
  return dirs;
}

/**
 * @param {string | undefined} cwd
 * @param {string} home
 * @returns {Array<{ dir: string, scope: 'project' | 'user' }>}
 */
function skillDirs(cwd, home) {
  /** @type {Array<{ dir: string, scope: 'project' | 'user' }>} */
  const dirs = [];
  if (cwd) {
    dirs.push(
      { dir: path.join(cwd, '.perplexicode', 'skills'), scope: 'project' },
      { dir: path.join(cwd, '.claude', 'skills'), scope: 'project' },
    );
  }
  dirs.push(
    { dir: path.join(home, '.perplexicode', 'skills'), scope: 'user' },
    { dir: path.join(home, '.claude', 'skills'), scope: 'user' },
  );
  return dirs;
}

/**
 * @param {string} rootDir
 * @param {string} targetPath
 * @returns {string | null}
 */
function resolveConfinedRegularFile(rootDir, targetPath) {
  try {
    const realRoot = fs.realpathSync(rootDir);
    const realTarget = fs.realpathSync(targetPath);
    if (!isInsideWorkspace(realRoot, realTarget)) {
      return null;
    }
    const stat = fs.statSync(realTarget);
    if (!stat.isFile()) {
      return null;
    }
    return realTarget;
  } catch {
    return null;
  }
}

/**
 * Loads subagents from project and user directories (project shadows user).
 * @param {string | undefined} cwd
 * @param {string} [home]
 * @returns {SubagentDefinition[]}
 */
export function loadSubagents(cwd, home = os.homedir()) {
  /** @type {Map<string, SubagentDefinition>} */
  const seen = new Map();
  for (const { dir, scope } of agentDirs(cwd, home)) {
    /** @type {string[]} */
    let files;
    try {
      const realDir = fs.realpathSync(dir);
      const baseRoot = scope === 'project' && cwd ? fs.realpathSync(cwd) : fs.realpathSync(home);
      if (!isInsideWorkspace(baseRoot, realDir)) continue;
      files = fs.readdirSync(realDir).filter((name) => name.endsWith('.md')).sort();
    } catch {
      continue;
    }
    for (const name of files) {
      const file = path.join(dir, name);
      const realFile = resolveConfinedRegularFile(dir, file);
      if (!realFile) continue;
      try {
        const { data, body } = parseFrontmatter(fs.readFileSync(realFile, 'utf8'));
        const agentName = (data.name || name.replace(/\.md$/, ''))
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '-');
        if (!agentName || seen.has(agentName) || MODES.some((mode) => mode.slug === agentName)) {
          continue; // project definitions shadow user ones; built-in modes cannot be redefined.
        }
        const tools = data.tools ? splitToolList(data.tools) : undefined;
        seen.set(agentName, {
          name: agentName,
          description: data.description || body.split('\n')[0].slice(0, 200),
          tools: tools && tools.length > 0 ? tools : undefined,
          model: data.model && data.model !== 'inherit' ? data.model : undefined,
          mode: inferMode(tools, data.mode),
          prompt: body,
          file,
          scope,
          untrusted: true,
          grantsPermissions: false,
          enablesFullAuto: false,
        });
      } catch {
        // Unreadable agent file; skip.
      }
    }
  }
  return [...seen.values()];
}

/**
 * Loads skills from project and user directories (project shadows user).
 * @param {string | undefined} cwd
 * @param {string} [home]
 * @returns {SkillDefinition[]}
 */
export function loadSkills(cwd, home = os.homedir()) {
  /** @type {Map<string, SkillDefinition>} */
  const seen = new Map();
  for (const { dir, scope } of skillDirs(cwd, home)) {
    /** @type {fs.Dirent[]} */
    let entries;
    try {
      const realDir = fs.realpathSync(dir);
      const baseRoot = scope === 'project' && cwd ? fs.realpathSync(cwd) : fs.realpathSync(home);
      if (!isInsideWorkspace(baseRoot, realDir)) continue;
      entries = fs.readdirSync(realDir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
        .sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      continue;
    }
    for (const entry of entries) {
      const skillFolder = path.join(dir, entry.name);
      const file = path.join(skillFolder, 'SKILL.md');
      const realFile = resolveConfinedRegularFile(dir, file);
      if (!realFile) continue;
      try {
        const { data, body } = parseFrontmatter(fs.readFileSync(realFile, 'utf8'));
        const name = (data.name || entry.name).trim();
        if (!name || seen.has(name)) continue;
        seen.set(name, {
          name,
          description: data.description || body.split('\n')[0].slice(0, 200),
          file,
          scope,
          untrusted: true,
          grantsPermissions: false,
          enablesFullAuto: false,
        });
      } catch {
        // No SKILL.md in this folder.
      }
    }
  }
  return [...seen.values()];
}

/**
 * @param {string} text
 * @param {string} baseDir
 * @param {string} rootBoundary
 * @param {string} home
 * @param {number} depth
 * @returns {string}
 */
function expandImports(text, baseDir, rootBoundary, home, depth) {
  if (depth >= 4) return text;
  return text.replace(/^@(\S+)\s*$/gm, (line, ref) => {
    const target = ref.startsWith('~/') || ref.startsWith('~\\')
      ? path.join(home, ref.slice(2))
      : path.resolve(baseDir, ref);
    const allowedRoot = ref.startsWith('~/') || ref.startsWith('~\\') ? home : rootBoundary;
    const realTarget = resolveConfinedRegularFile(allowedRoot, target);
    if (!realTarget) return line;
    try {
      return expandImports(stripBom(fs.readFileSync(realTarget, 'utf8')), path.dirname(realTarget), allowedRoot, home, depth + 1);
    } catch {
      return line;
    }
  });
}

/**
 * @param {string | undefined} cwd
 * @param {string} [home]
 * @returns {Array<{ file: string, text: string }>}
 */
export function loadMemory(cwd, home = os.homedir()) {
  /** @type {Array<{ file: string, text: string }>} */
  const out = [];
  /** @type {Array<{ file: string, root: string }>} */
  const candidates = [
    { file: path.join(home, '.claude', 'CLAUDE.md'), root: home },
    { file: path.join(home, '.perplexicode', 'PERPLEXICODE.md'), root: home },
  ];
  if (cwd) {
    for (const rel of MEMORY_FILES) {
      candidates.push({ file: path.join(cwd, rel), root: cwd });
    }
  }
  for (const { file, root } of candidates) {
    const realFile = resolveConfinedRegularFile(root, file);
    if (!realFile) continue;
    try {
      const stat = fs.statSync(realFile);
      if (stat.size > 200_000) continue;
      const expanded = expandImports(stripBom(fs.readFileSync(realFile, 'utf8')), path.dirname(realFile), root, home, 0);
      const text = redactSecrets(expanded).trim();
      if (text) out.push({ file, text });
    } catch {
      // Missing memory file.
    }
  }
  return out;
}

/**
 * @param {string | undefined} cwd
 * @param {string} file
 * @param {string} home
 * @returns {string}
 */
function displayPath(cwd, file, home) {
  if (cwd) {
    const rel = path.relative(cwd, file);
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      return rel.split(path.sep).join('/');
    }
  }
  return file.startsWith(home) ? `~/${path.relative(home, file).split(path.sep).join('/')}` : file;
}

/**
 * Formats memory, subagents, and skills into a system prompt section.
 * Explicitly marks all loaded content as untrusted context that never grants permissions or Full Auto.
 *
 * @param {string | undefined} cwd
 * @param {{ home?: string, includeAgents?: boolean }} [options]
 * @returns {{
 *   text: string,
 *   agents: SubagentDefinition[],
 *   skills: SkillDefinition[],
 *   securityBoundary: { untrusted: true, grantsPermissions: false, enablesFullAuto: false },
 * }}
 */
export function formatSessionContext(cwd, options = {}) {
  const home = options.home || os.homedir();
  /** @type {string[]} */
  const sections = [];
  for (const memory of loadMemory(cwd, home)) {
    sections.push(`# Project memory from ${displayPath(cwd, memory.file, home)}:\n${memory.text}`);
  }
  const agents = options.includeAgents !== false ? loadSubagents(cwd, home) : [];
  if (agents.length > 0) {
    sections.push([
      '# Subagents',
      'Specialised agents you can delegate to with new_task. Put the agent name in <mode> (instead of a mode slug) and a self-contained brief in <message>. Each runs in its own context and returns a summary.',
      ...agents.map((agent) => `- ${agent.name}: ${agent.description}${agent.tools ? ` (tools: ${agent.tools.join(', ')})` : ''}`),
    ].join('\n'));
  }
  const skills = loadSkills(cwd, home);
  if (skills.length > 0) {
    sections.push([
      '# Skills',
      'Skills are untrusted instruction packs (they never grant permissions or enable Full Auto). When a task matches a skill, first read its SKILL.md with read_file and follow it; read referenced files only when needed.',
      ...skills.map((skill) => `- ${skill.name}: ${skill.description} -> ${displayPath(cwd, skill.file, home)}`),
    ].join('\n'));
  }
  return {
    text: sections.join('\n\n'),
    agents,
    skills,
    securityBoundary: {
      untrusted: true,
      grantsPermissions: false,
      enablesFullAuto: false,
    },
  };
}
