/**
 * Task presets management with secret-scrubbing invariants.
 * Ported from PerplexiCode-Kilo (src/core/library.ts)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { MODES } from '@perkilo/orchestration';
import { redactSecrets } from '@perkilo/protocol';
import { atomicWriteFileSync, hasSecretFieldName, scrubDeep } from '@perkilo/storage';
import { BUILTIN_TASK_PRESETS } from './catalog.mjs';
import { normalizeName, stripBom } from './frontmatter.mjs';

/**
 * @typedef {'project' | 'user'} LibraryScope
 * @typedef {{ cwd?: string, home?: string }} LibraryPaths
 * @typedef {import('./catalog.mjs').TaskPreset} TaskPreset
 */

/**
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @returns {string}
 */
export function scopeBaseDir(scope, paths) {
  if (scope === 'project') {
    if (!paths.cwd) {
      throw new Error('Open a folder to install into the project.');
    }
    return path.join(paths.cwd, '.perplexicode');
  }
  return path.join(paths.home || os.homedir(), '.perplexicode');
}

/**
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @returns {string}
 */
export function presetsFilePath(scope, paths) {
  return path.join(scopeBaseDir(scope, paths), 'presets.json');
}

/**
 * @param {unknown} raw
 * @param {TaskPreset['source']} source
 * @returns {TaskPreset | undefined}
 */
export function sanitizePreset(raw, source) {
  if (!raw || typeof raw !== 'object') return undefined;
  const scrubbed = /** @type {Record<string, unknown>} */ (scrubDeep(raw));
  const title = typeof scrubbed.title === 'string' ? redactSecrets(scrubbed.title).trim() : '';
  const prompt = typeof scrubbed.prompt === 'string' ? redactSecrets(scrubbed.prompt) : '';
  if (!title || !prompt.trim()) return undefined;
  const mode = typeof scrubbed.mode === 'string' && MODES.some((item) => item.slug === scrubbed.mode)
    ? scrubbed.mode
    : 'code';
  const id = typeof scrubbed.id === 'string' && scrubbed.id.trim()
    ? normalizeName(scrubbed.id)
    : normalizeName(title);
  const agent = typeof scrubbed.agent === 'string' && scrubbed.agent.trim()
    ? normalizeName(scrubbed.agent)
    : undefined;
  return {
    id: id || `preset-${Date.now()}`,
    title: title.slice(0, 80),
    description: typeof scrubbed.description === 'string' ? redactSecrets(scrubbed.description).slice(0, 200) : '',
    mode,
    prompt,
    agent,
    inputRequired: scrubbed.inputRequired === true,
    icon: MODES.find((item) => item.slug === mode)?.icon,
    source,
  };
}

/**
 * @param {string} file
 * @param {TaskPreset['source']} source
 * @returns {TaskPreset[]}
 */
function readPresetFile(file, source) {
  try {
    const parsed = JSON.parse(stripBom(fs.readFileSync(file, 'utf8')));
    const list = Array.isArray(parsed)
      ? parsed
      : (parsed && typeof parsed === 'object' && Array.isArray(parsed.presets) ? parsed.presets : []);
    return list
      .map((/** @type {unknown} */ item) => sanitizePreset(item, source))
      .filter((/** @type {TaskPreset | undefined} */ item) => Boolean(item));
  } catch {
    return [];
  }
}

/**
 * Built-in + file presets + user settings presets.
 * Precedence: project > user setting > user file > built-in.
 *
 * @param {LibraryPaths} paths
 * @param {unknown[]} [settingPresets]
 * @returns {TaskPreset[]}
 */
export function loadTaskPresets(paths, settingPresets = []) {
  /** @type {Map<string, TaskPreset>} */
  const merged = new Map();
  for (const preset of BUILTIN_TASK_PRESETS) merged.set(preset.id, preset);
  for (const preset of readPresetFile(presetsFilePath('user', paths), 'user')) merged.set(preset.id, preset);
  for (const raw of settingPresets) {
    const preset = sanitizePreset(raw, 'user');
    if (preset) merged.set(preset.id, preset);
  }
  if (paths.cwd) {
    for (const preset of readPresetFile(presetsFilePath('project', paths), 'project')) merged.set(preset.id, preset);
  }
  return [...merged.values()];
}

/**
 * Strips non-persistent fields and ensures no secret fields or tokens are written.
 * @param {TaskPreset} preset
 * @returns {Record<string, unknown>}
 */
function toStoredPreset(preset) {
  const { source: _source, icon: _icon, ...rest } = preset;
  void _source;
  void _icon;
  return scrubDeep(rest);
}

/**
 * Writes a custom preset to a presets.json file after stripping secrets.
 * @param {Record<string, unknown>} raw
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @returns {TaskPreset}
 */
export function savePresetToFile(raw, scope, paths) {
  if (hasSecretFieldName(raw)) {
    throw new Error('Secrets cannot be stored in task presets.');
  }
  const preset = sanitizePreset(raw, scope);
  if (!preset) {
    throw new Error('A preset needs a title and a prompt.');
  }
  const file = presetsFilePath(scope, paths);
  const existing = readPresetFile(file, scope).filter((entry) => entry.id !== preset.id);
  const next = [...existing.map(toStoredPreset), toStoredPreset(preset)];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  atomicWriteFileSync(file, `${JSON.stringify(next, null, 2)}\n`);
  return preset;
}

/**
 * Deletes a preset from a presets.json file.
 * @param {string} id
 * @param {LibraryScope} scope
 * @param {LibraryPaths} paths
 * @returns {boolean}
 */
export function deletePresetFromFile(id, scope, paths) {
  const file = presetsFilePath(scope, paths);
  const existing = readPresetFile(file, scope);
  const next = existing.filter((entry) => entry.id !== id);
  if (next.length === existing.length) return false;
  atomicWriteFileSync(file, `${JSON.stringify(next.map(toStoredPreset), null, 2)}\n`);
  return true;
}

/**
 * Fills `{{input}}` in a preset prompt template.
 * @param {{ prompt: string }} preset
 * @param {string} input
 * @returns {string}
 */
export function applyPresetPrompt(preset, input) {
  const text = String(input || '').trim();
  if (preset.prompt.includes('{{input}}')) {
    return preset.prompt
      .replace(/\{\{input\}\}/g, text)
      .replace(/\n{3,}/g, '\n\n')
      .replace(/[ \t]+$/gm, '')
      .trim();
  }
  return text ? `${preset.prompt.trim()}\n\n${text}` : preset.prompt.trim();
}
