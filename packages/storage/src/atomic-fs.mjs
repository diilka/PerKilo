import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { StorageError, STORAGE_ERROR_CODES } from './errors.mjs';

export const DIR_MODE = 0o700;
export const FILE_MODE = 0o600;

/**
 * Returns the default PerKilo Application Support directory.
 * @returns {string}
 */
export function getDefaultBaseDir() {
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'PerKilo');
  }
  const xdg = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'PerKilo');
}

/**
 * Ensures a directory exists with restricted permissions (0700).
 * @param {string} dirPath
 */
export function ensurePrivateDirSync(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true, mode: DIR_MODE });
}

/**
 * Sanitizes an identifier for safe use as a filename (prevents traversal and invalid chars).
 * @param {string} id
 * @param {string} [fallback]
 * @returns {string}
 */
export function safeFileId(id, fallback = 'item') {
  if (typeof id !== 'string' || id.trim().length === 0) {
    return fallback;
  }
  const cleaned = id.replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '');
  return cleaned.length > 0 ? cleaned.slice(0, 128) : fallback;
}

/**
 * Atomically writes a string or Buffer to targetPath using temp file + fsync + rename.
 * Cleans up the temporary file on any failure.
 *
 * @param {string} targetPath
 * @param {string | Uint8Array} data
 * @param {{ mode?: number }} [options]
 */
export function atomicWriteFileSync(targetPath, data, options = {}) {
  const mode = options.mode ?? FILE_MODE;
  const dir = path.dirname(targetPath);
  ensurePrivateDirSync(dir);

  const tmpName = `.${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const tmpPath = path.join(dir, tmpName);
  let fd;

  try {
    fd = fs.openSync(tmpPath, 'wx', mode);
    const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data);
    let offset = 0;
    while (offset < buffer.length) {
      offset += fs.writeSync(fd, buffer, offset, buffer.length - offset);
    }
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore close error during cleanup
      }
    }
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // ignore unlink error during cleanup
    }
    throw new StorageError(
      STORAGE_ERROR_CODES.ERR_IO_FAILED,
      `Atomic write failed for ${path.basename(targetPath)}: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err }
    );
  }
}

/**
 * Moves or copies a corrupted file into a quarantine directory with a diagnostic sidecar.
 *
 * @param {string} filePath
 * @param {string} quarantineDir
 * @param {{ reason: string, details?: Record<string, unknown> }} diagnostic
 * @returns {string} Path to the quarantined file
 */
export function quarantineFileSync(filePath, quarantineDir, diagnostic) {
  ensurePrivateDirSync(quarantineDir);
  const stamp = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const baseName = path.basename(filePath);
  const quarantinedPath = path.join(quarantineDir, `${baseName}.${stamp}.corrupt`);
  const metaPath = `${quarantinedPath}.diag.json`;

  if (fs.existsSync(filePath)) {
    fs.renameSync(filePath, quarantinedPath);
  }
  atomicWriteFileSync(
    metaPath,
    JSON.stringify(
      {
        originalFile: baseName,
        quarantinedAt: new Date().toISOString(),
        reason: diagnostic.reason,
        details: diagnostic.details ?? null,
      },
      null,
      2
    )
  );
  return quarantinedPath;
}
