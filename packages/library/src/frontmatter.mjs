/**
 * Ported from PerplexiCode-Kilo (src/core/agents.ts, src/core/library.ts)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */

/**
 * @typedef {{ data: Record<string, string>, body: string }} FrontmatterResult
 */

/** @type {RegExp} */
export const LIBRARY_NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/**
 * Strips UTF-8 BOM if present.
 * @param {string} text
 * @returns {string}
 */
export function stripBom(text) {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * @param {string} value
 * @returns {string}
 */
function unquote(value) {
  return value.replace(/^["']|["']$/g, '').trim();
}

/**
 * Minimal YAML frontmatter reader: `key: value` pairs, quoted values, `[a, b]` and `- item` lists.
 * @param {string} text
 * @returns {FrontmatterResult}
 */
export function parseFrontmatter(text) {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  const match = normalized.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!match) {
    return { data: {}, body: normalized.trim() };
  }
  /** @type {Record<string, string>} */
  const data = {};
  /** @type {string | undefined} */
  let listKey;
  for (const line of match[1].split('\n')) {
    const item = line.match(/^\s+-\s+(.*)$/);
    if (item && listKey) {
      data[listKey] = data[listKey] ? `${data[listKey]}, ${unquote(item[1])}` : unquote(item[1]);
      continue;
    }
    const pair = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!pair) {
      continue;
    }
    const value = pair[2].trim();
    listKey = value === '' ? pair[1] : undefined;
    data[pair[1]] = value.startsWith('[') && value.endsWith(']')
      ? value.slice(1, -1).split(',').map((entry) => unquote(entry.trim())).filter(Boolean).join(', ')
      : unquote(value);
  }
  return { data, body: match[2].trim() };
}

/**
 * Splits "Read, Grep, Bash(git diff:*)" while keeping commas inside parentheses.
 * @param {string} value
 * @returns {string[]}
 */
export function splitToolList(value) {
  /** @type {string[]} */
  const out = [];
  let depth = 0;
  let current = '';
  for (const char of value) {
    if (char === '(') depth += 1;
    if (char === ')') depth = Math.max(0, depth - 1);
    if (char === ',' && depth === 0) {
      if (current.trim()) out.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

/**
 * Normalizes an agent/skill/preset identifier.
 * @param {string} value
 * @returns {string}
 */
export function normalizeName(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
}

/**
 * Escapes a YAML scalar when it contains special characters.
 * @param {string} value
 * @returns {string}
 */
export function yamlValue(value) {
  const single = String(value || '').replace(/\s+/g, ' ').trim();
  return /[:#[\]{},&*!|>'"%@`]/.test(single) ? JSON.stringify(single) : single;
}
