/**
 * Safe ZIP reader (stored + deflate) with strict size, entry count, and path confinement.
 * Ported from PerplexiCode-Kilo (src/core/skillSources.ts)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */
import * as crypto from 'node:crypto';
import * as zlib from 'node:zlib';
import { safeRelativePath } from './sources.mjs';

/**
 * @typedef {{ path: string, content: Buffer }} SkillFile
 */

export const SKILL_ARCHIVE_LIMITS = {
  maxFiles: 200,
  maxTotalBytes: 8 * 1024 * 1024,
  maxFileBytes: 2 * 1024 * 1024,
};

/**
 * Computes a deterministic SHA-256 hash over all skill files.
 * @param {SkillFile[]} files
 * @returns {string}
 */
export function hashSkillFiles(files) {
  const hash = crypto.createHash('sha256');
  for (const file of [...files].sort((a, b) => a.path.localeCompare(b.path))) {
    hash.update(file.path)
      .update('\0')
      .update(crypto.createHash('sha256').update(file.content).digest('hex'))
      .update('\n');
  }
  return hash.digest('hex');
}

/**
 * Extracts a ZIP archive in memory with strict traversal, size, and corruption checks.
 * @param {Buffer} buffer
 * @returns {SkillFile[]}
 */
export function readZip(buffer) {
  let eocd = -1;
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 65_557); i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('Not a ZIP archive.');
  const count = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  if (count > SKILL_ARCHIVE_LIMITS.maxFiles * 2) {
    throw new Error(`Archive has too many entries (${count}).`);
  }
  /** @type {SkillFile[]} */
  const files = [];
  let total = 0;
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > buffer.length || buffer.readUInt32LE(offset) !== 0x02014b50) {
      throw new Error('Corrupt ZIP central directory.');
    }
    const method = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const size = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localOffset = buffer.readUInt32LE(offset + 42);
    if (offset + 46 + nameLength > buffer.length) {
      throw new Error('Corrupt ZIP central directory entry.');
    }
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf8');
    offset += 46 + nameLength + extraLength + commentLength;
    if (name.endsWith('/')) continue;
    const rel = safeRelativePath(name);
    if (!rel) throw new Error(`Archive entry "${name}" points outside the skill folder.`);
    if (size > SKILL_ARCHIVE_LIMITS.maxFileBytes) {
      throw new Error(`Archive entry "${name}" exceeds the ${Math.round(SKILL_ARCHIVE_LIMITS.maxFileBytes / (1024 * 1024))} MB per-file limit.`);
    }
    total += size;
    if (total > SKILL_ARCHIVE_LIMITS.maxTotalBytes) {
      throw new Error('Archive is larger than 8 MB unpacked.');
    }
    if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== 0x04034b50) {
      throw new Error('Corrupt ZIP local header.');
    }
    const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
    if (dataStart + compressedSize > buffer.length) {
      throw new Error(`Corrupt ZIP data range for "${name}".`);
    }
    const data = buffer.subarray(dataStart, dataStart + compressedSize);
    /** @type {Buffer} */
    let content;
    if (method === 0) {
      content = Buffer.from(data);
    } else if (method === 8) {
      content = zlib.inflateRawSync(data, { maxOutputLength: SKILL_ARCHIVE_LIMITS.maxFileBytes + 1 });
    } else {
      throw new Error(`Unsupported ZIP compression method ${method} for "${name}".`);
    }
    if (content.length !== size) {
      throw new Error(`ZIP entry "${name}" has an unexpected size.`);
    }
    files.push({ path: rel, content });
  }
  if (files.length > SKILL_ARCHIVE_LIMITS.maxFiles) {
    throw new Error(`Skill has too many files (${files.length}, limit ${SKILL_ARCHIVE_LIMITS.maxFiles}).`);
  }
  if (!files.some((file) => file.path === 'SKILL.md')) {
    const tops = new Set(files.map((file) => file.path.split('/')[0]));
    if (tops.size === 1 && files.every((file) => file.path.includes('/'))) {
      const top = [...tops][0];
      return files.map((file) => ({ path: file.path.slice(top.length + 1), content: file.content }));
    }
  }
  return files;
}
