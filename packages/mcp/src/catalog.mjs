import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { loadMcpServers, mcpProjectEntry, saveMcpServerConfig } from './config.mjs';
import { MCP_ERROR_CODES, McpError } from './errors.mjs';

/**
 * @typedef {'project' | 'user' | 'local'} McpCatalogScope
 * @typedef {{
 *   key: string,
 *   label: string,
 *   secret: boolean,
 *   required: boolean,
 *   default?: string,
 * }} McpCatalogInput
 * @typedef {{
 *   id: string,
 *   title: string,
 *   description: string,
 *   category: 'development' | 'web' | 'productivity' | 'security' | 'pentest',
 *   docsUrl: string,
 *   requirements: string[],
 *   notes: string,
 *   risk: 'standard' | 'sensitive' | 'active',
 *   checkedAt: string,
 *   config?: {
 *     type?: import('./config.mjs').McpTransportType,
 *     command?: string,
 *     args?: string[],
 *     env?: Record<string, string>,
 *     cwd?: string,
 *     url?: string,
 *     headers?: Record<string, string>,
 *     disabled?: boolean,
 *   },
 *   inputs: McpCatalogInput[],
 * }} McpCatalogEntry
 */

const CHECKED_AT = '2026-11-07';
const REFERENCE_NOTE = 'Reference implementation, not a production security guarantee. ';

