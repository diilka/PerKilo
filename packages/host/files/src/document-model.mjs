import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import { resolveRealPathSafe } from '@perkilo/policy';

/**
 * @typedef {{
 *   canonicalPath: string,
 *   content: string,
 *   hash: string,
 *   dirty: boolean,
 *   baseDiskHash: string | null,
 *   updatedAt: number,
 * }} OpenDocumentRecord
 *
 * @typedef {{
 *   exists: boolean,
 *   content: string | null,
 *   hash: string | null,
 *   dirty: boolean,
 *   baseDiskHash: string | null,
 *   diskHash: string | null,
 *   diskConflict: boolean,
 *   source: 'open-document' | 'disk' | 'none',
 *   size: number,
 * }} DocumentStateSnapshot
 *
 * @typedef {{
 *   seq: number,
 *   sessionId: string,
 *   path: string,
 *   realPath: string,
 *   beforeContent: string | null,
 *   beforeHash: string | null,
 *   afterContent: string,
 *   afterHash: string,
 *   created: boolean,
 *   added: number,
 *   removed: number,
 *   ts: number,
 * }} CheckpointRecord
 */

/**
 * @param {string} content
 * @returns {string}
 */
export function computeContentHash(content) {
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

/**
 * Single source of truth for open/unsaved documents and checkpoint coordination.
 * Both `readFile` and `previewEdit`/`applyEdit` read and update state through this store,
 * preventing independent/divergent copies of file contents.
 */
export class DocumentStore {
  /**
   * @param {{ now?: () => number }} [options]
   */
  constructor(options = {}) {
    this.now = options.now ?? (() => Date.now());
    /** @type {Map<string, OpenDocumentRecord>} */
    this.openDocs = new Map();
    /** @type {CheckpointRecord[]} */
    this.checkpoints = [];
    this.checkpointSeq = 0;
  }

  /**
   * @param {string} filePath
   * @returns {string}
   */
  canonicalKey(filePath) {
    return resolveRealPathSafe(filePath) || filePath;
  }

  /**
   * Opens or syncs a clean document from disk content.
   * @param {string} filePath
   * @param {string} content
   * @returns {OpenDocumentRecord}
   */
  openDocument(filePath, content) {
    const key = this.canonicalKey(filePath);
    const hash = computeContentHash(content);
    /** @type {OpenDocumentRecord} */
    const record = {
      canonicalPath: key,
      content,
      hash,
      dirty: false,
      baseDiskHash: hash,
      updatedAt: this.now(),
    };
    this.openDocs.set(key, record);
    return { ...record };
  }

  /**
   * Sets unsaved in-memory buffer content (dirty: true) for an open document.
   * @param {string} filePath
   * @param {string} unsavedContent
   * @param {string | null} [baseDiskHash]
   * @returns {OpenDocumentRecord}
   */
  setUnsavedContent(filePath, unsavedContent, baseDiskHash) {
    const key = this.canonicalKey(filePath);
    const existing = this.openDocs.get(key);
    let resolvedBase = baseDiskHash !== undefined ? baseDiskHash : existing?.baseDiskHash ?? null;
    if (resolvedBase === null && fs.existsSync(key)) {
      resolvedBase = computeContentHash(fs.readFileSync(key, 'utf8'));
    }
    /** @type {OpenDocumentRecord} */
    const record = {
      canonicalPath: key,
      content: unsavedContent,
      hash: computeContentHash(unsavedContent),
      dirty: true,
      baseDiskHash: resolvedBase,
      updatedAt: this.now(),
    };
    this.openDocs.set(key, record);
    return { ...record };
  }

  /**
   * Marks a document as saved after atomic write.
   * @param {string} filePath
   * @param {string} savedContent
   * @returns {OpenDocumentRecord | undefined}
   */
  markSaved(filePath, savedContent) {
    const key = this.canonicalKey(filePath);
    if (!this.openDocs.has(key)) {
      return undefined;
    }
    const hash = computeContentHash(savedContent);
    /** @type {OpenDocumentRecord} */
    const record = {
      canonicalPath: key,
      content: savedContent,
      hash,
      dirty: false,
      baseDiskHash: hash,
      updatedAt: this.now(),
    };
    this.openDocs.set(key, record);
    return { ...record };
  }

  /**
   * @param {string} filePath
   * @returns {boolean}
   */
  closeDocument(filePath) {
    return this.openDocs.delete(this.canonicalKey(filePath));
  }

  /**
   * @param {string} filePath
   * @returns {OpenDocumentRecord | undefined}
   */
  getDocument(filePath) {
    const rec = this.openDocs.get(this.canonicalKey(filePath));
    return rec ? { ...rec } : undefined;
  }

  /**
   * Reads the authoritative state of a file (open-document buffer if dirty, otherwise disk).
   * @param {string} absPath
   * @param {string | undefined} realPath
   * @returns {Promise<DocumentStateSnapshot>}
   */
  async readCurrentState(absPath, realPath) {
    const targetPath = realPath || absPath;
    const key = this.canonicalKey(targetPath);
    const openDoc = this.openDocs.get(key);

    let diskContent = null;
    let diskHash = null;
    let diskSize = 0;
    let diskExists = false;

    try {
      const stat = await fs.promises.stat(targetPath);
      if (stat.isFile()) {
        diskExists = true;
        diskSize = stat.size;
        diskContent = await fs.promises.readFile(targetPath, 'utf8');
        diskHash = computeContentHash(diskContent);
      }
    } catch (err) {
      if (/** @type {NodeJS.ErrnoException} */ (err).code !== 'ENOENT') {
        throw err;
      }
    }

    if (openDoc && openDoc.dirty) {
      const diskConflict = openDoc.baseDiskHash !== diskHash;
      return {
        exists: true,
        content: openDoc.content,
        hash: openDoc.hash,
        dirty: true,
        baseDiskHash: openDoc.baseDiskHash,
        diskHash,
        diskConflict,
        source: 'open-document',
        size: Buffer.byteLength(openDoc.content, 'utf8'),
      };
    }

    if (diskExists && diskContent !== null) {
      if (openDoc && openDoc.hash !== diskHash) {
        this.openDocument(targetPath, diskContent);
      }
      return {
        exists: true,
        content: diskContent,
        hash: diskHash,
        dirty: false,
        baseDiskHash: diskHash,
        diskHash,
        diskConflict: false,
        source: 'disk',
        size: diskSize,
      };
    }

    return {
      exists: false,
      content: null,
      hash: null,
      dirty: false,
      baseDiskHash: null,
      diskHash: null,
      diskConflict: false,
      source: 'none',
      size: 0,
    };
  }

  /**
   * Records a checkpoint entry for an applied edit.
   * @param {Omit<CheckpointRecord, 'seq' | 'ts'>} entry
   * @returns {CheckpointRecord}
   */
  recordCheckpoint(entry) {
    this.checkpointSeq += 1;
    /** @type {CheckpointRecord} */
    const record = {
      ...entry,
      seq: this.checkpointSeq,
      ts: this.now(),
    };
    this.checkpoints.push(record);
    return record;
  }

  /**
   * @returns {CheckpointRecord[]}
   */
  listCheckpoints() {
    return this.checkpoints.map((cp) => ({ ...cp }));
  }
}
