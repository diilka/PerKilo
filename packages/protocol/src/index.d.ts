export const PROTOCOL_VERSION: '1.0';
export const SUPPORTED_PROTOCOL_VERSIONS: readonly ['1.0'];

export const MAX_ENVELOPE_BYTES: number;
export const MAX_PAYLOAD_BYTES: number;
export const MAX_ID_CHARS: number;
export const MAX_PROMPT_CHARS: number;
export const MAX_COMMAND_CHARS: number;
export const MAX_PATH_CHARS: number;
export const MAX_TEXT_CHARS: number;
export const MAX_ERROR_MESSAGE_CHARS: number;
export const MAX_ATTACHMENTS: number;
export const MAX_ADDITIONAL_DIRS: number;

export const HANDSHAKE_TIMEOUT_MS: number;
export const CANCEL_TIMEOUT_MS: number;
export const SHUTDOWN_GRACE_MS: number;
export const FORCE_KILL_GRACE_MS: number;
export const DEFAULT_APPROVAL_TTL_MS: number;

export type TerminalOutcome = 'completed' | 'cancelled' | 'failed';
export type AgentMode = 'code' | 'architect' | 'ask' | 'debug' | 'orchestrator' | 'review';
export type PermissionMode = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions';
export type ApprovalDecision = 'yes' | 'no' | 'message';
export type StreamKind = 'text' | 'reasoning' | 'ui' | 'core_event';
export type AuthMethod = 'browser' | 'manual' | 'import_session';
export type AuthState = 'opening' | 'waiting_for_user' | 'succeeded' | 'cancelled' | 'failed';
export type ShutdownReason = 'app_exit' | 'window_close' | 'project_switch' | 'restart';

export type MessageType =
  | 'handshake.init'
  | 'handshake.ack'
  | 'worker.shutdown'
  | 'run.start'
  | 'run.cancel'
  | 'run.terminal'
  | 'stream.event'
  | 'approval.request'
  | 'approval.response'
  | 'auth.login.start'
  | 'auth.login.status'
  | 'auth.logout'
  | 'error';

export type ErrorCode =
  | 'ERR_MALFORMED_MESSAGE'
  | 'ERR_OVERSIZED_MESSAGE'
  | 'ERR_STALE_PROTOCOL_VERSION'
  | 'ERR_DUPLICATE_MESSAGE'
  | 'ERR_REORDERED_STREAM'
  | 'ERR_INVALID_TRANSITION'
  | 'ERR_INVALID_APPROVAL'
  | 'ERR_APPROVAL_MISMATCH'
  | 'ERR_APPROVAL_EXPIRED'
  | 'ERR_APPROVAL_ALREADY_USED'
  | 'ERR_PROJECT_CHANGED'
  | 'ERR_WORKER_HANDSHAKE_FAILED'
  | 'ERR_WORKER_CRASHED'
  | 'ERR_KEYCHAIN_UNAVAILABLE'
  | 'ERR_KEYCHAIN_LOCKED'
  | 'ERR_PERMISSION_DENIED'
  | 'ERR_AUTH_REQUIRED'
  | 'ERR_AUTH_FAILED'
  | 'ERR_CANCELLED'
  | 'ERR_INTERNAL';

export interface AutoApproveFlags {
  enabled: boolean;
  read: boolean;
  readOutsideWorkspace: boolean;
  write: boolean;
  execute: boolean;
  modeSwitch: boolean;
  subtasks: boolean;
  todo: boolean;
  retry: boolean;
  mcp: boolean;
  web: boolean;
}

export interface ErrorPayload {
  code: ErrorCode;
  message: string;
  retriable: boolean;
  requestId: string;
  details?: string;
}

export interface Envelope<T extends MessageType = MessageType, P = unknown> {
  version: '1.0';
  requestId: string;
  sessionId: string;
  type: T;
  payload: P;
}

export class ProtocolValidationError extends Error {
  readonly code: ErrorCode;
  readonly details?: unknown;
  constructor(code: ErrorCode, message: string, details?: unknown);
}

export function redactSecrets(input: string): string;
export function containsSecretLeak(input: string): boolean;
export function sanitizeErrorMessage(message: string): string;
export function createSafeErrorPayload(params: {
  code: ErrorCode;
  message: string;
  retriable: boolean;
  requestId: string;
  details?: string;
}): ErrorPayload;

export function computeArgsHash(operation: string, args: unknown): string;
export function validateEnvelope(input: unknown): Envelope;

export class ApprovalRegistry {
  constructor(options?: { now?: () => number });
  register(requestPayload: Record<string, unknown>): void;
  consume(responsePayload: Record<string, unknown>): {
    approved: boolean;
    decision: ApprovalDecision;
    message?: string;
    request: Record<string, unknown>;
  };
  invalidateProject(canonicalProjectRoot: string): number;
  invalidateAll(): number;
  readonly defaultTtlMs: number;
}

export class ProtocolSessionTracker {
  readonly approvals: ApprovalRegistry;
  constructor(options?: { now?: () => number });
  process(rawEnvelope: unknown): {
    envelope: Envelope;
    idempotent: boolean;
    approvalResult?: {
      approved: boolean;
      decision: ApprovalDecision;
      message?: string;
      request: Record<string, unknown>;
    };
  };
  switchProject(newCanonicalRoot: string): number;
}
