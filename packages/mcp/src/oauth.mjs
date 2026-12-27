import { createHash, randomBytes } from 'node:crypto';
import * as http from 'node:http';
import * as https from 'node:https';
import { URLSearchParams } from 'node:url';
import { MCP_ERROR_CODES, McpError } from './errors.mjs';

/**
 * @typedef {{
 *   authorizationUrl?: string,
 *   tokenUrl?: string,
 *   registrationUrl?: string,
 *   clientId?: string,
 *   scopes?: string[],
 * }} McpOAuthConfig
 *
 * @typedef {{
 *   accessToken: string,
 *   refreshToken?: string,
 *   tokenType?: string,
 *   expiresAt?: number,
 *   scope?: string,
 *   clientId: string,
 *   tokenUrl: string,
 *   authorizationUrl?: string,
 *   serverUrl: string,
 *   updatedAt: number,
 * }} McpOAuthTokenSet
 *
 * @typedef {{
 *   get: (serverName: string, serverUrl: string) => Promise<McpOAuthTokenSet | undefined>,
 *   save: (serverName: string, serverUrl: string, tokens: McpOAuthTokenSet) => Promise<void>,
 *   remove: (serverName: string, serverUrl: string) => Promise<boolean>,
 * }} McpOAuthTokenStore
 *
 * @typedef {{
 *   getAccessToken: (serverName: string, serverUrl: string) => Promise<string | undefined>,
 *   onUnauthorized: (serverName: string, serverUrl: string) => Promise<string | undefined>,
 * }} McpOAuthRuntimeProvider
 */

/**
 * Normalizes an MCP server URL for OAuth token isolation.
 * @param {string} serverUrl
 * @returns {string}
 */
export function normalizeMcpOAuthServerUrl(serverUrl) {
  try {
    const parsed = new URL(serverUrl.trim());
    parsed.hash = '';
    return parsed.toString().replace(/\/$/, '');
  } catch {
    return String(serverUrl || '').trim().replace(/\/$/, '');
  }
}

/**
 * Deterministic storage key bound to `(serverName, normalizedServerUrl)` so logout
 * never touches other servers or accounts.
 * @param {string} serverName
 * @param {string} serverUrl
 * @returns {string}
 */
export function mcpOAuthStorageKey(serverName, serverUrl) {
  const normalized = normalizeMcpOAuthServerUrl(serverUrl);
  const digest = createHash('sha256')
    .update(JSON.stringify([serverName.trim(), normalized]))
    .digest('hex');
  return `perkilo.mcp.oauth.v1.${digest}`;
}

/**
 * @param {string | undefined} raw
 * @returns {McpOAuthTokenSet | undefined}
 */
function parseStoredTokens(raw) {
  if (!raw || !raw.trim()) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      typeof parsed.accessToken !== 'string' ||
      !parsed.accessToken.trim() ||
      typeof parsed.clientId !== 'string' ||
      typeof parsed.tokenUrl !== 'string' ||
      typeof parsed.serverUrl !== 'string'
    ) {
      return undefined;
    }
    return {
      accessToken: parsed.accessToken,
      refreshToken: typeof parsed.refreshToken === 'string' && parsed.refreshToken ? parsed.refreshToken : undefined,
      tokenType: typeof parsed.tokenType === 'string' && parsed.tokenType ? parsed.tokenType : 'Bearer',
      expiresAt: typeof parsed.expiresAt === 'number' && Number.isFinite(parsed.expiresAt) ? parsed.expiresAt : undefined,
      scope: typeof parsed.scope === 'string' && parsed.scope ? parsed.scope : undefined,
      clientId: parsed.clientId,
      tokenUrl: parsed.tokenUrl,
      authorizationUrl: typeof parsed.authorizationUrl === 'string' ? parsed.authorizationUrl : undefined,
      serverUrl: parsed.serverUrl,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return undefined;
  }
}

/**
 * Fail-closed OAuth token store backed by `@perkilo/secrets` (`KeychainSecretStore` / `SessionLease`).
 * Never falls back to plaintext files.
 * @implements {McpOAuthTokenStore}
 */
export class KeychainMcpOAuthStore {
  /**
   * @param {import('@perkilo/secrets').KeychainSecretStore} secretStore
   */
  constructor(secretStore) {
    if (!secretStore || typeof secretStore.getSecretLease !== 'function' || typeof secretStore.setSecret !== 'function') {
      throw new McpError(
        MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID,
        'KeychainMcpOAuthStore requires a KeychainSecretStore instance.'
      );
    }
    this.secretStore = secretStore;
  }

