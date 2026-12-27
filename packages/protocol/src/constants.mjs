export const PROTOCOL_VERSION = '1.0';
export const SUPPORTED_PROTOCOL_VERSIONS = Object.freeze(['1.0']);

export const MAX_ENVELOPE_BYTES = 1024 * 1024; // 1 MiB
export const MAX_PAYLOAD_BYTES = 960 * 1024;
export const MAX_ID_CHARS = 128;
export const MAX_PROMPT_CHARS = 200_000;
export const MAX_COMMAND_CHARS = 32_768;
export const MAX_PATH_CHARS = 4096;
export const MAX_TEXT_CHARS = 256_000;
export const MAX_ERROR_MESSAGE_CHARS = 2048;
export const MAX_ATTACHMENTS = 16;
export const MAX_ADDITIONAL_DIRS = 32;

export const HANDSHAKE_TIMEOUT_MS = 5000;
export const CANCEL_TIMEOUT_MS = 5000;
export const SHUTDOWN_GRACE_MS = 3000;
export const FORCE_KILL_GRACE_MS = 2000;
export const DEFAULT_APPROVAL_TTL_MS = 5 * 60 * 1000;

export const TERMINAL_OUTCOMES = Object.freeze(['completed', 'cancelled', 'failed']);
export const AGENT_MODES = Object.freeze(['code', 'architect', 'ask', 'debug', 'orchestrator', 'review']);
export const PERMISSION_MODES = Object.freeze(['default', 'acceptEdits', 'plan', 'bypassPermissions']);
export const APPROVAL_DECISIONS = Object.freeze(['yes', 'no', 'message']);
export const STREAM_KINDS = Object.freeze(['text', 'reasoning', 'ui', 'core_event']);
export const AUTH_METHODS = Object.freeze(['browser', 'manual', 'import_session']);
export const AUTH_STATES = Object.freeze(['opening', 'waiting_for_user', 'succeeded', 'cancelled', 'failed']);
export const SHUTDOWN_REASONS = Object.freeze(['app_exit', 'window_close', 'project_switch', 'restart']);

export const MESSAGE_TYPES = Object.freeze([
  'handshake.init',
  'handshake.ack',
  'worker.shutdown',
  'run.start',
  'run.cancel',
  'run.terminal',
  'stream.event',
  'approval.request',
  'approval.response',
  'auth.login.start',
  'auth.login.status',
  'auth.logout',
  'error',
]);

export const ERROR_CODES = Object.freeze({
  ERR_MALFORMED_MESSAGE: 'ERR_MALFORMED_MESSAGE',
  ERR_OVERSIZED_MESSAGE: 'ERR_OVERSIZED_MESSAGE',
  ERR_STALE_PROTOCOL_VERSION: 'ERR_STALE_PROTOCOL_VERSION',
  ERR_DUPLICATE_MESSAGE: 'ERR_DUPLICATE_MESSAGE',
  ERR_REORDERED_STREAM: 'ERR_REORDERED_STREAM',
  ERR_INVALID_TRANSITION: 'ERR_INVALID_TRANSITION',
  ERR_INVALID_APPROVAL: 'ERR_INVALID_APPROVAL',
  ERR_APPROVAL_MISMATCH: 'ERR_APPROVAL_MISMATCH',
  ERR_APPROVAL_EXPIRED: 'ERR_APPROVAL_EXPIRED',
  ERR_APPROVAL_ALREADY_USED: 'ERR_APPROVAL_ALREADY_USED',
  ERR_PROJECT_CHANGED: 'ERR_PROJECT_CHANGED',
  ERR_WORKER_HANDSHAKE_FAILED: 'ERR_WORKER_HANDSHAKE_FAILED',
  ERR_WORKER_CRASHED: 'ERR_WORKER_CRASHED',
  ERR_KEYCHAIN_UNAVAILABLE: 'ERR_KEYCHAIN_UNAVAILABLE',
  ERR_KEYCHAIN_LOCKED: 'ERR_KEYCHAIN_LOCKED',
  ERR_PERMISSION_DENIED: 'ERR_PERMISSION_DENIED',
  ERR_AUTH_REQUIRED: 'ERR_AUTH_REQUIRED',
  ERR_AUTH_FAILED: 'ERR_AUTH_FAILED',
  ERR_CANCELLED: 'ERR_CANCELLED',
  ERR_INTERNAL: 'ERR_INTERNAL',
});
