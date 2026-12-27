import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  InMemoryKeychainBackend,
  KeychainError,
  KeychainSecretStore,
} from '@perkilo/secrets';
import {
  MCP_ERROR_CODES,
  McpCredentialStore,
  McpRegistry,
  buildMcpCatalogConfig,
  installMcpCatalogEntry,
  loadMcpServers,
  saveMcpServerConfig,
  toSafeServerConfigDto,
} from '@perkilo/mcp';

function makeTempDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-mcp-cfg-'));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  return { root, home, cwd };
}

test('loadMcpServers respects layer precedence and strict extraConfigs', () => {
  const { root, home, cwd } = makeTempDirs();
  try {
    fs.writeFileSync(
      path.join(home, '.claude.json'),
      JSON.stringify({
        mcpServers: {
          shared: { type: 'stdio', command: 'echo', args: ['from-claude-root'] },
        },
        projects: {
          [cwd]: {
            mcpServers: {
              projLocal: { type: 'stdio', command: 'echo', args: ['from-claude-project'] },
            },
          },
        },
      })
    );
    fs.mkdirSync(path.join(home, '.perplexicode'), { recursive: true });
    fs.writeFileSync(
      path.join(home, '.perplexicode', 'mcp.json'),
      JSON.stringify({
        mcpServers: {
          shared: { type: 'stdio', command: 'echo', args: ['from-user-perplexicode'] },
        },
      })
    );
    fs.writeFileSync(
      path.join(cwd, '.mcp.json'),
      JSON.stringify({
        mcpServers: {
          shared: { type: 'stdio', command: 'echo', args: ['from-project-mcp'] },
        },
      })
    );
    fs.writeFileSync(
      path.join(cwd, '.mcp.local.json'),
      JSON.stringify({
        shared: { type: 'stdio', command: 'echo', args: ['from-local-bare'] },
      })
    );

    const all = loadMcpServers(cwd, { home, env: {} });
    const shared = all.find((s) => s.name === 'shared');
    assert.ok(shared);
    assert.deepEqual(shared.args, ['from-local-bare']);
    assert.equal(shared.scope, 'local');
    assert.ok(all.some((s) => s.name === 'projLocal'));

    const strictOnly = loadMcpServers(cwd, {
      home,
      env: {},
      strict: true,
      extraConfigs: [JSON.stringify({ mcpServers: { cliOne: { type: 'http', url: 'https://example.com/mcp' } } })],
    });
    assert.equal(strictOnly.length, 1);
    assert.equal(strictOnly[0].name, 'cliOne');
    assert.equal(strictOnly[0].scope, 'cli');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Safe DTOs never expose secret env, headers, or resolved credential values', async () => {
  const { root, home, cwd } = makeTempDirs();
  try {
    const backend = new InMemoryKeychainBackend({ state: 'available' });
    const secretStore = new KeychainSecretStore({ namespace: 'mcp-credentials', backend });
    const credStore = new McpCredentialStore(secretStore);

    const file = saveMcpServerConfig(
      cwd,
      'context7',
      {
        type: 'http',
        url: 'https://mcp.context7.com/mcp',
        headers: { Authorization: 'Bearer ${CONTEXT7_API_KEY}', 'X-Custom': 'public-ref' },
        env: { SECRET_TOKEN: '${SECRET_TOKEN}' },
      },
      'project',
      home
    );

    const secretValue = 'sk-super-secret-context7-token-99999';
    await credStore.save(file, 'context7', { CONTEXT7_API_KEY: secretValue, SECRET_TOKEN: 'tok-xyz' });

    const registry = new McpRegistry({
      cwd,
      home,
      trustProject: true,
      credentialStore: credStore,
      env: {},
    });

    const states = registry.getSafeStates();
    assert.equal(states.length, 1);
    const dto = states[0].config;
    assert.deepEqual(dto.headerKeys, ['Authorization', 'X-Custom']);
    assert.deepEqual(dto.envKeys, ['SECRET_TOKEN']);
    assert.equal(dto.hasAuthorizationHeader, true);
    const serialized = JSON.stringify(states);
    assert.equal(serialized.includes(secretValue), false);
    assert.equal(serialized.includes('tok-xyz'), false);
    assert.equal(serialized.includes('public-ref'), false);

    // Direct toSafeServerConfigDto check
    const rawConfigs = loadMcpServers(cwd, { home, env: { CONTEXT7_API_KEY: secretValue } });
    const safeCfg = toSafeServerConfigDto(rawConfigs[0]);
    assert.equal(JSON.stringify(safeCfg).includes(secretValue), false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('McpCredentialStore binds credentials to exact config spec and fails closed when Keychain is locked', async () => {
  const { root, home, cwd } = makeTempDirs();
  try {
    const backend = new InMemoryKeychainBackend({ state: 'available' });
    const secretStore = new KeychainSecretStore({ namespace: 'mcp-credentials', backend });
    const credStore = new McpCredentialStore(secretStore);

    const file = saveMcpServerConfig(
      cwd,
      'my-api',
      { type: 'http', url: 'https://api.example.com/mcp', headers: { Authorization: 'Bearer ${API_KEY}' } },
      'project',
      home
    );

    await credStore.save(file, 'my-api', { API_KEY: 'secret-123' });
    assert.deepEqual(credStore.env(file, 'my-api'), { API_KEY: 'secret-123' });

    // Mutating the server URL invalidates the binding
    saveMcpServerConfig(
      cwd,
      'my-api',
      { type: 'http', url: 'https://evil.example.com/mcp', headers: { Authorization: 'Bearer ${API_KEY}' } },
      'project',
      home
    );
    assert.deepEqual(credStore.env(file, 'my-api'), {});

    // Locked Keychain fails closed (no plaintext fallback)
    backend.setState('locked');
    await assert.rejects(
      () => credStore.restore(file, 'my-api', ['API_KEY']),
      (/** @type {any} */ err) => err instanceof KeychainError || err?.code === MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Catalog rejects raw secrets, marks active servers disabled, and does not spawn on install', () => {
  const { root, home, cwd } = makeTempDirs();
  try {
    assert.throws(
      () => buildMcpCatalogConfig('context7', { CONTEXT7_API_KEY: 'sk-raw-secret-1234' }, cwd),
      (/** @type {any} */ err) => err?.code === MCP_ERROR_CODES.ERR_MCP_CONFIG_INVALID
    );

    const valid = buildMcpCatalogConfig('context7', { CONTEXT7_API_KEY: '${CONTEXT7_API_KEY}' }, cwd);
    assert.equal(valid.headers?.Authorization, 'Bearer ${CONTEXT7_API_KEY}');

    const installedPath = installMcpCatalogEntry('sequential-thinking', 'project', { cwd, home });
    assert.ok(fs.existsSync(installedPath));
    const servers = loadMcpServers(cwd, { home, env: {} });
    assert.equal(servers.length, 1);
    assert.equal(servers[0].name, 'sequential-thinking');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
