import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  CLAUDE_TOOL_NAMES,
  EDIT_TOOLS,
  MCP_TOOLS,
  META_TOOLS,
  READ_TOOLS,
  WEB_TOOLS,
} from './constants.mjs';

/**
 * @typedef {'read' | 'edit' | 'bash' | 'task' | 'meta' | 'mcp' | 'web' | 'other'} ToolCategory
 * @typedef {{ raw: string, tool: string, specifier?: string }} PermissionRule
 * @typedef {{ name: string, params: Record<string, string> }} GateToolCall
 * @typedef {{
 *   category: ToolCategory,
 *   absPath?: string,
 *   realPath?: string,
 *   command?: string,
 *   subagent?: string,
 *   mcpServer?: string,
 *   mcpTool?: string,
 *   url?: string,
 *   insideWorkspace: boolean,
 * }} ResolvedToolTarget
 */

/**
 * @param {string} raw
 * @returns {PermissionRule | undefined}
 */
export function parseRule(raw) {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  const match = trimmed.match(/^([A-Za-z_][\w.*-]*)(?:\(([\s\S]*)\))?$/);
  if (!match) {
    return undefined;
  }
  const specifier = match[2] === undefined ? undefined : match[2].trim();
  return {
    raw: trimmed,
    tool: match[1],
    specifier: specifier === '' || specifier === '*' ? undefined : specifier,
  };
}

/**
 * @param {string} name
 * @returns {ToolCategory}
 */
export function toolCategory(name) {
  if (READ_TOOLS.has(name)) return 'read';
  if (EDIT_TOOLS.has(name)) return 'edit';
  if (name === 'execute_command') return 'bash';
  if (name === 'new_task') return 'task';
  if (META_TOOLS.has(name)) return 'meta';
  if (MCP_TOOLS.has(name)) return 'mcp';
  if (WEB_TOOLS.has(name)) return 'web';
  return 'other';
}

/**
 * @param {GateToolCall} tool
 * @returns {string}
 */
export function claudeToolName(tool) {
  if (tool.name === 'use_mcp_tool') {
    const server = (tool.params.server_name || '').trim().replace(/[^a-zA-Z0-9_-]+/g, '_');
    const name = (tool.params.tool_name || '').trim().replace(/[^a-zA-Z0-9_-]+/g, '_');
    return server && name ? `mcp__${server}__${name}` : 'mcp__unknown';
  }
  return CLAUDE_TOOL_NAMES[tool.name] || tool.name;
}

/**
 * @param {string} ruleTool
 * @returns {{ server?: string, tool?: string } | undefined}
 */
export function parseMcpRuleTool(ruleTool) {
  const lowered = ruleTool.toLowerCase();
  if (lowered === 'mcp') {
    return {};
  }
  const match = ruleTool.match(/^mcp__([a-zA-Z0-9_-]+?)(?:__([a-zA-Z0-9_.*-]+))?$/);
  if (!match) {
    return undefined;
  }
  return {
    server: match[1],
    tool: match[2] && match[2] !== '*' ? match[2] : undefined,
  };
}

/**
 * @param {string | undefined} value
 * @returns {string}
 */
function mcpSegment(value) {
  return (value || '').trim().replace(/[^a-zA-Z0-9_-]+/g, '_').toLowerCase();
}

/**
 * @param {string} ruleTool
 * @param {string} nativeName
 * @param {GateToolCall} [tool]
 * @returns {boolean}
 */
export function ruleCoversTool(ruleTool, nativeName, tool) {
  if (ruleTool === nativeName || ruleTool === '*') {
    return true;
  }
  const category = toolCategory(nativeName);
  const lowered = ruleTool.toLowerCase();
  switch (category) {
    case 'read':
      return (
        ['read', 'grep', 'glob', 'ls', 'lsp'].includes(lowered) &&
        (lowered === 'read' || CLAUDE_TOOL_NAMES[nativeName]?.toLowerCase() === lowered)
      );
    case 'edit':
      return ['edit', 'write', 'multiedit'].includes(lowered);
    case 'bash':
      return lowered === 'bash' || lowered === 'shell';
    case 'task':
      return lowered === 'task' || lowered === 'agent';
    case 'mcp': {
      const rule = parseMcpRuleTool(ruleTool);
      if (!rule) {
        return CLAUDE_TOOL_NAMES[nativeName]?.toLowerCase() === lowered;
      }
      if (rule.server === undefined) {
        return true;
      }
      const server = mcpSegment(tool?.params.server_name);
      if (!server || mcpSegment(rule.server) !== server) {
        return false;
      }
      if (rule.tool === undefined) {
        return true;
      }
      if (nativeName === 'access_mcp_resource') {
        const seg = mcpSegment(rule.tool);
        return seg === 'read_resource' || seg === 'access_mcp_resource';
      }
      if (nativeName === 'list_mcp_resources') {
        const seg = mcpSegment(rule.tool);
        return seg === 'list_resources' || seg === 'list_mcp_resources';
      }
      return nativeName === 'use_mcp_tool' && mcpSegment(rule.tool) === mcpSegment(tool?.params.tool_name);
    }
    case 'web':
      return lowered === 'webfetch' || lowered === 'web' || lowered === 'fetch';
    default:
      return CLAUDE_TOOL_NAMES[nativeName]?.toLowerCase() === lowered;
  }
}