  /**
   * @param {string} serverName
   * @param {string} serverUrl
   * @returns {Promise<McpOAuthTokenSet | undefined>}
   */
  async get(serverName, serverUrl) {
    const account = mcpOAuthStorageKey(serverName, serverUrl);
    const lease = await this.secretStore.getSecretLease(account);
    if (!lease) return undefined;
    return lease.use((buf) => {
      const raw = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
      return parseStoredTokens(raw);
    });
  }

  /**
   * @param {string} serverName
   * @param {string} serverUrl
   * @param {McpOAuthTokenSet} tokens
   */
  async save(serverName, serverUrl, tokens) {
    const account = mcpOAuthStorageKey(serverName, serverUrl);
    await this.secretStore.setSecret(account, JSON.stringify(tokens));
  }

  /**
   * Removes tokens for `(serverName, serverUrl)` only.
   * @param {string} serverName
   * @param {string} serverUrl
   * @returns {Promise<boolean>}
   */
  async remove(serverName, serverUrl) {
    const account = mcpOAuthStorageKey(serverName, serverUrl);
    return this.secretStore.deleteSecret(account);
  }
}

/**
 * Generates an RFC 7636 PKCE S256 verifier/challenge pair.
 * @returns {{ codeVerifier: string, codeChallenge: string }}
 */
export function generatePkcePair() {
  const codeVerifier = randomBytes(32).toString('base64url');
  const codeChallenge = createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
  return { codeVerifier, codeChallenge };
}

/**
 * @param {string} targetUrl
 * @param {{ method?: 'GET' | 'POST', headers?: Record<string, string>, body?: string, timeoutMs?: number }} [options]
 * @returns {Promise<{ statusCode: number, headers: http.IncomingHttpHeaders, body: string }>}
 */
function httpRequestRaw(targetUrl, options = {}) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(targetUrl);
    } catch {
      reject(new McpError(MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED, 'Invalid OAuth endpoint URL.'));
      return;
    }
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      reject(new McpError(MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED, 'Unsupported OAuth URL protocol.'));
      return;
    }
    const client = parsed.protocol === 'https:' ? https : http;
    const method = options.method || 'GET';
    const bodyBuf = options.body !== undefined ? Buffer.from(options.body, 'utf8') : undefined;
    /** @type {Record<string, string | number>} */
    const headers = {
      Accept: 'application/json',
      ...(options.headers || {}),
    };
    if (bodyBuf) {
      headers['Content-Length'] = bodyBuf.byteLength;
    }
    const req = client.request(
      {
        method,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === 'https:' ? 443 : 80),
        path: `${parsed.pathname}${parsed.search}`,
        headers,
        timeout: options.timeoutMs ?? 15_000,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          if (body.length < 512 * 1024) {
            body += chunk;
          }
        });
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode || 0,
            headers: res.headers,
            body,
          });
        });
      }
    );
    req.on('error', (err) => reject(new McpError(MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED, err.message, { retriable: true })));
    req.on('timeout', () => req.destroy(new McpError(MCP_ERROR_CODES.ERR_MCP_TIMEOUT, `OAuth request timed out: ${parsed.origin}${parsed.pathname}`, { retriable: true })));
    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

/**
 * Discovers OAuth 2.0 endpoints per RFC 9728 + RFC 8414 / OIDC, overlaid with explicit config.
 * @param {string} serverUrl
 * @param {McpOAuthConfig} [explicit]
 * @returns {Promise<{ authorizationUrl: string, tokenUrl: string, registrationUrl?: string, scopesSupported?: string[] }>}
 */
