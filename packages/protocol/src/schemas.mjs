import { createHash } from 'node:crypto';
import {
  AGENT_MODES,
  APPROVAL_DECISIONS,
  AUTH_METHODS,
  AUTH_STATES,
  ERROR_CODES,
  MAX_ADDITIONAL_DIRS,
  MAX_ATTACHMENTS,
  MAX_COMMAND_CHARS,
  MAX_ENVELOPE_BYTES,
  MAX_ERROR_MESSAGE_CHARS,
  MAX_ID_CHARS,
  MAX_PATH_CHARS,
  MAX_PAYLOAD_BYTES,
  MAX_PROMPT_CHARS,
  MAX_TEXT_CHARS,
  MESSAGE_TYPES,
  PERMISSION_MODES,
  PROTOCOL_VERSION,
  SHUTDOWN_REASONS,
  STREAM_KINDS,
  SUPPORTED_PROTOCOL_VERSIONS,
  TERMINAL_OUTCOMES,
} from './constants.mjs';
import { containsSecretLeak, hasSecretFieldName } from './redact.mjs';

export class ProtocolValidationError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ProtocolValidationError';
    this.code = code;
    this.details = details;
  }
}

function fail(code, message, details) {
  throw new ProtocolValidationError(code, message, details);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertNoForbiddenKeys(obj, path = 'root') {
  if (!obj || typeof obj !== 'object') return;
  for (const key of Object.keys(obj)) {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, `Forbidden key "${key}" at ${path}`);
    }
    const val = obj[key];
    if (val && typeof val === 'object') {
      assertNoForbiddenKeys(val, `${path}.${key}`);
    }
  }
}

function assertNonEmptyString(value, field, maxLen = MAX_TEXT_CHARS) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLen) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, `Invalid ${field}: expected non-empty string (<= ${maxLen} chars)`);
  }
  if (value.includes('\0')) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, `Invalid ${field}: null byte is not allowed`);
  }
  return value;
}

function assertId(value, field) {
  const s = assertNonEmptyString(value, field, MAX_ID_CHARS);
  if (!/^[A-Za-z0-9._:-]+$/.test(s)) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, `Invalid ${field}: disallowed characters`);
  }
  return s;
}

function assertAbsolutePath(value, field) {
  const p = assertNonEmptyString(value, field, MAX_PATH_CHARS);
  if (!p.startsWith('/')) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, `Invalid ${field}: must be an absolute POSIX path`);
  }
  return p;
}

function assertSha256Hex(value, field) {
  const s = assertNonEmptyString(value, field, 64);
  if (!/^[a-f0-9]{64}$/.test(s)) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, `Invalid ${field}: expected lowercase 64-char SHA-256 hex`);
  }
  return s;
}

function assertBoolean(value, field) {
  if (typeof value !== 'boolean') {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, `Invalid ${field}: expected boolean`);
  }
  return value;
}

function assertPositiveInt(value, field) {
  if (!Number.isSafeInteger(value) || value < 1) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, `Invalid ${field}: expected positive safe integer`);
  }
  return value;
}

function assertEnum(value, allowed, field) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, `Invalid ${field}: expected one of [${allowed.join(', ')}]`);
  }
  return value;
}

function canonicalSortValue(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalSortValue);
  }
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] !== undefined) {
        sorted[key] = canonicalSortValue(value[key]);
      }
    }
    return sorted;
  }
  return value;
}

