import * as fs from 'node:fs';
import * as path from 'node:path';
import { redactSecrets } from '@perkilo/protocol';
import {
  getDefaultBaseDir,
  restoreInterruptedSession,
  safeFileId,
  sessionsDir,
} from '@perkilo/storage';

/**
 * @typedef {{
 *   sessionId: string,
 *   title: string,
 *   projectRoot: string,
 *   mode: string,
 *   status: string,
 *   updatedAt: number,
 *   createdAt: number,
 *   messageCount: number,
 *   corrupted?: boolean,
 * }} HistorySessionSummary
 */

/**
 * Reads a session summary safely from `.json` snapshot or `.jsonl` journal.
 * Returns null when the file is corrupted or incompatible.
 * @param {string} dir
 * @param {string} fileName
 * @returns {HistorySessionSummary | null}
 */
function readSessionSummarySafe(dir, fileName) {
  const fullPath = path.join(dir, fileName);
  try {
    const raw = fs.readFileSync(fullPath, 'utf8');
    if (fileName.endsWith('.json')) {
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || typeof parsed.sessionId !== 'string') {
        return null;
      }
      const messages = Array.isArray(parsed.messages) ? parsed.messages : [];
      const firstUser = messages.find((/** @type {any} */ m) => m && m.role === 'user' && typeof m.content === 'string');
      const title = typeof parsed.title === 'string' && parsed.title.trim()
        ? parsed.title.trim()
        : (firstUser ? firstUser.content.slice(0, 80) : parsed.sessionId);
      return {
        sessionId: parsed.sessionId,
        title: redactSecrets(title),
        projectRoot: typeof parsed.projectRoot === 'string' ? parsed.projectRoot : '',
        mode: typeof parsed.mode === 'string' ? parsed.mode : 'code',
        status: typeof parsed.status === 'string' ? parsed.status : 'idle',
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : fs.statSync(fullPath).mtimeMs,
        createdAt: typeof parsed.createdAt === 'number' ? parsed.createdAt : fs.statSync(fullPath).birthtimeMs,
        messageCount: messages.length,
      };
    }
    if (fileName.endsWith('.jsonl')) {
      const sessionId = fileName.replace(/\.jsonl$/, '');
      const lines = raw.split('\n').filter((l) => l.trim().length > 0);
      let title = sessionId;
      let mode = 'code';
      let projectRoot = '';
      let status = 'interrupted';
      let updatedAt = fs.statSync(fullPath).mtimeMs;
      for (const line of lines) {
        try {
          const ev = JSON.parse(line);
          if (typeof ev?.ts === 'number') updatedAt = ev.ts;
          if (typeof ev?.mode === 'string') mode = ev.mode;
          if (typeof ev?.projectRoot === 'string') projectRoot = ev.projectRoot;
          if (typeof ev?.status === 'string') status = ev.status;
          if (typeof ev?.prompt === 'string' && title === sessionId) {
            title = ev.prompt.slice(0, 80);
          }
        } catch {
          // Skip malformed journal line
        }
      }
      return {
        sessionId,
        title: redactSecrets(title),
        projectRoot,
        mode,
        status,
        updatedAt,
        createdAt: updatedAt,
        messageCount: lines.length,
      };
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Manages task history search, opening, individual deletion, confirmed clear, and user task export.
 */
export class HistoryManager {
  /**
   * @param {{ baseDir?: string, dir?: string }} [options]
   */
  constructor(options = {}) {
    this.baseDir = options.baseDir ?? getDefaultBaseDir();
    this.dir = options.dir ?? sessionsDir(this.baseDir);
  }

  /**
   * Lists and searches sessions safely without throwing on empty or corrupted entries.
   * @param {{ query?: string, projectRoot?: string, limit?: number, offset?: number }} [params]
   * @returns {{ sessions: HistorySessionSummary[], total: number, corruptedCount: number }}
   */
  listSessions(params = {}) {
    if (!fs.existsSync(this.dir)) {
      return { sessions: [], total: 0, corruptedCount: 0 };
    }

    const entries = fs.readdirSync(this.dir);
    /** @type {Map<string, HistorySessionSummary>} */
    const byId = new Map();
    let corruptedCount = 0;

    // Prefer .json snapshots first, then .jsonl journals
    const jsonFiles = entries.filter((f) => f.endsWith('.json')).sort();
    const jsonlFiles = entries.filter((f) => f.endsWith('.jsonl')).sort();

    for (const f of jsonFiles) {
      const summary = readSessionSummarySafe(this.dir, f);
      if (summary) {
        byId.set(summary.sessionId, summary);
      } else {
        corruptedCount += 1;
      }
    }
    for (const f of jsonlFiles) {
      const summary = readSessionSummarySafe(this.dir, f);
      if (summary && !byId.has(summary.sessionId)) {
        byId.set(summary.sessionId, summary);
      } else if (!summary) {
        corruptedCount += 1;
      }
    }

    let list = [...byId.values()];
    if (params.projectRoot) {
      list = list.filter((s) => s.projectRoot === params.projectRoot);
    }
    if (params.query && params.query.trim()) {
      const q = params.query.trim().toLowerCase();
      list = list.filter((s) => (
        s.sessionId.toLowerCase().includes(q)
        || s.title.toLowerCase().includes(q)
        || s.mode.toLowerCase().includes(q)
        || s.projectRoot.toLowerCase().includes(q)
      ));
    }

    list.sort((a, b) => b.updatedAt - a.updatedAt);
    const total = list.length;
    const offset = Math.max(0, params.offset ?? 0);
    const limit = Math.max(1, params.limit ?? 100);
    return {
      sessions: list.slice(offset, offset + limit),
      total,
      corruptedCount,
    };
  }

  /**
   * Opens a session snapshot and/or interrupted journal safely.
   * @param {string} sessionId
   */
  openSession(sessionId) {
    const safeId = safeFileId(sessionId, 'session');
    const jsonPath = path.join(this.dir, `${safeId}.json`);
    const jsonlPath = path.join(this.dir, `${safeId}.jsonl`);

    let snapshot = null;
    if (fs.existsSync(jsonPath)) {
      try {
        snapshot = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
      } catch {
        return { ok: false, error: 'Corrupted session snapshot', sessionId };
      }
    }

    let recovery = null;
    if (fs.existsSync(jsonlPath)) {
      try {
        recovery = restoreInterruptedSession(sessionId, { baseDir: this.baseDir, dir: this.dir });
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : 'Corrupted session journal',
          sessionId,
        };
      }
    }

    if (!snapshot && !recovery) {
      return { ok: false, error: 'Session not found', sessionId };
    }

    return {
      ok: true,
      sessionId,
      snapshot,
      recovery,
    };
  }

  /**
   * Deletes an individual task. If it is currently active, invokes `onAbortActive` first
   * to cancel running operations and release resources before removing files.
   *
   * @param {string} sessionId
   * @param {{ activeSessionId?: string | null, onAbortActive?: (id: string) => Promise<void> | void }} [options]
   */
  async deleteSession(sessionId, options = {}) {
    if (options.activeSessionId && options.activeSessionId === sessionId && options.onAbortActive) {
      await options.onAbortActive(sessionId);
    }

    const safeId = safeFileId(sessionId, 'session');
    const candidates = [
      path.join(this.dir, `${safeId}.json`),
      path.join(this.dir, `${safeId}.jsonl`),
    ];
    let removed = 0;
    for (const file of candidates) {
      if (fs.existsSync(file)) {
        fs.rmSync(file, { force: true });
        removed += 1;
      }
    }

    return {
      ok: removed > 0,
      sessionId,
      removedFiles: removed,
    };
  }

  /**
   * Clears all history ONLY when explicitly confirmed (`confirmed === true`).
   * @param {{ confirmed: boolean, activeSessionId?: string | null, onAbortActive?: (id: string) => Promise<void> | void }} options
   */
  async clearHistory(options) {
    if (!options || options.confirmed !== true) {
      return { ok: false, cleared: 0, reason: 'Confirmation required before clearing history' };
    }
    if (options.activeSessionId && options.onAbortActive) {
      await options.onAbortActive(options.activeSessionId);
    }
    if (!fs.existsSync(this.dir)) {
      return { ok: true, cleared: 0 };
    }
    let cleared = 0;
    for (const entry of fs.readdirSync(this.dir)) {
      if (entry.endsWith('.json') || entry.endsWith('.jsonl')) {
        fs.rmSync(path.join(this.dir, entry), { force: true });
        cleared += 1;
      }
    }
    return { ok: true, cleared };
  }

  /**
   * Exports a single user-selected task conversation (distinct from copyDiagnostics).
   * Secrets are redacted, while conversation text is preserved for the user.
   *
   * @param {string} sessionId
   * @param {{ format?: 'markdown' | 'json' }} [options]
   */
  exportTask(sessionId, options = {}) {
    const opened = this.openSession(sessionId);
    if (!opened.ok) {
      return { ok: false, error: opened.error };
    }
    const format = options.format === 'json' ? 'json' : 'markdown';
    const snap = opened.snapshot || {};
    const messages = Array.isArray(snap.messages) ? snap.messages : [];
    const title = redactSecrets(typeof snap.title === 'string' ? snap.title : sessionId);

    const safePayload = {
      exportType: 'user_task_export',
      sessionId,
      title,
      mode: typeof snap.mode === 'string' ? snap.mode : 'code',
      projectRoot: typeof snap.projectRoot === 'string' ? snap.projectRoot : '',
      exportedAt: new Date().toISOString(),
      messages: messages.map((/** @type {any} */ m) => ({
        role: m.role,
        content: redactSecrets(String(m.content || '')),
      })),
    };

    if (format === 'json') {
      return {
        ok: true,
        format: 'json',
        filename: `${safeFileId(sessionId, 'task')}.json`,
        content: JSON.stringify(safePayload, null, 2),
      };
    }

    const mdLines = [
      `# PerKilo Task Export: ${title}`,
      `- **Session ID:** ${sessionId}`,
      `- **Mode:** ${safePayload.mode}`,
      `- **Exported At:** ${safePayload.exportedAt}`,
      '',
      ...safePayload.messages.map((/** @type {any} */ m) => `## ${String(m.role).toUpperCase()}\n\n${m.content}\n`),
    ];
    return {
      ok: true,
      format: 'markdown',
      filename: `${safeFileId(sessionId, 'task')}.md`,
      content: mdLines.join('\n'),
    };
  }
}