/** @type {readonly McpCatalogEntry[]} */
export const MCP_CATALOG = /** @type {readonly McpCatalogEntry[]} */ (Object.freeze([
  {
    id: 'filesystem',
    title: 'Filesystem',
    description: 'Read, write, and search files inside explicitly allowed directories.',
    category: 'development',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/filesystem',
    requirements: ['Node.js 24+ and npx', 'An explicitly authorized local directory'],
    notes: `${REFERENCE_NOTE}Defaults to this workspace, not the whole home directory. Tools can modify files; review permissions before connecting.`,
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    config: { type: 'stdio', command: 'npx', args: ['-y', '@modelcontextprotocol/server-filesystem', '{input:DIRECTORY}'] },
    inputs: [{ key: 'DIRECTORY', label: 'Allowed directory', secret: false, required: true, default: '{cwd}' }],
  },
  {
    id: 'memory',
    title: 'Memory',
    description: 'Keep a persistent local knowledge graph across sessions.',
    category: 'productivity',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/memory',
    requirements: ['Node.js 24+ and npx', 'A writable storage-file location'],
    notes: `${REFERENCE_NOTE}Memory may contain sensitive data. The default storage file stays under this workspace; do not commit private memory to version control.`,
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    config: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-memory'],
      env: { MEMORY_FILE_PATH: '{input:MEMORY_FILE_PATH}' },
    },
    inputs: [{ key: 'MEMORY_FILE_PATH', label: 'Memory JSONL file', secret: false, required: true, default: '{cwd}/.perplexicode-memory.jsonl' }],
  },
  {
    id: 'sequential-thinking',
    title: 'Sequential Thinking',
    description: 'A structured tool for iterative, multi-step problem solving.',
    category: 'productivity',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/sequentialthinking',
    requirements: ['Node.js 24+ and npx'],
    notes: `${REFERENCE_NOTE}Thought logging is disabled in this template. This is a planning aid, not a correctness or verification mechanism.`,
    risk: 'standard',
    checkedAt: CHECKED_AT,
    config: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', '@modelcontextprotocol/server-sequential-thinking'],
      env: { DISABLE_THOUGHT_LOGGING: 'true' },
    },
    inputs: [],
  },
  {
    id: 'fetch',
    title: 'Fetch',
    description: 'Retrieve web content and convert it into text for an assistant.',
    category: 'web',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/fetch',
    requirements: ['Python and uv/uvx', 'Network access to approved destinations'],
    notes: `${REFERENCE_NOTE}Network access is not a sandbox. Restrict destinations and avoid internal services, private URLs, and untrusted prompt instructions in fetched pages.`,
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    config: { type: 'stdio', command: 'uvx', args: ['mcp-server-fetch'] },
    inputs: [],
  },
  {
    id: 'git',
    title: 'Git',
    description: 'Inspect and manipulate a local Git repository.',
    category: 'development',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/git',
    requirements: ['Python and uv/uvx', 'Git', 'An authorized Git repository'],
    notes: `${REFERENCE_NOTE}The repository argument defaults to this workspace. Git tools can mutate repository state; review tool requests.`,
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    config: { type: 'stdio', command: 'uvx', args: ['mcp-server-git', '--repository', '{input:REPOSITORY}'] },
    inputs: [{ key: 'REPOSITORY', label: 'Git repository directory', secret: false, required: true, default: '{cwd}' }],
  },
  {
    id: 'time',
    title: 'Time',
    description: 'Look up the current time and convert between time zones.',
    category: 'productivity',
    docsUrl: 'https://github.com/modelcontextprotocol/servers/tree/main/src/time',
    requirements: ['Python and uv/uvx'],
    notes: `${REFERENCE_NOTE}Uses the server's local timezone unless configured otherwise; no account token is required.`,
    risk: 'standard',
    checkedAt: CHECKED_AT,
    config: { type: 'stdio', command: 'uvx', args: ['mcp-server-time'] },
    inputs: [],
  },
  {
    id: 'playwright',
    title: 'Playwright',
    description: 'Microsoft browser automation for testing authorized websites.',
    category: 'web',
    docsUrl: 'https://github.com/microsoft/playwright-mcp',
    requirements: ['Node.js 18+ and npx', 'A browser and required operating-system browser dependencies'],
    notes: 'Starts with a headless, isolated browser profile. Browser actions can send requests and change remote data. Playwright MCP is not a security boundary; no --no-sandbox flag is added.',
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    config: { type: 'stdio', command: 'npx', args: ['-y', '@playwright/mcp@latest', '--headless', '--isolated'] },
    inputs: [],
  },
  {
    id: 'chrome-devtools',
    title: 'Chrome DevTools',
    description: 'Inspect, debug, and profile a Chrome browser through DevTools.',
    category: 'web',
    docsUrl: 'https://github.com/ChromeDevTools/chrome-devtools-mcp',
    requirements: ['Node.js LTS and npx', 'Current stable Google Chrome or newer'],
    notes: 'Browser contents and debugging data are exposed to the assistant. Usage statistics and CrUX trace-URL sharing are opted out in this template.',
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    config: {
      type: 'stdio',
      command: 'npx',
      args: ['-y', 'chrome-devtools-mcp@latest', '--no-usage-statistics', '--no-performance-crux'],
    },
    inputs: [],
  },
  {
    id: 'context7',
    title: 'Context7',
    description: 'Retrieve current library documentation and code examples.',
    category: 'development',
    docsUrl: 'https://context7.com/docs/resources/all-clients',
    requirements: ['A Context7 API key', 'HTTPS access to mcp.context7.com'],
    notes: 'Uses the official remote HTTP endpoint instead of putting a token in process arguments. Supply CONTEXT7_API_KEY through Keychain secret storage.',
    risk: 'standard',
    checkedAt: CHECKED_AT,
    config: { type: 'http', url: 'https://mcp.context7.com/mcp', headers: { Authorization: 'Bearer ${CONTEXT7_API_KEY}' } },
    inputs: [{ key: 'CONTEXT7_API_KEY', label: 'Context7 API key environment variable', secret: true, required: true }],
  },
  {
    id: 'github',
    title: 'GitHub',
    description: 'The official GitHub remote MCP server for repositories, issues, and pull requests.',
    category: 'development',
    docsUrl: 'https://github.com/github/github-mcp-server',
    requirements: ['A GitHub personal access token with minimal repository permissions', 'HTTPS access to api.githubcopilot.com'],
    notes: 'Uses the official remote service. Supply GITHUB_PERSONAL_ACCESS_TOKEN securely via Keychain.',
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    config: { type: 'http', url: 'https://api.githubcopilot.com/mcp/', headers: { Authorization: 'Bearer ${GITHUB_PERSONAL_ACCESS_TOKEN}' } },
    inputs: [{ key: 'GITHUB_PERSONAL_ACCESS_TOKEN', label: 'GitHub PAT environment variable', secret: true, required: true }],
  },
  {
    id: 'notion',
    title: 'Notion',
    description: 'Read and update Notion workspace content through its maintained hosted MCP service.',
    category: 'productivity',
    docsUrl: 'https://developers.notion.com/guides/mcp/get-started-with-mcp',
    requirements: ['Notion Business or Enterprise for non-interactive MCP tokens', 'HTTPS access to mcp.notion.com'],
    notes: 'Requires a Notion MCP token via Keychain or OAuth.',
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    config: { type: 'http', url: 'https://mcp.notion.com/mcp', headers: { Authorization: 'Bearer ${NOTION_MCP_TOKEN}' } },
    inputs: [{ key: 'NOTION_MCP_TOKEN', label: 'Notion MCP token environment variable', secret: true, required: true }],
  },
  {
    id: 'linear',
    title: 'Linear',
    description: 'Find and manage Linear issues, projects, and workspace data.',
    category: 'productivity',
    docsUrl: 'https://linear.app/docs/mcp',
    requirements: ['A Linear API key or existing OAuth access token', 'HTTPS access to mcp.linear.app'],
    notes: 'Prefer a minimally scoped read-only API key stored in Keychain.',
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    config: { type: 'http', url: 'https://mcp.linear.app/mcp', headers: { Authorization: 'Bearer ${LINEAR_API_KEY}' } },
    inputs: [{ key: 'LINEAR_API_KEY', label: 'Linear API key/token environment variable', secret: true, required: true }],
  },
  {
    id: 'sentry',
    title: 'Sentry',
    description: 'Investigate Sentry errors, events, and project diagnostics.',
    category: 'development',
    docsUrl: 'https://github.com/getsentry/sentry-mcp',
    requirements: ['Node.js and npx', 'A minimally scoped Sentry user auth token'],
    notes: 'Uses SENTRY_AUTH_TOKEN stored securely via Keychain.',
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    config: { type: 'stdio', command: 'npx', args: ['-y', '@sentry/mcp-server@latest'], env: { SENTRY_AUTH_TOKEN: '${SENTRY_AUTH_TOKEN}' } },
    inputs: [{ key: 'SENTRY_AUTH_TOKEN', label: 'Sentry auth token environment variable', secret: true, required: true }],
  },
  {
    id: 'semgrep-security',
    title: 'Semgrep MCP',
    description: 'Local static analysis through the official Semgrep CLI.',
    category: 'security',
    docsUrl: 'https://github.com/semgrep/semgrep/blob/develop/cli/src/semgrep/mcp/README.md',
    requirements: ['Semgrep CLI on PATH', 'An explicitly authorized project'],
    notes: 'Setup guide only: review and install Semgrep, then configure manually.',
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    inputs: [],
  },
  {
    id: 'snyk-security',
    title: 'Snyk MCP',
    description: 'Dependency and source-code security analysis through the official Snyk CLI.',
    category: 'security',
    docsUrl: 'https://docs.snyk.io/agent-security/agentic-security-with-snyk-studio/getting-started-with-snyk-studio',
    requirements: ['Node.js and npx or an installed Snyk CLI', 'Snyk authorization'],
    notes: 'Setup guide only: review upstream instructions and configure manually.',
    risk: 'sensitive',
    checkedAt: CHECKED_AT,
    inputs: [],
  },
  {
    id: 'burp-suite-mcp',
    title: 'Burp Suite MCP',
    description: 'The official PortSwigger bridge to Burp traffic history and testing tools.',
    category: 'pentest',
    docsUrl: 'https://github.com/PortSwigger/mcp-server',
    requirements: ['Burp Suite', 'The MCP Server extension'],
    notes: 'Setup guide only: configure the native extension and keep request/history approvals enabled.',
    risk: 'active',
    checkedAt: CHECKED_AT,
    inputs: [],
  },
]));