export function computeArgsHash(operation, args) {
  const op = assertNonEmptyString(operation, 'operation', MAX_ID_CHARS);
  const canonical = JSON.stringify({
    operation: op,
    args: canonicalSortValue(args ?? {}),
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

function validateAutoApprove(raw) {
  if (!isPlainObject(raw)) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Invalid payload.autoApprove: expected object');
  }
  const requiredFlags = [
    'enabled',
    'read',
    'readOutsideWorkspace',
    'write',
    'execute',
    'modeSwitch',
    'subtasks',
    'todo',
    'retry',
    'mcp',
    'web',
  ];
  for (const flag of requiredFlags) {
    assertBoolean(raw[flag], `payload.autoApprove.${flag}`);
  }
}

function validatePayloadByType(type, payload, envelope) {
  if (!isPlainObject(payload)) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Invalid payload: expected plain object');
  }

  switch (type) {
    case 'handshake.init': {
      assertEnum(payload.protocolVersion, SUPPORTED_PROTOCOL_VERSIONS, 'payload.protocolVersion');
      assertAbsolutePath(payload.canonicalProjectRoot, 'payload.canonicalProjectRoot');
      if (payload.additionalDirectories !== undefined) {
        if (!Array.isArray(payload.additionalDirectories) || payload.additionalDirectories.length > MAX_ADDITIONAL_DIRS) {
          fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Invalid payload.additionalDirectories');
        }
        payload.additionalDirectories.forEach((dir, idx) =>
          assertAbsolutePath(dir, `payload.additionalDirectories[${idx}]`),
        );
      }
      return;
    }

    case 'handshake.ack': {
      assertEnum(payload.protocolVersion, SUPPORTED_PROTOCOL_VERSIONS, 'payload.protocolVersion');
      assertPositiveInt(payload.workerPid, 'payload.workerPid');
      if (!Array.isArray(payload.capabilities) || payload.capabilities.some((c) => typeof c !== 'string' || c.length === 0)) {
        fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Invalid payload.capabilities');
      }
      return;
    }

    case 'worker.shutdown': {
      assertEnum(payload.reason, SHUTDOWN_REASONS, 'payload.reason');
      return;
    }

    case 'run.start': {
      assertAbsolutePath(payload.canonicalProjectRoot, 'payload.canonicalProjectRoot');
      assertNonEmptyString(payload.prompt, 'payload.prompt', MAX_PROMPT_CHARS);
      assertEnum(payload.mode, AGENT_MODES, 'payload.mode');
      assertEnum(payload.permissionMode, PERMISSION_MODES, 'payload.permissionMode');
      validateAutoApprove(payload.autoApprove);
      assertBoolean(payload.fullAuto, 'payload.fullAuto');
      if (!isPlainObject(payload.selection)) {
        fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Invalid payload.selection');
      }
      assertNonEmptyString(payload.selection.baseModelId, 'payload.selection.baseModelId', MAX_ID_CHARS);
      assertBoolean(payload.selection.thinking, 'payload.selection.thinking');
      assertBoolean(payload.selection.webSearch, 'payload.selection.webSearch');
      if (payload.attachments !== undefined) {
        if (!Array.isArray(payload.attachments) || payload.attachments.length > MAX_ATTACHMENTS) {
          fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Invalid payload.attachments');
        }
        payload.attachments.forEach((att, idx) => assertAbsolutePath(att, `payload.attachments[${idx}]`));
      }
      return;
    }

    case 'run.cancel': {
      if (payload.reason !== undefined) {
        assertNonEmptyString(payload.reason, 'payload.reason', 512);
      }
      return;
    }

    case 'run.terminal': {
      assertEnum(payload.outcome, TERMINAL_OUTCOMES, 'payload.outcome');
      if (payload.summary !== undefined) {
        assertNonEmptyString(payload.summary, 'payload.summary', MAX_TEXT_CHARS);
      }
      if (payload.outcome === 'failed') {
        if (!isPlainObject(payload.error)) {
          fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Failed terminal outcome requires payload.error');
        }
        validatePayloadByType('error', payload.error, envelope);
      }
      return;
    }

    case 'stream.event': {
      assertPositiveInt(payload.seq, 'payload.seq');
      assertEnum(payload.kind, STREAM_KINDS, 'payload.kind');
      if (payload.text !== undefined && typeof payload.text !== 'string') {
        fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Invalid payload.text');
      }
      if (payload.delta !== undefined && typeof payload.delta !== 'string') {
        fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Invalid payload.delta');
      }
      if (payload.partial !== undefined) {
        assertBoolean(payload.partial, 'payload.partial');
      }
      if (hasSecretFieldName(payload)) {
        fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Secret field names are forbidden in stream.event');
      }
      return;
    }

    case 'approval.request': {
      assertId(payload.approvalId, 'payload.approvalId');
      const sid = assertId(payload.sessionId, 'payload.sessionId');
      if (sid !== envelope.sessionId) {
        fail(ERROR_CODES.ERR_INVALID_APPROVAL, 'approval.request sessionId must match envelope.sessionId');
      }
      assertAbsolutePath(payload.canonicalProjectRoot, 'payload.canonicalProjectRoot');
      assertNonEmptyString(payload.operation, 'payload.operation', MAX_ID_CHARS);
      assertSha256Hex(payload.argsHash, 'payload.argsHash');
      assertNonEmptyString(payload.argsSummary, 'payload.argsSummary', MAX_COMMAND_CHARS);
      assertPositiveInt(payload.expiresAt, 'payload.expiresAt');
      if (payload.targetPath !== undefined) {
        assertNonEmptyString(payload.targetPath, 'payload.targetPath', MAX_PATH_CHARS);
      }
      if (payload.command !== undefined) {
        assertNonEmptyString(payload.command, 'payload.command', MAX_COMMAND_CHARS);
      }
      if (payload.cwd !== undefined) {
        assertAbsolutePath(payload.cwd, 'payload.cwd');
      }
      return;
    }

    case 'approval.response': {
      assertId(payload.approvalId, 'payload.approvalId');
      const sid = assertId(payload.sessionId, 'payload.sessionId');
      if (sid !== envelope.sessionId) {
        fail(ERROR_CODES.ERR_INVALID_APPROVAL, 'approval.response sessionId must match envelope.sessionId');
      }
      assertAbsolutePath(payload.canonicalProjectRoot, 'payload.canonicalProjectRoot');
      assertNonEmptyString(payload.operation, 'payload.operation', MAX_ID_CHARS);
      assertSha256Hex(payload.argsHash, 'payload.argsHash');
      assertEnum(payload.decision, APPROVAL_DECISIONS, 'payload.decision');
      if (payload.decision === 'message') {
        assertNonEmptyString(payload.message, 'payload.message', MAX_PROMPT_CHARS);
      }
      return;
    }

    case 'auth.login.start': {
      assertEnum(payload.method, AUTH_METHODS, 'payload.method');
      if (payload.accountAlias !== undefined) {
        assertNonEmptyString(payload.accountAlias, 'payload.accountAlias', MAX_ID_CHARS);
      }
      if (hasSecretFieldName(payload)) {
        fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Secrets must not be passed in auth.login.start');
      }
      return;
    }

    case 'auth.login.status': {
      assertEnum(payload.state, AUTH_STATES, 'payload.state');
      if (payload.accountAlias !== undefined) {
        assertNonEmptyString(payload.accountAlias, 'payload.accountAlias', MAX_ID_CHARS);
      }
      if (hasSecretFieldName(payload)) {
        fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Secrets must never appear in auth.login.status');
      }
      if (payload.error !== undefined) {
        validatePayloadByType('error', payload.error, envelope);
      }
      return;
    }

    case 'auth.logout': {
      assertNonEmptyString(payload.accountAlias, 'payload.accountAlias', MAX_ID_CHARS);
      return;
    }

    case 'error': {
      assertEnum(payload.code, Object.values(ERROR_CODES), 'payload.code');
      const msg = assertNonEmptyString(payload.message, 'payload.message', MAX_ERROR_MESSAGE_CHARS);
      if (containsSecretLeak(msg)) {
        fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Error message must not contain unredacted secrets');
      }
      assertBoolean(payload.retriable, 'payload.retriable');
      assertId(payload.requestId, 'payload.requestId');
      if (payload.details !== undefined) {
        const details = assertNonEmptyString(payload.details, 'payload.details', MAX_ERROR_MESSAGE_CHARS);
        if (containsSecretLeak(details)) {
          fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Error details must not contain unredacted secrets');
        }
      }
      return;
    }

    default:
      fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, `Unsupported message type: ${String(type)}`);
  }
}