export async function discoverMcpOAuthEndpoints(serverUrl, explicit) {
  if (explicit?.authorizationUrl && explicit?.tokenUrl) {
    return {
      authorizationUrl: explicit.authorizationUrl,
      tokenUrl: explicit.tokenUrl,
      registrationUrl: explicit.registrationUrl,
      scopesSupported: explicit.scopes,
    };
  }

  const base = new URL(serverUrl);
  const origin = base.origin;
  let authIssuerOrigin = origin;

  const resourceMetadataCandidates = [
    `${origin}/.well-known/oauth-protected-resource${base.pathname === '/' ? '' : base.pathname}`,
    `${origin}/.well-known/oauth-protected-resource`,
  ];
  for (const candidate of resourceMetadataCandidates) {
    const res = await httpRequestRaw(candidate, { timeoutMs: 8000 }).catch(() => undefined);
    if (res && res.statusCode >= 200 && res.statusCode < 300) {
      try {
        const json = JSON.parse(res.body);
        if (Array.isArray(json.authorization_servers) && typeof json.authorization_servers[0] === 'string') {
          authIssuerOrigin = json.authorization_servers[0].replace(/\/$/, '');
          break;
        }
      } catch {
        // ignore invalid metadata
      }
    }
  }

  const issuerUrl = new URL(authIssuerOrigin);
  const metadataCandidates = [
    `${issuerUrl.origin}/.well-known/oauth-authorization-server${issuerUrl.pathname === '/' ? '' : issuerUrl.pathname}`,
    `${issuerUrl.origin}/.well-known/oauth-authorization-server`,
    `${issuerUrl.origin}/.well-known/openid-configuration`,
  ];
  for (const candidate of metadataCandidates) {
    const res = await httpRequestRaw(candidate, { timeoutMs: 8000 }).catch(() => undefined);
    if (res && res.statusCode >= 200 && res.statusCode < 300) {
      try {
        const meta = JSON.parse(res.body);
        const authorizationUrl =
          explicit?.authorizationUrl || (typeof meta.authorization_endpoint === 'string' ? meta.authorization_endpoint : undefined);
        const tokenUrl =
          explicit?.tokenUrl || (typeof meta.token_endpoint === 'string' ? meta.token_endpoint : undefined);
        if (authorizationUrl && tokenUrl) {
          return {
            authorizationUrl,
            tokenUrl,
            registrationUrl:
              explicit?.registrationUrl || (typeof meta.registration_endpoint === 'string' ? meta.registration_endpoint : undefined),
            scopesSupported: Array.isArray(meta.scopes_supported)
              ? meta.scopes_supported.filter((/** @type {unknown} */ s) => typeof s === 'string')
              : explicit?.scopes,
          };
        }
      } catch {
        // try next
      }
    }
  }

  return {
    authorizationUrl: explicit?.authorizationUrl || `${issuerUrl.origin}/authorize`,
    tokenUrl: explicit?.tokenUrl || `${issuerUrl.origin}/token`,
    registrationUrl: explicit?.registrationUrl,
    scopesSupported: explicit?.scopes,
  };
}

/**
 * @param {string} registrationUrl
 * @param {string} redirectUri
 * @param {string} serverName
 * @returns {Promise<string | undefined>}
 */
