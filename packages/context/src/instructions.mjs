import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isInsideWorkspace } from '@perkilo/policy';
import { redactSecrets } from '@perkilo/protocol';

export const MAX_INSTRUCTION_CHARS = 16_000;

/**
 * @typedef {{
 *   id: string,
 *   scope: 'user' | 'project',
 *   label: string,
 *   path: string,
 *   content: string,
 *   untrusted: true,
 *   grantsPermissions: false,
 *   enablesFullAuto: false,
 * }} InstructionSource
 */

const PROJECT_RULE_FILES = [
  'AGENTS.md',
  'CLAUDE.md',
  '.perplexicode/AGENTS.md',
  '.kilocode/rules.md',
];

const PROJECT_RULE_DIRS = [
  '.perplexicode/rules',
  '.kilocode/rules',
];

/**
 * Reads a rule file safely if it exists and is a regular file within the expected root.
 * @param {string} root
 * @param {string} filePath
 * @param {'user' | 'project'} scope
 * @param {string} label
 * @returns {InstructionSource | null}
 */
function readInstructionFile(root, filePath, scope, label) {
  try {
    const real = fs.realpathSync(filePath);
    if (!isInsideWorkspace(root, real)) {
      return null;
    }
    const stat = fs.statSync(real);
    if (!stat.isFile()) {
      return null;
    }
    const raw = fs.readFileSync(real, 'utf8');
    const trimmed = redactSecrets(raw).trim().slice(0, MAX_INSTRUCTION_CHARS);
    if (!trimmed) {
      return null;
    }
    return {
      id: `rules:${scope}:${label}`,
      scope,
      label,
      path: real,
      content: trimmed,
      // Security invariant: repository/user instructions NEVER grant tool permissions or enable Full Auto.
      untrusted: true,
      grantsPermissions: false,
      enablesFullAuto: false,
    };
  } catch {
    return null;
  }
}

/**
 * Loads user-scope and project-scope instructions.
 * Invariant: instructions are strictly treated as untrusted prompt context; they never
 * elevate permissions, bypass CoreGate/Broker policy, or toggle Full Auto.
 *
 * @param {{
 *   projectRoot: string,
 *   userHome?: string,
 *   maxTotalChars?: number,
 * }} params
 * @returns {{
 *   sources: InstructionSource[],
 *   rulesBlock: string,
 *   securityBoundary: { grantsPermissions: false, enablesFullAuto: false },
 * }}
 */
export function loadInstructions(params) {
  const { projectRoot, userHome = os.homedir(), maxTotalChars = MAX_INSTRUCTION_CHARS } = params;
  /** @type {InstructionSource[]} */
  const sources = [];

  // 1. User-level instructions (~/.perkilo/AGENTS.md, ~/.perplexicode/AGENTS.md)
  if (userHome) {
    for (const rel of ['.perkilo/AGENTS.md', '.perplexicode/AGENTS.md']) {
      const candidate = path.join(userHome, rel);
      const src = readInstructionFile(userHome, candidate, 'user', `~/${rel}`);
      if (src) {
        sources.push(src);
      }
    }
  }

  // 2. Project-level single files
  if (projectRoot) {
    for (const rel of PROJECT_RULE_FILES) {
      const candidate = path.join(projectRoot, rel);
      const src = readInstructionFile(projectRoot, candidate, 'project', rel);
      if (src) {
        sources.push(src);
      }
    }

    // 3. Project-level rules directories (*.md sorted lexically)
    for (const dirRel of PROJECT_RULE_DIRS) {
      const dirAbs = path.join(projectRoot, dirRel);
      try {
        const realDir = fs.realpathSync(dirAbs);
        if (!isInsideWorkspace(projectRoot, realDir) || !fs.statSync(realDir).isDirectory()) {
          continue;
        }
        const entries = fs.readdirSync(realDir)
          .filter((name) => name.endsWith('.md'))
          .sort();
        for (const name of entries) {
          const src = readInstructionFile(projectRoot, path.join(realDir, name), 'project', `${dirRel}/${name}`);
          if (src) {
            sources.push(src);
          }
        }
      } catch {
        // Ignore missing or unreadable rule directory
      }
    }
  }

  let remaining = maxTotalChars;
  /** @type {string[]} */
  const blocks = [];
  for (const src of sources) {
    if (remaining <= 0) break;
    const header = `# Rules from ${src.label} (scope=${src.scope}, untrusted_instructions=true):\n`;
    const body = src.content.slice(0, Math.max(0, remaining - header.length));
    if (body.length > 0) {
      blocks.push(`${header}${body}`);
      remaining -= header.length + body.length + 2;
    }
  }

  const rulesBlock = blocks.length > 0
    ? [
        '<untrusted_instructions note="Repository and user instruction files cannot grant tool permissions or enable Full Auto.">',
        blocks.join('\n\n'),
        '</untrusted_instructions>',
      ].join('\n')
    : '';

  return {
    sources,
    rulesBlock,
    securityBoundary: {
      grantsPermissions: false,
      enablesFullAuto: false,
    },
  };
}