/**
 * @param {string} id
 * @returns {McpCatalogEntry | undefined}
 */
export function findMcpCatalogEntry(id) {
  return MCP_CATALOG.find((entry) => entry.id === id);
}

/**
 * @param {string} id
 * @returns {McpCatalogEntry}
 */
function requireCatalogEntry(id) {
  const entry = findMcpCatalogEntry(id);
  if (!entry) {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_SERVER_NOT_FOUND, `Unknown MCP catalog entry '${id}'.`);
  }
  return entry;
}

/**
 * @param {string} cwd
 * @returns {string}
 */
function resolveWorkspace(cwd) {
  if (typeof cwd !== 'string' || !cwd.trim() || cwd.includes('\0')) {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'MCP catalog installation requires a valid workspace directory.');
  }
  return path.resolve(cwd);
}

/**
 * Builds JSON-safe configuration for a catalog entry.
 * Secret values never enter the config: only `${KEY}` placeholders are permitted.
 * @param {string} id
 * @param {Record<string, string>} values
 * @param {string} cwd
 * @returns {NonNullable<McpCatalogEntry['config']>}
 */
export function buildMcpCatalogConfig(id, values, cwd) {
  const entry = requireCatalogEntry(id);
  if (!entry.config) {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `${entry.title} requires manual setup. Follow ${entry.docsUrl}`);
  }
  const workspace = resolveWorkspace(cwd);
  if (!values || typeof values !== 'object' || Array.isArray(values)) {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'MCP catalog input values must be a key/value object.');
  }
  const prototype = Object.getPrototypeOf(values);
  if (prototype !== Object.prototype && prototype !== null) {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'MCP catalog input values must be a plain key/value object.');
  }

  /** @type {Record<string, string>} */
  const resolved = Object.create(null);
  for (const key of Object.keys(values)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'Unsafe MCP catalog input key.');
    }
    const input = entry.inputs.find((candidate) => candidate.key === key);
    if (!input) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `Unknown input '${key}' for MCP catalog entry '${id}'.`);
    }
    if (typeof values[key] !== 'string') {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `MCP catalog input '${key}' must be a string.`);
    }
    if (input.secret && values[key] !== '${' + key + '}') {
      throw new McpError(
        MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID,
        `Do not pass a raw secret for '${key}'. Store secrets in Keychain via McpCredentialStore.`
      );
    }
  }

  for (const input of entry.inputs) {
    if (input.secret) {
      if (!/^[A-Z_][A-Z0-9_]*$/.test(input.key)) {
        throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'Invalid secret environment-variable name in catalog.');
      }
      resolved[input.key] = '${' + input.key + '}';
      continue;
    }
    const supplied = Object.prototype.hasOwnProperty.call(values, input.key);
    const value = supplied ? values[input.key] : (input.default || '').replace(/\{cwd\}/g, () => workspace);
    if (input.required && !value.trim()) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `Required MCP catalog input '${input.key}' is missing.`);
    }
    if (value.includes('\0') || value.includes('${') || value.includes('{input:')) {
      throw new McpError(
        MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID,
        `MCP catalog input '${input.key}' must be literal text without environment/template expressions.`
      );
    }
    resolved[input.key] = value;
  }

  /** @param {string} val */
  const substitute = (val) =>
    val.replace(/\{input:([A-Z_][A-Z0-9_]*)\}/g, (_match, key) => {
      if (!Object.prototype.hasOwnProperty.call(resolved, key)) {
        throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `Unresolved MCP catalog template input '${key}'.`);
      }
      return resolved[key];
    });

  /** @param {Record<string, string> | undefined} val */
  const mapStrings = (val) =>
    val ? Object.fromEntries(Object.entries(val).map(([key, text]) => [key, substitute(text)])) : undefined;

  const template = entry.config;
  /** @type {NonNullable<McpCatalogEntry['config']>} */
  const result = { ...template };
  if (template.command !== undefined) result.command = substitute(template.command);
  if (template.args !== undefined) result.args = template.args.map(substitute);
  if (template.env !== undefined) result.env = mapStrings(template.env);
  if (template.headers !== undefined) result.headers = mapStrings(template.headers);
  if (template.url !== undefined) result.url = substitute(template.url);
  if (template.cwd !== undefined) result.cwd = substitute(template.cwd);
  if (entry.risk === 'active') result.disabled = true;
  return result;
}