async function dynamicallyRegisterClient(registrationUrl, redirectUri, serverName) {
  const payload = JSON.stringify({
    client_name: `PerKilo (${serverName})`,
    redirect_uris: [redirectUri],
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: 'none',
  });
  const res = await httpRequestRaw(registrationUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: payload,
    timeoutMs: 10_000,
  }).catch(() => undefined);
  if (!res || res.statusCode < 200 || res.statusCode >= 300) return undefined;
  try {
    const parsed = JSON.parse(res.body);
    return typeof parsed.client_id === 'string' && parsed.client_id.trim() ? parsed.client_id.trim() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Performs OAuth 2.0 Authorization Code + PKCE (`S256`) login with an ephemeral
 * `http://127.0.0.1:<port>/callback` loopback listener and saves tokens in `store`.
 * @param {{
 *   serverName: string,
 *   serverUrl: string,
 *   store: McpOAuthTokenStore,
 *   oauthConfig?: McpOAuthConfig,
 *   clientId?: string,
 *   scopes?: string[],
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 *   openAuthorizationUrl: (authorizationUrl: string) => Promise<void> | void,
 * }} options
 * @returns {Promise<McpOAuthTokenSet>}
 */
export async function performMcpOAuthLogin(options) {
  const serverUrl = normalizeMcpOAuthServerUrl(options.serverUrl);
  const endpoints = await discoverMcpOAuthEndpoints(serverUrl, options.oauthConfig);
  const { codeVerifier, codeChallenge } = generatePkcePair();
  const expectedState = randomBytes(24).toString('base64url');
  const timeoutMs = options.timeoutMs ?? 120_000;

  /** @type {(code: string) => void} */
  let resolveCallback;
  /** @type {(err: Error) => void} */
  let rejectCallback;
  const callbackPromise = new Promise((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });
  callbackPromise.catch(() => undefined);

  const loopbackServer = http.createServer((req, res) => {
    try {
      const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (reqUrl.pathname !== '/callback') {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Not found');
        return;
      }
      const errParam = reqUrl.searchParams.get('error');
      const errDesc = reqUrl.searchParams.get('error_description');
      if (errParam) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body><h3>Authorization failed</h3><p>You may close this tab.</p></body></html>');
        rejectCallback(
          new McpError(
            MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED,
            `OAuth authorization denied: ${errParam}${errDesc ? ` (${errDesc})` : ''}`
          )
        );
        return;
      }
      const state = reqUrl.searchParams.get('state');
      const code = reqUrl.searchParams.get('code');
      if (!state || state !== expectedState) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body><h3>Invalid OAuth state</h3><p>CSRF state mismatch.</p></body></html>');
        rejectCallback(new McpError(MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED, 'OAuth callback rejected due to state mismatch.'));
        return;
      }
      if (!code || !code.trim()) {
        res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<html><body><h3>Missing authorization code</h3></body></html>');
        rejectCallback(new McpError(MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED, 'OAuth callback did not include an authorization code.'));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body><h3>PerKilo: signed in</h3><p>You can close this browser window.</p></body></html>');
      resolveCallback(code.trim());
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Internal callback error');
      rejectCallback(new McpError(MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED, err instanceof Error ? err.message : String(err)));
    }
  });

  await new Promise((resolve, reject) => {
    loopbackServer.once('error', reject);
    loopbackServer.listen(0, '127.0.0.1', () => resolve(undefined));
  });

  const address = loopbackServer.address();
  if (!address || typeof address === 'string') {
    loopbackServer.close();
    throw new McpError(MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED, 'Failed to bind 127.0.0.1 loopback OAuth listener.');
  }
  const redirectUri = `http://127.0.0.1:${address.port}/callback`;

  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  try {
    let clientId = options.clientId?.trim() || options.oauthConfig?.clientId?.trim();
    if (!clientId && endpoints.registrationUrl) {
      clientId = await dynamicallyRegisterClient(endpoints.registrationUrl, redirectUri, options.serverName);
    }
    if (!clientId) {
      clientId = 'perkilo-desktop';
    }

    const scopes = options.scopes?.length
      ? options.scopes
      : options.oauthConfig?.scopes?.length
        ? options.oauthConfig.scopes
        : undefined;

    const authUrl = new URL(endpoints.authorizationUrl);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirectUri);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    authUrl.searchParams.set('state', expectedState);
    if (scopes && scopes.length > 0) {
      authUrl.searchParams.set('scope', scopes.join(' '));
    }

    const timeoutPromise = new Promise((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new McpError(
            MCP_ERROR_CODES.ERR_MCP_TIMEOUT,
            `OAuth login timed out after ${Math.round(timeoutMs / 1000)}s waiting for loopback callback.`
          )
        );
      }, timeoutMs);
      if (options.signal) {
        if (options.signal.aborted) {
          reject(new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, 'OAuth login cancelled.'));
          return;
        }
        options.signal.addEventListener(
          'abort',
          () => reject(new McpError(MCP_ERROR_CODES.ERR_MCP_CANCELLED, 'OAuth login cancelled.')),
          { once: true }
        );
      }
    });

    await options.openAuthorizationUrl(authUrl.toString());
    const code = await Promise.race([callbackPromise, timeoutPromise]);

    const form = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: codeVerifier,
    });
    const tokenRes = await httpRequestRaw(endpoints.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      timeoutMs: 15_000,
    });

    if (tokenRes.statusCode < 200 || tokenRes.statusCode >= 300) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED, `OAuth token endpoint returned HTTP ${tokenRes.statusCode}.`);
    }

    let parsedToken;
    try {
      parsedToken = JSON.parse(tokenRes.body);
    } catch {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED, 'OAuth token endpoint returned invalid JSON.');
    }
    const accessToken = typeof parsedToken.access_token === 'string' ? parsedToken.access_token.trim() : '';
    if (!accessToken) {
      throw new McpError(MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED, 'OAuth token response did not contain access_token.');
    }
    const expiresIn = typeof parsedToken.expires_in === 'number' && Number.isFinite(parsedToken.expires_in)
      ? parsedToken.expires_in
      : undefined;

    /** @type {McpOAuthTokenSet} */
    const tokenSet = {
      accessToken,
      refreshToken: typeof parsedToken.refresh_token === 'string' && parsedToken.refresh_token.trim()
        ? parsedToken.refresh_token.trim()
        : undefined,
      tokenType: typeof parsedToken.token_type === 'string' && parsedToken.token_type.trim()
        ? parsedToken.token_type.trim()
        : 'Bearer',
      expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : undefined,
      scope: typeof parsedToken.scope === 'string' ? parsedToken.scope : scopes?.join(' '),
      clientId,
      tokenUrl: endpoints.tokenUrl,
      authorizationUrl: endpoints.authorizationUrl,
      serverUrl,
      updatedAt: Date.now(),
    };

    await options.store.save(options.serverName, serverUrl, tokenSet);
    return tokenSet;
  } finally {
    if (timer) clearTimeout(timer);
    loopbackServer.closeAllConnections?.();
    await new Promise((resolve) => loopbackServer.close(() => resolve(undefined)));
  }
}

