import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { URLSearchParams } from 'node:url';
import { InMemoryKeychainBackend, KeychainSecretStore } from '@perkilo/secrets';
import { containsSecretLeak } from '@perkilo/protocol';
import {
  KeychainMcpOAuthStore,
  MCP_ERROR_CODES,
  McpRegistry,
  createMcpOAuthRuntimeProvider,
  logoutMcpOAuth,
  performMcpOAuthLogin,
  saveMcpServerConfig,
} from '@perkilo/mcp';

/**
 * Starts a local OAuth2 + PKCE Authorization Server and protected MCP HTTP server.
 */
async function startOAuthTestHarness() {
  /** @type {Map<string, { codeChallenge: string, redirectUri: string }>} */
  const authCodes = new Map();
  let currentAccessToken = 'oauth-access-token-initial-11111';
  const currentRefreshToken = 'oauth-refresh-token-22222';
  let requireRefreshOnNextCall = false;

  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const origin = `http://127.0.0.1:${/** @type {import('node:net').AddressInfo} */ (server.address()).port}`;

    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-protected-resource/mcp') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ authorization_servers: [origin] }));
      return;
    }

    if (req.method === 'GET' && url.pathname === '/.well-known/oauth-authorization-server') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          authorization_endpoint: `${origin}/authorize`,
          token_endpoint: `${origin}/token`,
          registration_endpoint: `${origin}/register`,
          scopes_supported: ['mcp:read', 'mcp:tools'],
        })
      );
      return;
    }

    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'POST' && url.pathname === '/register') {
        res.writeHead(201, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ client_id: 'dyn-client-123' }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/token') {
        const form = new URLSearchParams(body);
        const grant = form.get('grant_type');
        if (grant === 'authorization_code') {
          const code = form.get('code') || '';
          const verifier = form.get('code_verifier') || '';
          const entry = authCodes.get(code);
          if (!entry) {
            res.writeHead(400).end(JSON.stringify({ error: 'invalid_grant' }));
            return;
          }
          const expectedChallenge = createHash('sha256').update(verifier, 'ascii').digest('base64url');
          if (expectedChallenge !== entry.codeChallenge) {
            res.writeHead(400).end(JSON.stringify({ error: 'invalid_pkce' }));
            return;
          }
          authCodes.delete(code);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: currentAccessToken,
              refresh_token: currentRefreshToken,
              token_type: 'Bearer',
              expires_in: 3600,
              scope: 'mcp:read',
            })
          );
          return;
        }
        if (grant === 'refresh_token' && form.get('refresh_token') === currentRefreshToken) {
          currentAccessToken = 'oauth-access-token-refreshed-33333';
          requireRefreshOnNextCall = false;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(
            JSON.stringify({
              access_token: currentAccessToken,
              refresh_token: currentRefreshToken,
              token_type: 'Bearer',
              expires_in: 3600,
            })
          );
          return;
        }
        res.writeHead(400).end(JSON.stringify({ error: 'unsupported_grant_type' }));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/mcp') {
        const auth = req.headers.authorization || '';
        if (requireRefreshOnNextCall || auth !== `Bearer ${currentAccessToken}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'unauthorized' }));
          return;
        }
        const msg = JSON.parse(body);
        const result =
          msg.method === 'initialize'
            ? { protocolVersion: '2024-11-05', serverInfo: { name: 'oauth-mcp' } }
            : msg.method === 'tools/list'
              ? { tools: [{ name: 'whoami', description: 'Return auth status' }] }
              : msg.method === 'tools/call'
                ? { content: [{ type: 'text', text: 'authenticated-ok' }] }
                : {};
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
        return;
      }

      res.writeHead(404).end();
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  return {
    baseUrl,
    /** @param {string} authUrlStr */
    issueAuthCode(authUrlStr) {
      const parsed = new URL(authUrlStr);
      const code = `code-${Math.random().toString(36).slice(2)}`;
      authCodes.set(code, {
        codeChallenge: parsed.searchParams.get('code_challenge') || '',
        redirectUri: parsed.searchParams.get('redirect_uri') || '',
      });
      return {
        code,
        state: parsed.searchParams.get('state') || '',
        redirectUri: parsed.searchParams.get('redirect_uri') || '',
      };
    },
    forceTokenExpiry() {
      requireRefreshOnNextCall = true;
    },
    async close() {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
    },
  };
}

/** @param {string} urlStr */
function hitCallback(urlStr) {
  return new Promise((resolve, reject) => {
    http.get(urlStr, (res) => {
      res.resume();
      resolve(res.statusCode || 0);
    }).on('error', reject);
  });
}

test('OAuth PKCE success, 401 refresh, and isolated logout without touching other servers', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-mcp-oauth-'));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });

  const harness = await startOAuthTestHarness();
  try {
    const backend = new InMemoryKeychainBackend({ state: 'available' });
    const secretStore = new KeychainSecretStore({ namespace: 'mcp-oauth', backend });
    const oauthStore = new KeychainMcpOAuthStore(secretStore);

    // Pre-populate a second server's token to verify logout isolation
    await oauthStore.save('other-srv', 'https://other.example.com/mcp', {
      accessToken: 'other-account-token-stay-intact',
      clientId: 'c2',
      tokenUrl: 'https://other.example.com/token',
      serverUrl: 'https://other.example.com/mcp',
      updatedAt: Date.now(),
    });

    const serverUrl = `${harness.baseUrl}/mcp`;
    const tokens = await performMcpOAuthLogin({
      serverName: 'oauth-srv',
      serverUrl,
      store: oauthStore,
      openAuthorizationUrl: async (authUrl) => {
        const { code, state, redirectUri } = harness.issueAuthCode(authUrl);
        const status = await hitCallback(`${redirectUri}?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`);
        assert.equal(status, 200);
      },
    });
    assert.equal(tokens.clientId, 'dyn-client-123');

    saveMcpServerConfig(cwd, 'oauth-srv', { type: 'http', url: serverUrl }, 'project', home);
    const runtimeProvider = createMcpOAuthRuntimeProvider(oauthStore);
    const reg = new McpRegistry({ cwd, home, trustProject: true, oauthProvider: runtimeProvider, env: {} });
    await reg.connectServer('oauth-srv');

    const res1 = await reg.callTool('oauth-srv', 'whoami', {});
    assert.equal(res1.content, 'authenticated-ok');

    // Simulate 401 -> automatic single refresh
    harness.forceTokenExpiry();
    const res2 = await reg.callTool('oauth-srv', 'whoami', {});
    assert.equal(res2.content, 'authenticated-ok');

    // Safe DTOs must not leak any Bearer/access token
    const safeJson = JSON.stringify(reg.getSafeStates());
    assert.equal(containsSecretLeak(safeJson), false);
    assert.equal(safeJson.includes('oauth-access-token'), false);

    // Logout only oauth-srv; other-srv must remain untouched
    const removed = await logoutMcpOAuth('oauth-srv', serverUrl, oauthStore);
    assert.equal(removed, true);
    assert.equal(await oauthStore.get('oauth-srv', serverUrl), undefined);
    const other = await oauthStore.get('other-srv', 'https://other.example.com/mcp');
    assert.equal(other?.accessToken, 'other-account-token-stay-intact');

    await reg.closeAll();
  } finally {
    await harness.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('OAuth handles user denial and invalid callback state mismatch safely', async () => {
  const harness = await startOAuthTestHarness();
  try {
    const backend = new InMemoryKeychainBackend({ state: 'available' });
    const secretStore = new KeychainSecretStore({ namespace: 'mcp-oauth', backend });
    const oauthStore = new KeychainMcpOAuthStore(secretStore);
    const serverUrl = `${harness.baseUrl}/mcp`;

    // 1. User denial (?error=access_denied)
    await assert.rejects(
      () =>
        performMcpOAuthLogin({
          serverName: 'deny-srv',
          serverUrl,
          store: oauthStore,
          openAuthorizationUrl: async (authUrl) => {
            const parsed = new URL(authUrl);
            const redirectUri = parsed.searchParams.get('redirect_uri') || '';
            const status = await hitCallback(`${redirectUri}?error=access_denied&error_description=User+cancelled`);
            assert.equal(status, 400);
          },
        }),
      (/** @type {any} */ err) => err?.code === MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED && /access_denied/.test(err.message)
    );

    // 2. Invalid callback (CSRF state mismatch)
    await assert.rejects(
      () =>
        performMcpOAuthLogin({
          serverName: 'csrf-srv',
          serverUrl,
          store: oauthStore,
          openAuthorizationUrl: async (authUrl) => {
            const { code, redirectUri } = harness.issueAuthCode(authUrl);
            const status = await hitCallback(`${redirectUri}?code=${encodeURIComponent(code)}&state=wrong-state`);
            assert.equal(status, 400);
          },
        }),
      (/** @type {any} */ err) => err?.code === MCP_ERROR_CODES.ERR_MCP_OAUTH_FAILED && /state mismatch/i.test(err.message)
    );
  } finally {
    await harness.close();
  }
});
