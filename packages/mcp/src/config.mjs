import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { atomicWriteFileSync } from '@perkilo/storage';
import { MCP_ERROR_CODES, McpError } from './errors.mjs';

export const MCP_CONFIG_VERSION = 1;

/**
 * @typedef {'stdio' | 'http' | 'sse'} McpTransportType
 * @typedef {'user' | 'project' | 'local' | 'cli'} McpServerScope
 *
 * @typedef {{
 *   name: string,
 *   type: McpTransportType,
 *   command?: string,
 *   args?: string[],
 *   env?: Record<string, string>,
 *   cwd?: string,
 *   url?: string,
 *   headers?: Record<string, string>,
 *   oauth?: import('./oauth.mjs').McpOAuthConfig,
 *   timeoutSec?: number,
 *   disabled?: boolean,
 *   scope: McpServerScope,
 *   sourceFile: string,
 *   configVersion: number,
 * }} McpServerConfig
 *
 * @typedef {{
 *   name: string,
 *   type: McpTransportType,
 *   command?: string,
 *   args?: string[],
 *   cwd?: string,
 *   url?: string,
 *   envKeys: string[],
 *   headerKeys: string[],
 *   hasAuthorizationHeader: boolean,
 *   hasOAuthConfig: boolean,
 *   oauthScopes?: string[],
 *   timeoutSec?: number,
 *   disabled: boolean,
 *   scope: McpServerScope,
 *   sourceFile: string,
 *   configVersion: number,
 * }} SafeMcpServerConfigDto
 */

/**
 * Expands Claude Code style `${VAR}` / `${VAR:-fallback}` placeholders.
 * @param {string} value
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {string}
 */
export function expandMcpEnv(value, env = process.env) {
  return value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g, (_match, name, fallback) => {
    const current = env[name];
    if (current !== undefined && current !== '') {
      return current;
    }
    return fallback !== undefined ? fallback : '';
  });
}

/**
 * @param {Record<string, unknown> | undefined} input
 * @param {NodeJS.ProcessEnv} env
 * @returns {Record<string, string> | undefined}
 */
function expandStringMap(input, env) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return undefined;
  }
  /** @type {Record<string, string>} */
  const out = {};
  for (const [k, v] of Object.entries(input)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      out[k] = expandMcpEnv(String(v), env);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * @param {string} name
 * @param {unknown} raw
 * @param {McpServerScope} scope
 * @param {string} sourceFile
 * @param {NodeJS.ProcessEnv} env
 * @returns {McpServerConfig | undefined}
 */
function parseServerEntry(name, raw, scope, sourceFile, env) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return undefined;
  }
  const obj = /** @type {Record<string, unknown>} */ (raw);
  const rawType = typeof obj.type === 'string'
    ? obj.type.trim().toLowerCase()
    : typeof obj.transport === 'string'
      ? obj.transport.trim().toLowerCase()
      : '';
  const url = typeof obj.url === 'string' && obj.url.trim() ? expandMcpEnv(obj.url.trim(), env) : undefined;
  const command = typeof obj.command === 'string' && obj.command.trim() ? expandMcpEnv(obj.command.trim(), env) : undefined;
  if (!url && !command) {
    return undefined;
  }
  /** @type {McpTransportType} */
  const type = rawType === 'sse'
    ? 'sse'
    : (rawType === 'http' || rawType === 'streamable-http' || rawType === 'streamable_http' || (!command && Boolean(url)))
      ? 'http'
      : 'stdio';
  const args = Array.isArray(obj.args)
    ? obj.args
      .filter((item) => typeof item === 'string' || typeof item === 'number')
      .map((item) => expandMcpEnv(String(item), env))
    : undefined;
  const serverEnv = expandStringMap(/** @type {Record<string, unknown> | undefined} */ (obj.env), env);
  const headers = expandStringMap(/** @type {Record<string, unknown> | undefined} */ (obj.headers), env);
  const cwd = typeof obj.cwd === 'string' && obj.cwd.trim() ? expandMcpEnv(obj.cwd.trim(), env) : undefined;
  const timeoutSec = typeof obj.timeout === 'number' && obj.timeout > 0
    ? obj.timeout
    : typeof obj.timeoutSec === 'number' && obj.timeoutSec > 0
      ? obj.timeoutSec
      : undefined;
  const disabled = obj.disabled === true || obj.enabled === false;

  /** @type {import('./oauth.mjs').McpOAuthConfig | undefined} */
  let oauth;
  if (obj.oauth && typeof obj.oauth === 'object' && !Array.isArray(obj.oauth)) {
    const rawOAuth = /** @type {Record<string, unknown>} */ (obj.oauth);
    oauth = {
      authorizationUrl: typeof rawOAuth.authorizationUrl === 'string' && rawOAuth.authorizationUrl.trim()
        ? expandMcpEnv(rawOAuth.authorizationUrl.trim(), env)
        : undefined,
      tokenUrl: typeof rawOAuth.tokenUrl === 'string' && rawOAuth.tokenUrl.trim()
        ? expandMcpEnv(rawOAuth.tokenUrl.trim(), env)
        : undefined,
      registrationUrl: typeof rawOAuth.registrationUrl === 'string' && rawOAuth.registrationUrl.trim()
        ? expandMcpEnv(rawOAuth.registrationUrl.trim(), env)
        : undefined,
      clientId: typeof rawOAuth.clientId === 'string' && rawOAuth.clientId.trim()
        ? expandMcpEnv(rawOAuth.clientId.trim(), env)
        : undefined,
      scopes: Array.isArray(rawOAuth.scopes)
        ? rawOAuth.scopes.filter((s) => typeof s === 'string' && Boolean(s.trim())).map((s) => s.trim())
        : undefined,
    };
  }

  return {
    name: name.trim(),
    type,
    command,
    args,
    env: serverEnv,
    cwd,
    url,
    headers,
    oauth,
    timeoutSec,
    disabled,
    scope,
    sourceFile,
    configVersion: MCP_CONFIG_VERSION,
  };
}