/**
 * Exchanges a stored `refresh_token` at `tokenUrl` and updates `store` in place.
 * @param {string} serverName
 * @param {string} serverUrl
 * @param {McpOAuthTokenStore} store
 * @returns {Promise<McpOAuthTokenSet | undefined>}
 */
export async function refreshMcpOAuthToken(serverName, serverUrl, store) {
  const normalizedUrl = normalizeMcpOAuthServerUrl(serverUrl);
  const current = await store.get(serverName, normalizedUrl);
  if (!current || !current.refreshToken || !current.tokenUrl) {
    return undefined;
  }

  const form = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: current.refreshToken,
    client_id: current.clientId,
  });

  const res = await httpRequestRaw(current.tokenUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
    timeoutMs: 15_000,
  }).catch(() => undefined);

  if (!res || res.statusCode < 200 || res.statusCode >= 300) {
    return undefined;
  }

  try {
    const parsed = JSON.parse(res.body);
    const accessToken = typeof parsed.access_token === 'string' ? parsed.access_token.trim() : '';
    if (!accessToken) return undefined;
    const expiresIn = typeof parsed.expires_in === 'number' && Number.isFinite(parsed.expires_in)
      ? parsed.expires_in
      : undefined;
    /** @type {McpOAuthTokenSet} */
    const updated = {
      ...current,
      accessToken,
      refreshToken: typeof parsed.refresh_token === 'string' && parsed.refresh_token.trim()
        ? parsed.refresh_token.trim()
        : current.refreshToken,
      tokenType: typeof parsed.token_type === 'string' && parsed.token_type.trim()
        ? parsed.token_type.trim()
        : current.tokenType || 'Bearer',
      expiresAt: expiresIn ? Date.now() + expiresIn * 1000 : undefined,
      scope: typeof parsed.scope === 'string' ? parsed.scope : current.scope,
      updatedAt: Date.now(),
    };
    await store.save(serverName, normalizedUrl, updated);
    return updated;
  } catch {
    return undefined;
  }
}

/**
 * Logs out of one specific `(serverName, serverUrl)` without affecting any other server/account.
 * @param {string} serverName
 * @param {string} serverUrl
 * @param {McpOAuthTokenStore} store
 * @returns {Promise<boolean>}
 */
export async function logoutMcpOAuth(serverName, serverUrl, store) {
  return store.remove(serverName, normalizeMcpOAuthServerUrl(serverUrl));
}

/**
 * Runtime provider for HTTP/SSE MCP connections.
 * @param {McpOAuthTokenStore} store
 * @returns {McpOAuthRuntimeProvider}
 */
export function createMcpOAuthRuntimeProvider(store) {
  /** @type {Map<string, Promise<string | undefined>>} */
  const inflightRefresh = new Map();

  return {
    async getAccessToken(serverName, serverUrl) {
      const normalized = normalizeMcpOAuthServerUrl(serverUrl);
      const existing = await store.get(serverName, normalized);
      if (!existing) return undefined;
      if (existing.expiresAt && existing.expiresAt <= Date.now() + 15_000 && existing.refreshToken) {
        const refreshed = await refreshMcpOAuthToken(serverName, normalized, store);
        if (refreshed) return refreshed.accessToken;
      }
      return existing.accessToken;
    },

    async onUnauthorized(serverName, serverUrl) {
      const normalized = normalizeMcpOAuthServerUrl(serverUrl);
      const key = mcpOAuthStorageKey(serverName, normalized);
      const pending = inflightRefresh.get(key);
      if (pending) return pending;
      const attempt = refreshMcpOAuthToken(serverName, normalized, store)
        .then((tokens) => tokens?.accessToken)
        .finally(() => inflightRefresh.delete(key));
      inflightRefresh.set(key, attempt);
      return attempt;
    },
  };
}
