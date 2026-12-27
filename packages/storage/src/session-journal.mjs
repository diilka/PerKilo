import fs from 'node:fs';
import path from 'node:path';
import { containsSecretLeak, redactSecrets } from '@perkilo/protocol';
import {
  atomicWriteFileSync,
  DIR_MODE,
  ensurePrivateDirSync,
  FILE_MODE,
  getDefaultBaseDir,
  quarantineFileSync,
  safeFileId,
} from './atomic-fs.mjs';
import { StorageError, STORAGE_ERROR_CODES } from './errors.mjs';
import { applySchemaMigrations } from './migrations.mjs';
import { redactJournalEvent, scrubDeep } from './redact-utils.mjs';

export const SESSION_SCHEMA_VERSION = 1;

/**
 * Resolves the sessions directory inside baseDir.
 * @param {string} [baseDir]
 * @returns {string}
 */
export function sessionsDir(baseDir = getDefaultBaseDir()) {
  return path.join(baseDir, 'sessions');
}

/**
 * Counts valid/non-empty lines in an existing JSONL file to initialize seq.
 * @param {string} filePath
 * @returns {number}
 */
function countNonEmptyLines(filePath) {
  try {
    const text = fs.readFileSync(filePath, 'utf8');
    return text.split('\n').filter((line) => line.trim().length > 0).length;
  } catch {
    return 0;
  }
}

export class SessionJournal {
  /**
   * @param {string} sessionId
   * @param {{
   *   baseDir?: string,
   *   dir?: string,
   *   targetVersion?: number,
   *   migrations?: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>
   * }} [options]
   */
  constructor(sessionId, options = {}) {
    if (typeof sessionId !== 'string' || sessionId.trim().length === 0) {
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_INVALID_ARGUMENT,
        'sessionId must be a non-empty string'
      );
    }
    this.sessionId = sessionId;
    this.safeId = safeFileId(sessionId, 'session');
    this.baseDir = options.baseDir ?? getDefaultBaseDir();
    this.dir = options.dir ?? sessionsDir(this.baseDir);
    this.quarantineDir = path.join(this.dir, 'quarantine');
    this.targetVersion = options.targetVersion ?? SESSION_SCHEMA_VERSION;
    this.migrations = options.migrations ?? {};