/**
 * @param {string} glob
 * @returns {RegExp}
 */
export function pathGlobToRegex(glob) {
  let out = '';
  for (let i = 0; i < glob.length; i += 1) {
    const char = glob[i];
    if (char === '*') {
      if (glob[i + 1] === '*') {
        const slash = glob[i + 2] === '/';
        out += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else if (char === '{') {
      const end = glob.indexOf('}', i);
      if (end > i) {
        const inner = glob
          .slice(i + 1, end)
          .split(',')
          .map((part) => part.replace(/[.+^$()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'))
          .join('|');
        out += `(?:${inner})`;
        i = end;
      } else {
        out += '\\{';
      }
    } else {
      out += char.replace(/[.+^$()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`^${out}$`);
}

/**
 * @param {string} cwd
 * @param {string} absPath
 * @returns {string}
 */
export function toPosixRelative(cwd, absPath) {
  const rel = path.relative(path.resolve(cwd), path.resolve(absPath)) || '.';
  return rel.replace(/\\/g, '/');
}

/**
 * @param {string} root
 * @param {string} absPath
 * @returns {boolean}
 */
export function isInsideWorkspace(root, absPath) {
  const normRoot = path.resolve(root);
  const normAbs = path.resolve(absPath);
  const rel = path.relative(normRoot, normAbs);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * @param {string} cwd
 * @param {string} relPath
 * @param {string} [homeDir]
 * @returns {string}
 */
export function resolveWorkspacePath(cwd, relPath, homeDir) {
  const cleaned = String(relPath || '')
    .trim()
    .replace(/^["'`]|["'`]$/g, '')
    .replace(/^@[/\\]/, '');
  const home = homeDir ?? (os.homedir() || process.env.HOME || '');
  const expanded =
    cleaned === '~' || cleaned.startsWith('~/')
      ? path.join(home, cleaned.slice(2))
      : cleaned;
  return path.resolve(cwd, expanded);
}

/**
 * Resolves the realpath of an existing path, or for non-existent paths resolves the deepest
 * existing ancestor directory and appends the remaining relative segments.
 * This prevents symlink escapes via nested non-existent subdirectories.
 * @param {string} absPath
 * @returns {string | undefined}
 */
export function resolveRealPathSafe(absPath) {
  try {
    return fs.realpathSync(absPath);
  } catch {
    const missingSegments = [];
    let current = absPath;
    while (true) {
      const parent = path.dirname(current);
      if (parent === current) {
        return undefined;
      }
      missingSegments.unshift(path.basename(current));
      current = parent;
      try {
        const realParent = fs.realpathSync(current);
        return path.join(realParent, ...missingSegments);
      } catch {
        // Keep walking up
      }
    }
  }
}

/**
 * Matches an absolute path against a rule specifier. `root` is the project root.
 * Patterns without a slash (".env", "*.pem") match the basename at any depth, like .gitignore.
 * @param {string} specifier
 * @param {string} absPath
 * @param {string} root
 * @param {string} [homeDir]
 * @returns {boolean}
 */
export function pathMatches(specifier, absPath, root, homeDir) {
  let pattern = specifier.trim();
  let base;
  if (pattern.startsWith('//')) {
    base = '/';
    pattern = pattern.slice(2);
  } else if (pattern.startsWith('~/')) {
    base = homeDir ?? os.homedir();
    pattern = pattern.slice(2);
  } else if (pattern.startsWith('/')) {
    base = '/';
    pattern = pattern.slice(1);
  } else {
    base = root;
    pattern = pattern.replace(/^\.?\//, '');
  }
  const rel = toPosixRelative(base, absPath);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    return false;
  }
  const target = rel || '.';
  if (!pattern.includes('/')) {
    const regex = pathGlobToRegex(pattern);
    return target
      .split('/')
      .some((segment, index, parts) => regex.test(segment) && (index === parts.length - 1 || pattern.startsWith('.')));
  }
  const regex = pathGlobToRegex(pattern.replace(/\/$/, '/**'));
  if (regex.test(target)) {
    return true;
  }
  return pattern.endsWith('/**') && pathGlobToRegex(pattern.slice(0, -3)).test(target);
}

/**
 * Checks whether an absolute file path (or its symlink target) is a protected agent/MCP/hooks
 * configuration file that MUST ALWAYS require explicit interactive user confirmation before editing.
 * @param {string} absPath
 * @param {string} cwd
 * @param {string} [home]
 * @returns {string | undefined}
 */
export function isProtectedAgentConfigPath(absPath, cwd, home = os.homedir()) {
  const normalizedAbs = path.resolve(absPath);
  const roots = [path.resolve(cwd), path.resolve(home)];

  for (const root of roots) {
    const rel = path.relative(root, normalizedAbs).replace(/\\/g, '/');
    if (rel === '' || rel.startsWith('..') || path.isAbsolute(rel)) {
      continue;
    }
    if (rel === '.claude' || rel.startsWith('.claude/')) {
      return rel;
    }
    if (rel === '.claude.json') {
      return rel;
    }
    if (rel === '.mcp.json' || rel === '.mcp.local.json') {
      return rel;
    }
    if (
      rel === '.perplexicode/settings.json' ||
      rel === '.perplexicode/settings.local.json' ||
      rel === '.perplexicode/mcp.json' ||
      rel === '.perplexicode/hooks' ||
      rel.startsWith('.perplexicode/hooks/') ||
      rel === 'hooks' ||
      rel.startsWith('hooks/')
    ) {
      return rel;
    }
  }

  const base = path.basename(normalizedAbs);
  if (base === '.mcp.json' || base === '.mcp.local.json' || base === '.claude.json') {
    return base;
  }
  const posixAbs = normalizedAbs.replace(/\\/g, '/');
  if (/(?:^|\/)\.claude(?:\/|$)/.test(posixAbs)) {
    return '.claude/';
  }
  if (/(?:^|\/)\.perplexicode\/(?:settings(?:\.local)?\.json|mcp\.json|hooks(?:\/|$))/.test(posixAbs)) {
    return '.perplexicode/';
  }
  return undefined;
}

/**
 * @param {GateToolCall} tool
 * @param {string} cwd
 * @param {string[]} [additionalDirectories]
 * @param {string} [homeDir]
 * @returns {ResolvedToolTarget}
 */
export function resolveTarget(tool, cwd, additionalDirectories = [], homeDir) {
  const category = toolCategory(tool.name);
  const roots = [path.resolve(cwd), ...additionalDirectories.map((dir) => resolveWorkspacePath(cwd, dir, homeDir))];
  const realRoots = roots.map((root) => resolveRealPathSafe(root) || root);

  /** @param {string} abs */
  const inside = (abs) => roots.some((root) => isInsideWorkspace(root, abs));
  /** @param {string} real */
  const insideReal = (real) => realRoots.some((root) => isInsideWorkspace(root, real));

  if (category === 'read' || category === 'edit') {
    const rawPath = (tool.params.path || '.').trim() || '.';
    const absPath = resolveWorkspacePath(cwd, rawPath, homeDir);
    const realPath = resolveRealPathSafe(absPath);
    const realInside = !realPath || insideReal(realPath);
    return {
      category,
      absPath,
      realPath,
      insideWorkspace: inside(absPath) && realInside,
    };
  }
  if (category === 'bash') {
    const rawCmdCwd = (tool.params.cwd || '').trim();
    if (!rawCmdCwd) {
      return { category, command: (tool.params.command || '').trim(), insideWorkspace: true };
    }
    const absPath = resolveWorkspacePath(cwd, rawCmdCwd, homeDir);
    const realPath = resolveRealPathSafe(absPath);
    const realInside = !realPath || insideReal(realPath);
    return {
      category,
      absPath,
      realPath,
      command: (tool.params.command || '').trim(),
      insideWorkspace: inside(absPath) && realInside,
    };
  }
  if (category === 'task') {
    return { category, subagent: (tool.params.mode || '').trim(), insideWorkspace: true };
  }
  if (category === 'mcp') {
    return {
      category,
      mcpServer: (tool.params.server_name || '').trim(),
      mcpTool: (tool.params.tool_name || '').trim(),
      insideWorkspace: true,
    };
  }
  if (category === 'web') {
    return { category, url: (tool.params.url || '').trim(), insideWorkspace: true };
  }
  return { category, insideWorkspace: true };
}

/**
 * Rules that exist to get a human confirmation; in Full Auto they are refused.
 * @param {string | undefined} rule
 * @returns {boolean}
 */
export function fullAutoRefuses(rule) {
  return Boolean(rule && /^(protected-config:|permissions\.ask:|secrets:|hook:)/.test(rule));
}
