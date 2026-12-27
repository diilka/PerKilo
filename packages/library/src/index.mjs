/**
 * @typedef {import('./presets.mjs').LibraryScope} LibraryScope
 * @typedef {import('./presets.mjs').LibraryPaths} LibraryPaths
 */

export {
  LIBRARY_NAME_RE,
  normalizeName,
  parseFrontmatter,
  splitToolList,
  stripBom,
  yamlValue,
} from './frontmatter.mjs';

export {
  AGENT_PRESETS,
  BUILTIN_TASK_PRESETS,
  SKILL_PRESETS,
  renderAgentMarkdown,
  renderSkillMarkdown,
} from './catalog.mjs';

export {
  MEMORY_FILES,
  formatSessionContext,
  loadMemory,
  loadSkills,
  loadSubagents,
} from './loader.mjs';

export {
  applyPresetPrompt,
  deletePresetFromFile,
  loadTaskPresets,
  presetsFilePath,
  sanitizePreset,
  savePresetToFile,
  scopeBaseDir,
} from './presets.mjs';

export {
  LibraryService,
  agentFilePath,
  createCustomAgent,
  createCustomSkill,
  installAgentPreset,
  installSkillPreset,
  libraryRoots,
  librarySnapshot,
  removeLibraryItem,
  skillFilePath,
} from './library-service.mjs';