    ensurePrivateDirSync(this.dir);
    this.logFile = path.join(this.dir, `${this.safeId}.jsonl`);
    this.snapshotFile = path.join(this.dir, `${this.safeId}.json`);
    this.seq = countNonEmptyLines(this.logFile);
  }

  get logPath() {
    return this.logFile;
  }

  get snapshotPath() {
    return this.snapshotFile;
  }

  /**
   * Appends a single redacted event to the JSONL journal.
   * @param {Record<string, unknown>} event
   * @returns {Record<string, unknown>}
   */
  append(event) {
    this.seq += 1;
    const timed = {
      ...event,
      ts: Date.now(),
      seq: this.seq,
      sessionId: this.sessionId,
    };
    const safeEvent = redactJournalEvent(timed);
    fs.mkdirSync(this.dir, { recursive: true, mode: DIR_MODE });
    fs.appendFileSync(this.logFile, `${JSON.stringify(safeEvent)}\n`, { mode: FILE_MODE });
    return safeEvent;
  }

  /**
   * Atomically writes the session snapshot after scrubbing secrets.
   * @param {Record<string, unknown>} snapshotData
   */
  snapshot(snapshotData) {
    const scrubbed = scrubDeep(snapshotData);
    const payload = {
      schemaVersion: this.targetVersion,
      id: this.sessionId,
      updatedAt: Date.now(),
      ...scrubbed,
    };
    atomicWriteFileSync(this.snapshotFile, JSON.stringify(payload, null, 2), { mode: FILE_MODE });
    return payload;
  }

  /**
   * Records interrupted commands whose outcome could not be confirmed before crash/exit.
   * Never auto-replays them.
   * @param {string[]} commands
   */
  recordUnconfirmedCommands(commands) {
    for (const command of commands) {
      this.append({
        type: 'command_unconfirmed',
        command,
        status: 'outcome not confirmed',
      });
    }
  }

  /**
   * Loads JSONL events for a session. Any corrupted/truncated lines are quarantined into
   * `<quarantineDir>/<safeId>.corrupt.jsonl` with diagnostics so they are never silently lost.
   *
   * @param {string} sessionId
   * @param {{ baseDir?: string, dir?: string, quarantineCorrupted?: boolean }} [options]
   * @returns {{
   *   events: Array<Record<string, unknown>>,
   *   corruptedCount: number,
   *   diagnostics: Array<{ lineNumber: number, error: string, rawPreview: string }>,
   *   quarantinedPath: string | null
   * }}
   */
  static loadEvents(sessionId, options = {}) {
    const baseDir = options.baseDir ?? getDefaultBaseDir();
    const dir = options.dir ?? sessionsDir(baseDir);
    const quarantineDir = path.join(dir, 'quarantine');
    const id = safeFileId(sessionId, 'session');
    const logFile = path.join(dir, `${id}.jsonl`);

    if (!fs.existsSync(logFile)) {
      return { events: [], corruptedCount: 0, diagnostics: [], quarantinedPath: null };
    }

    const text = fs.readFileSync(logFile, 'utf8');
    const lines = text.split('\n');
    /** @type {Array<Record<string, unknown>>} */
    const events = [];
    /** @type {Array<{ lineNumber: number, error: string, rawPreview: string }>} */
    const diagnostics = [];
    /** @type {string[]} */
    const corruptedLines = [];

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line || line.trim().length === 0) continue;
      try {
        const parsed = JSON.parse(line);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('Journal line is not a JSON object');
        }
        events.push(scrubDeep(parsed));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const safePreview = redactSecrets(line).slice(0, 200);
        diagnostics.push({
          lineNumber: i + 1,
          error: msg,
          rawPreview: safePreview,
        });
        corruptedLines.push(
          JSON.stringify({
            lineNumber: i + 1,
            quarantinedAt: new Date().toISOString(),
            error: msg,
            rawLine: redactSecrets(line),
          })
        );
      }
    }

    let quarantinedPath = null;
    if (corruptedLines.length > 0 && options.quarantineCorrupted !== false) {
      ensurePrivateDirSync(quarantineDir);
      quarantinedPath = path.join(quarantineDir, `${id}.${Date.now()}.corrupt.jsonl`);
      atomicWriteFileSync(quarantinedPath, `${corruptedLines.join('\n')}\n`, { mode: FILE_MODE });
    }

    return {
      events,
      corruptedCount: corruptedLines.length,
      diagnostics,
      quarantinedPath,
    };
  }

  /**
   * Loads and validates/migrates a session snapshot.
   * Quarantines corrupted or unsupported-version snapshots instead of losing them silently.
   *
   * @param {string} sessionId
   * @param {{
   *   baseDir?: string,
   *   dir?: string,
   *   targetVersion?: number,
   *   migrations?: Record<number, (doc: Record<string, unknown>) => Record<string, unknown>>
   * }} [options]
   * @returns {{ ok: true, snapshot: Record<string, unknown>, migrated: boolean } | { ok: false, reason: string, error: string, quarantinedPath: string | null }}
   */
  static loadSnapshot(sessionId, options = {}) {
    const baseDir = options.baseDir ?? getDefaultBaseDir();
    const dir = options.dir ?? sessionsDir(baseDir);
    const quarantineDir = path.join(dir, 'quarantine');
    const id = safeFileId(sessionId, 'session');
    const snapshotFile = path.join(dir, `${id}.json`);
    const targetVersion = options.targetVersion ?? SESSION_SCHEMA_VERSION;
    const migrations = options.migrations ?? {};

    if (!fs.existsSync(snapshotFile)) {
      return { ok: false, reason: 'not_found', error: 'Snapshot file does not exist', quarantinedPath: null };
    }

    let rawText;
    try {
      rawText = fs.readFileSync(snapshotFile, 'utf8');
    } catch (err) {
      return {
        ok: false,
        reason: 'io_error',
        error: err instanceof Error ? err.message : String(err),
        quarantinedPath: null,
      };
    }

    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch (err) {
      const quarantinedPath = quarantineFileSync(snapshotFile, quarantineDir, {
        reason: 'invalid_json',
        details: { error: err instanceof Error ? err.message : String(err) },
      });
      return {
        ok: false,
        reason: STORAGE_ERROR_CODES.ERR_CORRUPTED_DATA,
        error: 'Snapshot contains invalid JSON and was quarantined',
        quarantinedPath,
      };
    }

    try {
      const { data, migrated } = applySchemaMigrations(parsed, targetVersion, migrations);
      const cleanSnapshot = scrubDeep(/** @type {Record<string, unknown>} */ (data));
      if (migrated) {
        atomicWriteFileSync(snapshotFile, JSON.stringify(cleanSnapshot, null, 2), { mode: FILE_MODE });
      }
      return { ok: true, snapshot: cleanSnapshot, migrated };
    } catch (err) {
      const reason = err instanceof StorageError ? err.code : STORAGE_ERROR_CODES.ERR_CORRUPTED_DATA;
      const quarantinedPath = quarantineFileSync(snapshotFile, quarantineDir, {
        reason,
        details: { error: err instanceof Error ? err.message : String(err) },
      });
      return {
        ok: false,
        reason,
        error: err instanceof Error ? err.message : String(err),
        quarantinedPath,
      };
    }
  }

  /**
   * Lists valid session summaries and reports any corrupted snapshots found.
   * @param {{ baseDir?: string, dir?: string, workspace?: string }} [options]
   */
  static listSessions(options = {}) {
    const baseDir = options.baseDir ?? getDefaultBaseDir();
    const dir = options.dir ?? sessionsDir(baseDir);
    if (!fs.existsSync(dir)) {
      return { sessions: [], corrupted: [] };
    }

    const files = fs.readdirSync(dir).filter((name) => name.endsWith('.json'));
    /** @type {Array<Record<string, unknown>>} */
    const sessions = [];
    /** @type {Array<{ file: string, reason: string, error: string, quarantinedPath: string | null }>} */
    const corrupted = [];

    for (const name of files) {
      const id = name.slice(0, -5);
      const res = SessionJournal.loadSnapshot(id, { ...options, dir });
      if (!res.ok) {
        corrupted.push({ file: name, reason: res.reason, error: res.error, quarantinedPath: res.quarantinedPath });
        continue;
      }
      const snap = res.snapshot;
      if (options.workspace && snap.workspace !== options.workspace) {
        continue;
      }
      sessions.push(snap);
    }

    sessions.sort((a, b) => Number(b.updatedAt ?? 0) - Number(a.updatedAt ?? 0));
    return { sessions, corrupted };
  }

  /**
   * Exports a redacted session bundle and verifies zero secret leaks.
   * @param {string} sessionId
   * @param {{ baseDir?: string, dir?: string }} [options]
   */
  static exportSession(sessionId, options = {}) {
    const snapshotResult = SessionJournal.loadSnapshot(sessionId, options);
    const eventsResult = SessionJournal.loadEvents(sessionId, { ...options, quarantineCorrupted: false });

    const bundle = scrubDeep({
      schemaVersion: SESSION_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      sessionId,
      snapshot: snapshotResult.ok ? snapshotResult.snapshot : null,
      snapshotStatus: snapshotResult.ok ? 'ok' : snapshotResult.reason,
      events: eventsResult.events,
      corruptedEventCount: eventsResult.corruptedCount,
    });

    const serialized = JSON.stringify(bundle);
    if (containsSecretLeak(serialized)) {
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_SECRET_FIELD_FORBIDDEN,
        'Exported session bundle failed secret-leak verification'
      );
    }

    return bundle;
  }

  /**
   * Explicitly deletes a single session's files upon user confirmation.
   * @param {string} sessionId
   * @param {{ confirmed: boolean, baseDir?: string, dir?: string }} options
   * @returns {{ deleted: boolean, removedFiles: string[] }}
   */
  static deleteSession(sessionId, options) {
    if (!options || options.confirmed !== true) {
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_CONFIRMATION_REQUIRED,
        'Explicit user confirmation (confirmed: true) is required to delete session history'
      );
    }
    const baseDir = options.baseDir ?? getDefaultBaseDir();
    const dir = options.dir ?? sessionsDir(baseDir);
    const id = safeFileId(sessionId, 'session');
    const candidates = [
      path.join(dir, `${id}.json`),
      path.join(dir, `${id}.jsonl`),
    ];
    /** @type {string[]} */
    const removedFiles = [];

    for (const filePath of candidates) {
      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
        removedFiles.push(filePath);
      }
    }

    const quarantineDir = path.join(dir, 'quarantine');
    if (fs.existsSync(quarantineDir)) {
      for (const entry of fs.readdirSync(quarantineDir)) {
        if (entry.startsWith(`${id}.`)) {
          const full = path.join(quarantineDir, entry);
          fs.unlinkSync(full);
          removedFiles.push(full);
        }
      }
    }

    return { deleted: removedFiles.length > 0, removedFiles };
  }

  /**
   * Explicitly clears all session history upon user confirmation.
   * @param {{ confirmed: boolean, baseDir?: string, dir?: string }} options
   * @returns {{ cleared: boolean, removedCount: number }}
   */
  static clearAllHistory(options) {
    if (!options || options.confirmed !== true) {
      throw new StorageError(
        STORAGE_ERROR_CODES.ERR_CONFIRMATION_REQUIRED,
        'Explicit user confirmation (confirmed: true) is required to clear all session history'
      );
    }
    const baseDir = options.baseDir ?? getDefaultBaseDir();
    const dir = options.dir ?? sessionsDir(baseDir);
    if (!fs.existsSync(dir)) {
      return { cleared: true, removedCount: 0 };
    }
    let removedCount = 0;
    for (const entry of fs.readdirSync(dir)) {
      const full = path.join(dir, entry);
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) {
        fs.rmSync(full, { recursive: true, force: true });
        removedCount += 1;
      } else {
        fs.unlinkSync(full);
        removedCount += 1;
      }
    }
    return { cleared: true, removedCount };
  }
}

