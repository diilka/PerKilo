import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { computeContentHash } from '@perkilo/host-files';
import {
  atomicWriteFileSync,
  ensurePrivateDirSync,
  getDefaultBaseDir,
  safeFileId,
} from '@perkilo/storage';

/**
 * @typedef {{
 *   relativePath: string,
 *   existedBefore: boolean,
 *   previousContentBase64: string | null,
 *   previousHash: string | null,
 *   postWriteHash: string | null,
 * }} CheckpointFileEntry
 *
 * @typedef {{
 *   checkpointId: string,
 *   sessionId: string,
 *   turnIndex: number,
 *   label: string,
 *   createdAt: number,
 *   conversationBoundary: {
 *     messageCount: number,
 *     compacted: boolean,
 *   },
 *   unknownCommandState: {
 *     hasUnconfirmed: boolean,
 *     commands: string[],
 *   },
 *   files: CheckpointFileEntry[],
 * }} CheckpointRecord
 */

/**
 * Persists and loads per-session checkpoints using crash-consistent atomic writes.
 */
export class CheckpointManager {
  /**
   * @param {{ baseDir?: string }} [options]
   */
  constructor(options = {}) {
    this.baseDir = options.baseDir ?? getDefaultBaseDir();
    this.rootDir = path.join(this.baseDir, 'checkpoints');
  }

  /**
   * @param {string} sessionId
   * @returns {string}
   */
  sessionDir(sessionId) {
    return path.join(this.rootDir, safeFileId(sessionId, 'session'));
  }

  /**
   * Creates and atomically persists a checkpoint before or around file writes.
   *
   * @param {{
   *   sessionId: string,
   *   turnIndex: number,
   *   label?: string,
   *   conversationBoundary: { messageCount: number, compacted?: boolean },
   *   unknownCommandState?: { hasUnconfirmed?: boolean, commands?: string[] },
   *   files: Array<{
   *     relativePath: string,
   *     existedBefore: boolean,
   *     previousContent?: string | Buffer | null,
   *     postWriteContent?: string | Buffer | null,
   *   }>,
   * }} params
   * @returns {CheckpointRecord}
   */
  createCheckpoint(params) {
    const dir = this.sessionDir(params.sessionId);
    ensurePrivateDirSync(dir);

    const checkpointId = `cp-${String(params.turnIndex).padStart(4, '0')}-${randomUUID().slice(0, 8)}`;
    /** @type {CheckpointFileEntry[]} */
    const fileEntries = params.files.map((f) => {
      let previousContentBase64 = null;
      let previousHash = null;
      if (f.existedBefore && f.previousContent !== null && f.previousContent !== undefined) {
        const buf = Buffer.isBuffer(f.previousContent)
          ? f.previousContent
          : Buffer.from(String(f.previousContent), 'utf8');
        previousContentBase64 = buf.toString('base64');
        previousHash = computeContentHash(buf.toString('utf8'));
      }

      let postWriteHash = null;
      if (f.postWriteContent !== null && f.postWriteContent !== undefined) {
        const postStr = Buffer.isBuffer(f.postWriteContent)
          ? f.postWriteContent.toString('utf8')
          : String(f.postWriteContent);
        postWriteHash = computeContentHash(postStr);
      }

      return {
        relativePath: f.relativePath,
        existedBefore: Boolean(f.existedBefore),
        previousContentBase64,
        previousHash,
        postWriteHash,
      };
    });

    /** @type {CheckpointRecord} */
    const record = {
      checkpointId,
      sessionId: params.sessionId,
      turnIndex: params.turnIndex,
      label: params.label || `Turn ${params.turnIndex}`,
      createdAt: Date.now(),
      conversationBoundary: {
        messageCount: params.conversationBoundary.messageCount,
        compacted: Boolean(params.conversationBoundary.compacted),
      },
      unknownCommandState: {
        hasUnconfirmed: Boolean(params.unknownCommandState?.hasUnconfirmed),
        commands: Array.isArray(params.unknownCommandState?.commands)
          ? params.unknownCommandState.commands.slice(0, 20)
          : [],
      },
      files: fileEntries,
    };

    const filePath = path.join(dir, `${checkpointId}.json`);
    atomicWriteFileSync(filePath, `${JSON.stringify(record, null, 2)}\n`);
    return record;
  }

  /**
   * Lists checkpoints for a session, sorted newest first, skipping corrupted entries safely.
   * @param {string} sessionId
   * @returns {CheckpointRecord[]}
   */
  listCheckpoints(sessionId) {
    const dir = this.sessionDir(sessionId);
    if (!fs.existsSync(dir)) return [];
    /** @type {CheckpointRecord[]} */
    const out = [];
    for (const file of fs.readdirSync(dir)) {
      if (!file.endsWith('.json')) continue;
      try {
        const parsed = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        if (parsed && typeof parsed.checkpointId === 'string') {
          out.push(parsed);
        }
      } catch {
        // Ignore partially written or corrupted checkpoint
      }
    }
    out.sort((a, b) => b.createdAt - a.createdAt);
    return out;
  }

  /**
   * @param {string} sessionId
   * @param {string} checkpointId
   * @returns {CheckpointRecord | null}
   */
  getCheckpoint(sessionId, checkpointId) {
    const filePath = path.join(this.sessionDir(sessionId), `${safeFileId(checkpointId, 'cp')}.json`);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      return null;
    }
  }
}