export function validateEnvelope(input) {
  let parsed = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input, 'utf8') > MAX_ENVELOPE_BYTES) {
      fail(ERROR_CODES.ERR_OVERSIZED_MESSAGE, `Envelope exceeds ${MAX_ENVELOPE_BYTES} bytes`);
    }
    try {
      parsed = JSON.parse(input);
    } catch {
      fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Invalid JSON envelope');
    }
  } else {
    if (!isPlainObject(parsed)) {
      fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Envelope must be a plain object or JSON string');
    }
    const serializedBytes = Buffer.byteLength(JSON.stringify(parsed), 'utf8');
    if (serializedBytes > MAX_ENVELOPE_BYTES) {
      fail(ERROR_CODES.ERR_OVERSIZED_MESSAGE, `Envelope exceeds ${MAX_ENVELOPE_BYTES} bytes`);
    }
  }

  if (!isPlainObject(parsed)) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Envelope must decode to a plain object');
  }
  assertNoForbiddenKeys(parsed, 'envelope');

  if (typeof parsed.version !== 'string' || parsed.version.length === 0) {
    fail(ERROR_CODES.ERR_MALFORMED_MESSAGE, 'Missing envelope.version');
  }
  if (parsed.version !== PROTOCOL_VERSION) {
    fail(
      ERROR_CODES.ERR_STALE_PROTOCOL_VERSION,
      `Unsupported protocol version "${parsed.version}"; expected "${PROTOCOL_VERSION}"`,
    );
  }

  assertId(parsed.requestId, 'envelope.requestId');
  assertId(parsed.sessionId, 'envelope.sessionId');
  assertEnum(parsed.type, MESSAGE_TYPES, 'envelope.type');

  const payloadBytes = Buffer.byteLength(JSON.stringify(parsed.payload ?? null), 'utf8');
  if (payloadBytes > MAX_PAYLOAD_BYTES) {
    fail(ERROR_CODES.ERR_OVERSIZED_MESSAGE, `Payload exceeds ${MAX_PAYLOAD_BYTES} bytes`);
  }

  validatePayloadByType(parsed.type, parsed.payload, parsed);
  return parsed;
}