/**
 * Analyzes journal events to detect interrupted work without auto-replaying side effects.
 * @param {Array<Record<string, unknown>>} events
 * @returns {{
 *   unknownCommands: string[],
 *   requestInFlight: boolean,
 *   unfinishedTools: string[],
 *   lastState: string | undefined
 * }}
 */
export function detectInterruptedWork(events) {
  /** @type {string[]} */
  const openCommands = [];
  /** @type {string[]} */
  const openTools = [];
  let requestInFlight = false;
  /** @type {string | undefined} */
  let lastState;

  for (const event of events) {
    switch (event.type) {
      case 'command_start':
        if (typeof event.command === 'string') {
          openCommands.push(event.command);
        }
        break;
      case 'command_end':
        if (typeof event.command === 'string') {
          const idx = openCommands.lastIndexOf(event.command);
          if (idx >= 0) openCommands.splice(idx, 1);
        }
        break;
      case 'command_unconfirmed':
        if (typeof event.command === 'string' && !openCommands.includes(event.command)) {
          openCommands.push(event.command);
        }
        break;
      case 'tool_start':
        if (typeof event.tool === 'string') {
          openTools.push(event.tool);
        }
        break;
      case 'tool_end':
      case 'denied':
        if (typeof event.tool === 'string') {
          const idx = openTools.lastIndexOf(event.tool);
          if (idx >= 0) openTools.splice(idx, 1);
        }
        break;
      case 'request_start':
        requestInFlight = true;
        break;
      case 'request_end':
        requestInFlight = false;
        break;
      case 'state':
        if (typeof event.state === 'string') {
          lastState = event.state;
        }
        break;
      case 'session_start':
        openCommands.length = 0;
        openTools.length = 0;
        requestInFlight = false;
        break;
      default:
        break;
    }
  }

  return {
    unknownCommands: openCommands,
    requestInFlight,
    unfinishedTools: openTools,
    lastState,
  };
}

