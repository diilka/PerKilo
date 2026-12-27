/**
 * Agent modes modelled on PerplexiCode-Kilo/src/agent/modes.ts:
 * Code, Architect, Ask, Debug, Orchestrator, Review.
 *
 * Enforces server-side tool restrictions outside the UI.
 */

export const DEFAULT_MODE_SLUG = 'code';

/**
 * @typedef {'read' | 'edit' | 'command' | 'modes' | 'mcp' | 'web'} ToolGroup
 * @typedef {ToolGroup | [ToolGroup, { fileRegex?: string, description?: string }]} GroupEntry
 * @typedef {{
 *   slug: string,
 *   name: string,
 *   icon: string,
 *   description: string,
 *   roleDefinition: string,
 *   whenToUse: string,
 *   groups: GroupEntry[],
 *   webSearchDefault: boolean,
 *   readOnly: boolean,
 * }} ModeConfig
 */

/** @type {ModeConfig[]} */
export const MODES = [
  {
    slug: 'code',
    name: 'Code',
    icon: 'code',
    description: 'Write, modify, and refactor code',
    roleDefinition: 'Software engineer writing, modifying, and refactoring code.',
    whenToUse: 'Implementing features, fixing bugs, creating files, or refactoring.',
    groups: ['read', 'edit', 'command', 'modes', 'mcp', 'web'],
    webSearchDefault: false,
    readOnly: false,
  },
  {
    slug: 'architect',
    name: 'Architect',
    icon: 'architect',
    description: 'Plan and design before implementation',
    roleDefinition: 'Technical architect gathering context and designing plans in Markdown.',
    whenToUse: 'Planning, system design, technical specifications.',
    groups: ['read', ['edit', { fileRegex: '\\.mdx?$', description: 'Markdown files only' }], 'modes', 'mcp', 'web'],
    webSearchDefault: true,
    readOnly: false,
  },
  {
    slug: 'ask',
    name: 'Ask',
    icon: 'ask',
    description: 'Get answers and explanations',
    roleDefinition: 'Technical assistant answering questions without modifying files.',
    whenToUse: 'Explanations, documentation, or technical Q&A.',
    groups: ['read', 'mcp', 'web'],
    webSearchDefault: true,
    readOnly: true,
  },
  {
    slug: 'debug',
    name: 'Debug',
    icon: 'debug',
    description: 'Diagnose and fix software issues',
    roleDefinition: 'Expert debugger diagnosing root causes systematically.',
    whenToUse: 'Troubleshooting issues and diagnosing errors.',
    groups: ['read', 'edit', 'command', 'modes', 'mcp', 'web'],
    webSearchDefault: false,
    readOnly: false,
  },
  {
    slug: 'orchestrator',
    name: 'Orchestrator',
    icon: 'orchestrator',
    description: 'Coordinate tasks across multiple modes',
    roleDefinition: 'Workflow orchestrator delegating subtasks to specialized modes.',
    whenToUse: 'Complex multi-step projects requiring coordination across specialties.',
    groups: ['modes'],
    webSearchDefault: false,
    readOnly: true,
  },
  {
    slug: 'review',
    name: 'Review',
    icon: 'review',
    description: 'Review local changes before you commit',
    roleDefinition: 'Senior code reviewer inspecting uncommitted changes without modifying files.',
    whenToUse: 'Reviewing uncommitted changes for correctness, security, and maintainability.',
    groups: ['read', 'command', 'modes'],
    webSearchDefault: false,
    readOnly: true,
  },
];

/** @type {Record<string, ToolGroup>} */
const TOOL_TO_GROUP = {
  read_file: 'read',
  list_files: 'read',
  search_files: 'read',
  lsp_query: 'read',
  write_to_file: 'edit',
  apply_diff: 'edit',
  replace_in_file: 'edit',
  search_and_replace: 'edit',
  execute_command: 'command',
  switch_mode: 'modes',
  new_task: 'modes',
  update_todo_list: 'modes',
  attempt_completion: 'modes',
  use_mcp_tool: 'mcp',
  access_mcp_resource: 'mcp',
  web_fetch: 'web',
  web_search: 'web',
};

/**
 * @param {string | undefined} slug
 * @returns {ModeConfig}
 */
export function getModeBySlug(slug) {
  return MODES.find((m) => m.slug === slug) || MODES[0];
}

/**
 * @param {string | undefined} slug
 * @returns {boolean}
 */
export function isValidModeSlug(slug) {
  return Boolean(slug && MODES.some((m) => m.slug === slug));
}

/**
 * Trusted server-side tool restriction check for a mode.
 * @param {string | undefined} modeSlug
 * @param {string} toolName
 * @param {string} [targetPath]
 * @returns {{ allowed: boolean, reason?: string, group?: ToolGroup }}
 */
export function isToolAllowedInMode(modeSlug, toolName, targetPath) {
  const mode = getModeBySlug(modeSlug);
  const group = TOOL_TO_GROUP[toolName];
  if (!group) {
    // Unknown tools are denied by default
    return { allowed: false, reason: `Unknown tool '${toolName}' is not permitted in mode '${mode.slug}'` };
  }

  const entry = mode.groups.find((g) => (Array.isArray(g) ? g[0] : g) === group);
  if (!entry) {
    return {
      allowed: false,
      group,
      reason: `Tool '${toolName}' (group '${group}') is not allowed in '${mode.slug}' mode`,
    };
  }

  if (Array.isArray(entry) && entry[1]?.fileRegex && group === 'edit') {
    if (!targetPath) {
      return {
        allowed: false,
        group,
        reason: `Mode '${mode.slug}' requires a target path matching ${entry[1].fileRegex}`,
      };
    }
    const re = new RegExp(entry[1].fileRegex, 'i');
    if (!re.test(targetPath)) {
      return {
        allowed: false,
        group,
        reason: `Mode '${mode.slug}' restricts edits to: ${entry[1].description || entry[1].fileRegex}`,
      };
    }
  }

  return { allowed: true, group };
}