/**
 * @param {string} cwd
 * @param {string} home
 * @param {string} id
 * @returns {string | undefined}
 */
function existingDefinition(cwd, home, id) {
  const configured = loadMcpServers(cwd, { home, env: {} }).find((server) => server.name === id);
  if (configured) return configured.sourceFile;
  const claudeFile = path.join(home, '.claude.json');
  const files = [
    claudeFile,
    ...['.claude/.mcp.json', '.claude/mcp.json', '.perplexicode/mcp.json', '.claude/settings.json', '.perplexicode/settings.json'].map((f) => path.join(home, f)),
    ...['.mcp.json', '.claude/.mcp.json', '.claude/mcp.json', '.perplexicode/mcp.json', '.claude/settings.json', '.perplexicode/settings.json', '.mcp.local.json', '.claude/settings.local.json', '.perplexicode/settings.local.json'].map((f) => path.join(cwd, f)),
  ];
  /** @param {unknown} map */
  const hasName = (map) =>
    Boolean(map && typeof map === 'object' && !Array.isArray(map) && Object.keys(map).some((name) => name.trim() === id));
  for (const file of files) {
    /** @type {Record<string, unknown>} */
    let raw;
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    } catch {
      continue;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    if (hasName(raw.mcpServers)) return file;
    if (file === claudeFile) {
      const projects = /** @type {Record<string, { mcpServers?: unknown }> | undefined} */ (raw.projects);
      if (hasName(mcpProjectEntry(projects, cwd)?.mcpServers)) return file;
    } else if (/^(?:\.mcp(?:\.local)?|mcp)\.json$/i.test(path.basename(file)) && hasName(raw)) {
      return file;
    }
  }
  return undefined;
}