/**
 * @param {string} file
 * @returns {boolean}
 */
function isDedicatedMcpFile(file) {
  return file === '--mcp-config' || /(^|[\\/.])mcp(\.local)?\.json$/i.test(path.basename(file));
}

/**
 * @param {unknown} parsed
 * @param {boolean} allowBareMap
 * @returns {Record<string, unknown> | undefined}
 */
function extractServersMap(parsed, allowBareMap) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return undefined;
  }
  const obj = /** @type {Record<string, unknown>} */ (parsed);
  if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
    return /** @type {Record<string, unknown>} */ (obj.mcpServers);
  }
  if (!allowBareMap) {
    return undefined;
  }
  const entries = Object.entries(obj).filter(
    ([key, val]) =>
      key !== '$schema' &&
      val &&
      typeof val === 'object' &&
      !Array.isArray(val) &&
      ('command' in val || 'url' in val)
  );
  if (entries.length > 0) {
    return Object.fromEntries(entries);
  }
  return undefined;
}

/**
 * @param {string} file
 * @returns {unknown}
 */
function readJsonFile(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    return undefined;
  }
}

/**
 * @template T
 * @param {Record<string, T> | undefined} projects
 * @param {string} cwd
 * @returns {T | undefined}
 */
export function mcpProjectEntry(projects, cwd) {
  if (!projects) return undefined;
  return projects[cwd];
}

/**
 * @typedef {{
 *   home?: string,
 *   extraConfigs?: string[],
 *   env?: NodeJS.ProcessEnv,
 *   serverEnv?: (name: string, scope: McpServerScope, sourceFile: string, rawSpec: unknown) => NodeJS.ProcessEnv,
 *   strict?: boolean,
 * }} LoadMcpConfigOptions
 *
 * Loads MCP server configurations across all Claude Code / PerKilo compatible layers.
 * @param {string} cwd
 * @param {LoadMcpConfigOptions} [options]
 * @returns {McpServerConfig[]}
 */