/**
 * Generates a resume note for an interrupted session.
 * @param {{ unknownCommands: string[], unfinishedTools: string[] }} work
 * @returns {string}
 */
export function resumeNote(work) {
  const lines = ['[Session resumed after an interruption (crash, closed app, or lost connection).'];
  if (work.unknownCommands.length > 0) {
    lines.push(
      `Commands started before the interruption, outcome not confirmed: ${work.unknownCommands.map((cmd) => `\`${cmd}\``).join(', ')}. They may have partially or fully run. Do NOT re-run them blindly; first inspect the actual state (read_file, list_files, search_files) and only then decide.`
    );
  }
  if (work.unfinishedTools.length > 0) {
    lines.push(
      `Tool calls without a recorded result: ${work.unfinishedTools.join(', ')}. Re-read affected files before editing them.`
    );
  }
  lines.push('Continue the task from where it stopped.]');
  return lines.join(' ');
}

/**
 * Restores an interrupted session safely:
 * - Loads snapshot and events (quarantining corrupted records without silent loss)
 * - Detects interrupted work
 * - Appends `command_unconfirmed` markers for any commands without `command_end`
 * - Never auto-replays unconfirmed side effects
 *
 * @param {string} sessionId
 * @param {{ baseDir?: string, dir?: string }} [options]
 */
export function restoreInterruptedSession(sessionId, options = {}) {
  const snapshotResult = SessionJournal.loadSnapshot(sessionId, options);
  const eventsResult = SessionJournal.loadEvents(sessionId, options);
  const work = detectInterruptedWork(eventsResult.events);

  if (work.unknownCommands.length > 0) {
    const journal = new SessionJournal(sessionId, options);
    const alreadyMarked = new Set(
      eventsResult.events
        .filter((e) => e.type === 'command_unconfirmed' && typeof e.command === 'string')
        .map((e) => /** @type {string} */ (e.command))
    );
    const toMark = work.unknownCommands.filter((cmd) => !alreadyMarked.has(cmd));
    if (toMark.length > 0) {
      journal.recordUnconfirmedCommands(toMark);
    }
  }

  const isInterrupted =
    snapshotResult.ok &&
    (snapshotResult.snapshot.status === 'running' ||
      snapshotResult.snapshot.status === 'interrupted' ||
      work.unknownCommands.length > 0 ||
      work.unfinishedTools.length > 0 ||
      work.requestInFlight);

  return {
    sessionId,
    snapshotResult,
    events: eventsResult.events,
    corruptedEventCount: eventsResult.corruptedCount,
    eventDiagnostics: eventsResult.diagnostics,
    quarantinedEventsPath: eventsResult.quarantinedPath,
    interrupted: isInterrupted,
    interruptedWork: work,
    autoReplayed: false,
    resumeNote: isInterrupted ? resumeNote(work) : null,
  };
}
