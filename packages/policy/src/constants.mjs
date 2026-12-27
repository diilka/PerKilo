export const READ_TOOLS = new Set([
  'read_file',
  'list_files',
  'search_files',
  'list_code_definition_names',
  'glob_files',
  'lsp',
]);

export const EDIT_TOOLS = new Set([
  'write_to_file',
  'apply_diff',
  'insert_content',
  'search_and_replace',
  'replace_in_file',
]);

export const META_TOOLS = new Set([
  'ask_followup_question',
  'attempt_completion',
  'update_todo_list',
  'switch_mode',
]);

export const MCP_TOOLS = new Set([
  'use_mcp_tool',
  'access_mcp_resource',
  'list_mcp_resources',
]);

export const WEB_TOOLS = new Set(['web_fetch']);

/** @type {Readonly<Record<string, string>>} */
export const CLAUDE_TOOL_NAMES = Object.freeze({
  read_file: 'Read',
  list_files: 'LS',
  search_files: 'Grep',
  list_code_definition_names: 'Glob',
  glob_files: 'Glob',
  lsp: 'LSP',
  write_to_file: 'Write',
  apply_diff: 'Edit',
  insert_content: 'Edit',
  search_and_replace: 'MultiEdit',
  replace_in_file: 'Edit',
  execute_command: 'Bash',
  web_fetch: 'WebFetch',
  new_task: 'Task',
  update_todo_list: 'TodoWrite',
  ask_followup_question: 'AskUserQuestion',
  switch_mode: 'SwitchMode',
  attempt_completion: 'AttemptCompletion',
  access_mcp_resource: 'ReadMcpResourceTool',
  list_mcp_resources: 'ListMcpResourcesTool',
  find_skill: 'FindSkill',
  install_skill: 'InstallSkill',
});

/**
 * Built-in secret patterns, denied for Read and Edit unless `protectSecrets: false`
 * or explicitly permitted by a specific allow rule.
 */
export const SECRET_PATTERNS = Object.freeze([
  '.env',
  '.env.*',
  '*.pem',
  '*.key',
  '*.p12',
  '*.pfx',
  '*.keystore',
  'id_rsa*',
  'id_ed25519*',
  'id_ecdsa*',
  '.ssh/**',
  '.aws/credentials',
  '.netrc',
  '.npmrc',
  '.pypirc',
  'wg*.conf',
  '*.ovpn',
  'credentials.json',
  '*.kdbx',
]);

export const ENV_TEMPLATE_RE = /\.env\.(example|sample|template|dist)$/i;