export function loadMcpServers(cwd, options = {}) {
  const home = options.home || os.homedir();
  const env = options.env || process.env;
  const resolvedCwd = path.resolve(cwd);
  /** @type {Map<string, McpServerConfig>} */
  const byName = new Map();

  /**
   * @param {Record<string, unknown> | undefined} map
   * @param {McpServerScope} scope
   * @param {string} sourceFile
   */
  const addFromMap = (map, scope, sourceFile) => {
    if (!map) return;
    for (const [name, raw] of Object.entries(map)) {
      if (!name.trim()) continue;
      const scopedEnv = options.serverEnv?.(name, scope, sourceFile, raw);
      const mergedEnv = scopedEnv ? { ...env, ...scopedEnv } : env;
      const entry = parseServerEntry(name, raw, scope, sourceFile, mergedEnv);
      if (entry) {
        byName.set(entry.name, entry);
      }
    }
  };

  if (!options.strict) {
    const claudeJsonPath = path.join(home, '.claude.json');
    const claudeJson = /** @type {Record<string, unknown> | undefined} */ (readJsonFile(claudeJsonPath));
    if (claudeJson && typeof claudeJson === 'object') {
      if (claudeJson.mcpServers && typeof claudeJson.mcpServers === 'object' && !Array.isArray(claudeJson.mcpServers)) {
        addFromMap(/** @type {Record<string, unknown>} */ (claudeJson.mcpServers), 'user', claudeJsonPath);
      }
      const projects = /** @type {Record<string, Record<string, unknown>> | undefined} */ (claudeJson.projects);
      const projectEntry = mcpProjectEntry(projects, resolvedCwd);
      if (projectEntry?.mcpServers && typeof projectEntry.mcpServers === 'object' && !Array.isArray(projectEntry.mcpServers)) {
        addFromMap(/** @type {Record<string, unknown>} */ (projectEntry.mcpServers), 'local', claudeJsonPath);
      }
    }

    const userFiles = [
      path.join(home, '.claude', '.mcp.json'),
      path.join(home, '.claude', 'mcp.json'),
      path.join(home, '.perplexicode', 'mcp.json'),
      path.join(home, '.claude', 'settings.json'),
      path.join(home, '.perplexicode', 'settings.json'),
    ];
    for (const file of userFiles) {
      addFromMap(extractServersMap(readJsonFile(file), isDedicatedMcpFile(file)), 'user', file);
    }

    const projectFiles = [
      path.join(resolvedCwd, '.mcp.json'),
      path.join(resolvedCwd, '.claude', '.mcp.json'),
      path.join(resolvedCwd, '.claude', 'mcp.json'),
      path.join(resolvedCwd, '.perplexicode', 'mcp.json'),
      path.join(resolvedCwd, '.claude', 'settings.json'),
      path.join(resolvedCwd, '.perplexicode', 'settings.json'),
    ];
    for (const file of projectFiles) {
      addFromMap(extractServersMap(readJsonFile(file), isDedicatedMcpFile(file)), 'project', file);
    }

    const localFiles = [
      path.join(resolvedCwd, '.mcp.local.json'),
      path.join(resolvedCwd, '.claude', 'settings.local.json'),
      path.join(resolvedCwd, '.perplexicode', 'settings.local.json'),
    ];
    for (const file of localFiles) {
      addFromMap(extractServersMap(readJsonFile(file), isDedicatedMcpFile(file)), 'local', file);
    }
  }

  for (const item of options.extraConfigs || []) {
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('{')) {
      try {
        addFromMap(extractServersMap(JSON.parse(trimmed), true), 'cli', '--mcp-config');
      } catch {
        // Ignore malformed inline JSON
      }
    } else {
      const resolvedFile = path.resolve(resolvedCwd, trimmed);
      addFromMap(extractServersMap(readJsonFile(resolvedFile), true), 'cli', resolvedFile);
    }
  }

  return [...byName.values()];
}

/**
 * Strips all secret env/headers/OAuth values so config DTOs are safe for renderer/logs/diagnostics.
 * @param {McpServerConfig} config
 * @returns {SafeMcpServerConfigDto}
 */
export function toSafeServerConfigDto(config) {
  const headerKeys = config.headers ? Object.keys(config.headers) : [];
  return {
    name: config.name,
    type: config.type,
    ...(config.command !== undefined ? { command: config.command } : {}),
    ...(config.args !== undefined ? { args: [...config.args] } : {}),
    ...(config.cwd !== undefined ? { cwd: config.cwd } : {}),
    ...(config.url !== undefined ? { url: config.url } : {}),
    envKeys: config.env ? Object.keys(config.env) : [],
    headerKeys,
    hasAuthorizationHeader: headerKeys.some((k) => k.toLowerCase() === 'authorization'),
    hasOAuthConfig: Boolean(config.oauth),
    ...(config.oauth?.scopes ? { oauthScopes: [...config.oauth.scopes] } : {}),
    ...(config.timeoutSec !== undefined ? { timeoutSec: config.timeoutSec } : {}),
    disabled: Boolean(config.disabled),
    scope: config.scope,
    sourceFile: config.sourceFile,
    configVersion: config.configVersion ?? MCP_CONFIG_VERSION,
  };
}

/**
 * @param {string} cwd
 * @param {Parameters<typeof loadMcpServers>[1]} [options]
 * @returns {boolean}
 */
export function projectDefinesStdioMcpServers(cwd, options = {}) {
  return loadMcpServers(cwd, options).some(
    (server) => !server.disabled && server.type === 'stdio' && (server.scope === 'project' || server.scope === 'local')
  );
}

/**
 * Atomically saves an MCP server entry without executing or trusting it.
 * @param {string} cwd
 * @param {string} name
 * @param {{
 *   type?: McpTransportType,
 *   command?: string,
 *   args?: string[],
 *   env?: Record<string, string>,
 *   cwd?: string,
 *   url?: string,
 *   headers?: Record<string, string>,
 *   oauth?: import('./oauth.mjs').McpOAuthConfig,
 *   timeoutSec?: number,
 *   disabled?: boolean,
 * }} spec
 * @param {'project' | 'user' | 'local'} [scope]
 * @param {string} [home]
 * @returns {string}
 */