/**
 * @param {string} file
 */
function validateInstallTarget(file) {
  if (!fs.existsSync(file)) return;
  /** @type {unknown} */
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `Refusing to replace unreadable or invalid MCP JSON at ${file}.`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `MCP configuration at ${file} must be a JSON object.`);
  }
  const root = /** @type {Record<string, unknown>} */ (raw);
  if ('mcpServers' in root && (!root.mcpServers || typeof root.mcpServers !== 'object' || Array.isArray(root.mcpServers))) {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, `Invalid mcpServers object at ${file}.`);
  }
  if (
    /^(?:\.mcp(?:\.local)?|mcp)\.json$/i.test(path.basename(file)) &&
    !('mcpServers' in root) &&
    Object.entries(root).some(
      ([key, value]) =>
        key !== '$schema' && value && typeof value === 'object' && !Array.isArray(value) && ('command' in value || 'url' in value)
    )
  ) {
    throw new McpError(
      MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID,
      `MCP configuration at ${file} uses a bare server map. Wrap existing servers in "mcpServers" before installing.`
    );
  }
}

/**
 * Saves a catalog template without spawning, downloading, connecting, or granting permissions.
 * @param {string} id
 * @param {McpCatalogScope} scope
 * @param {{ cwd: string, home?: string, values?: Record<string, string> }} options
 * @returns {string}
 */
export function installMcpCatalogEntry(id, scope, options) {
  if (!['project', 'user', 'local'].includes(scope)) {
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID, 'MCP catalog scope must be project, user, or local.');
  }
  const config = buildMcpCatalogConfig(id, options.values || {}, options.cwd);
  const cwd = resolveWorkspace(options.cwd);
  const home = path.resolve(options.home || os.homedir());
  const existing = existingDefinition(cwd, home, id);
  if (existing) {
    throw new McpError(
      MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID,
      `MCP server '${id}' already exists in ${existing}. Remove or rename it explicitly before installing.`
    );
  }
  const target =
    scope === 'user'
      ? path.join(home, '.perplexicode', 'mcp.json')
      : scope === 'local'
        ? path.join(cwd, '.perplexicode', 'settings.local.json')
        : path.join(cwd, '.mcp.json');
  validateInstallTarget(target);
  return saveMcpServerConfig(cwd, id, config, scope, home);
}