export function saveMcpServerConfig(cwd, name, spec, scope = 'project', home = os.homedir()) {
  const cleanName = String(name || '').trim();
  if (!cleanName || !/^[a-zA-Z0-9_.-]+$/.test(cleanName)) {
    throw new McpError(
      MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID,
      'MCP server name may only contain letters, digits, dots, hyphens, and underscores.'
    );
  }
  const type = spec.type || (spec.url && !spec.command ? 'http' : 'stdio');
  if (type === 'stdio' && (!spec.command || !spec.command.trim())) {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'Stdio MCP server requires a command.');
  }
  if ((type === 'http' || type === 'sse') && (!spec.url || !/^https?:\/\//i.test(spec.url.trim()))) {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'HTTP/SSE MCP server requires an http(s) URL.');
  }

  const targetFile = scope === 'user'
    ? path.join(home, '.perplexicode', 'mcp.json')
    : scope === 'local'
      ? path.join(path.resolve(cwd), '.perplexicode', 'settings.local.json')
      : path.join(path.resolve(cwd), '.mcp.json');

  /** @type {Record<string, unknown>} */
  let root = {};
  const existing = readJsonFile(targetFile);
  if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
    root = { ...existing };
  }
  const servers = root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
    ? { .../** @type {Record<string, unknown>} */ (root.mcpServers) }
    : {};

  /** @type {Record<string, unknown>} */
  const entry = { type };
  if (spec.command) entry.command = spec.command;
  if (spec.args && spec.args.length > 0) entry.args = spec.args;
  if (spec.env && Object.keys(spec.env).length > 0) entry.env = spec.env;
  if (spec.cwd) entry.cwd = spec.cwd;
  if (spec.url) entry.url = spec.url;
  if (spec.headers && Object.keys(spec.headers).length > 0) entry.headers = spec.headers;
  if (spec.oauth) entry.oauth = spec.oauth;
  if (spec.timeoutSec) entry.timeout = spec.timeoutSec;
  if (spec.disabled) entry.disabled = true;

  servers[cleanName] = entry;
  root.mcpServers = servers;

  atomicWriteFileSync(targetFile, `${JSON.stringify(root, null, 2)}\n`);
  return targetFile;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isServerLikeEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const entry = /** @type {Record<string, unknown>} */ (value);
  return typeof entry.command === 'string' || typeof entry.url === 'string';
}

/**
 * Removes an MCP server entry from writable configuration files.
 * @param {string} cwd
 * @param {string} name
 * @param {'project' | 'user' | 'local'} [scope]
 * @param {string} [home]
 * @returns {{ removed: boolean, files: string[] }}
 */
export function removeMcpServerConfig(cwd, name, scope, home = os.homedir()) {
  const resolvedCwd = path.resolve(cwd);
  const candidates = scope === 'user'
    ? [path.join(home, '.perplexicode', 'mcp.json'), path.join(home, '.claude', 'mcp.json'), path.join(home, '.claude', '.mcp.json')]
    : scope === 'local'
      ? [path.join(resolvedCwd, '.mcp.local.json'), path.join(resolvedCwd, '.perplexicode', 'settings.local.json'), path.join(resolvedCwd, '.claude', 'settings.local.json')]
      : scope === 'project'
        ? [path.join(resolvedCwd, '.mcp.json'), path.join(resolvedCwd, '.perplexicode', 'mcp.json'), path.join(resolvedCwd, '.claude', 'mcp.json')]
        : [
          path.join(resolvedCwd, '.mcp.json'),
          path.join(resolvedCwd, '.perplexicode', 'mcp.json'),
          path.join(resolvedCwd, '.claude', 'mcp.json'),
          path.join(resolvedCwd, '.mcp.local.json'),
          path.join(resolvedCwd, '.perplexicode', 'settings.local.json'),
          path.join(home, '.perplexicode', 'mcp.json'),
          path.join(home, '.claude', 'mcp.json'),
        ];

  /** @type {string[]} */
  const modifiedFiles = [];
  for (const file of candidates) {
    const parsed = readJsonFile(file);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    const obj = /** @type {Record<string, unknown>} */ (parsed);
    if (obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)) {
      const servers = { .../** @type {Record<string, unknown>} */ (obj.mcpServers) };
      if (name in servers) {
        delete servers[name];
        obj.mcpServers = servers;
        atomicWriteFileSync(file, `${JSON.stringify(obj, null, 2)}\n`);
        modifiedFiles.push(file);
      }
    } else if (/(^|[\\/])\.?mcp(\.local)?\.json$/.test(file) && name in obj && isServerLikeEntry(obj[name])) {
      delete obj[name];
      atomicWriteFileSync(file, `${JSON.stringify(obj, null, 2)}\n`);
      modifiedFiles.push(file);
    }
  }
  return { removed: modifiedFiles.length > 0, files: modifiedFiles };
}
