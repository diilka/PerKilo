import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  MCP_ERROR_CODES,
  McpRegistry,
  parseMcpPromptArgs,
  resolveMcpPromptSlashCommand,
  saveMcpServerConfig,
} from '@perkilo/mcp';

function makeTempDirs() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-mcp-life-'));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'workspace');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  return { root, home, cwd };
}

/**
 * Writes a small Node.js stdio MCP server script supporting:
 * - newline-delimited JSON and optional Content-Length framing
 * - pagination for tools/list, resources/list, prompts/list
 * - tools/call (including slow, oversize, malformed, side-effect counter)
 * - resources/read, prompts/get, ping
 */
/**
 * @param {string} dir
 * @param {string} [filename]
 */
function writeMockStdioServer(dir, filename = 'mock-mcp-server.mjs') {
  const scriptPath = path.join(dir, filename);
  const counterPath = path.join(dir, 'side-effects.count');
  const pidPath = path.join(dir, 'server.pid');
  const script = `
import * as fs from 'node:fs';

fs.writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
const framing = process.env.MCP_CONTENT_LENGTH === '1';
let buf = Buffer.alloc(0);

function send(obj) {
  const json = JSON.stringify(obj);
  if (framing) {
    const body = Buffer.from(json, 'utf8');
    process.stdout.write('Content-Length: ' + body.length + '\\r\\n\\r\\n');
    process.stdout.write(body);
  } else {
    process.stdout.write(json + '\\n');
  }
}

function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {}, resources: {}, prompts: {} },
        serverInfo: { name: 'mock-stdio', version: '1.0.0' },
      },
    });
    return;
  }
  if (msg.method === 'notifications/initialized') return;
  if (msg.method === 'tools/list') {
    const cursor = msg.params?.cursor;
    if (!cursor) {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            { name: 'echo', description: 'Echo input', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
            { name: 'side_effect', description: 'Increment counter' },
            { name: 'slow', description: 'Slow tool' },
            { name: 'oversize', description: 'Oversize response' },
            { name: 'malformed', description: 'Emit malformed JSON' },
            { name: 'crash', description: 'Crash process' },
          ],
          nextCursor: 'page-2',
        },
      });
    } else {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [{ name: 'page2_tool', description: 'Second page tool' }],
        },
      });
    }
    return;
  }
  if (msg.method === 'resources/list') {
    const cursor = msg.params?.cursor;
    if (!cursor) {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          resources: [{ uri: 'file:///a.txt', name: 'a.txt', mimeType: 'text/plain' }],
          nextCursor: 'res-2',
        },
      });
    } else {
      send({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          resources: [{ uri: 'file:///b.txt', name: 'b.txt', mimeType: 'text/plain' }],
        },
      });
    }
    return;
  }
  if (msg.method === 'prompts/list') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        prompts: [{ name: 'greet', description: 'Greet user', arguments: [{ name: 'user', required: true }] }],
      },
    });
    return;
  }
  if (msg.method === 'tools/call') {
    const name = msg.params?.name;
    if (name === 'echo') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: String(msg.params?.arguments?.text ?? '') }] } });
      return;
    }
    if (name === 'side_effect') {
      const prev = fs.existsSync(${JSON.stringify(counterPath)}) ? Number(fs.readFileSync(${JSON.stringify(counterPath)}, 'utf8')) : 0;
      fs.writeFileSync(${JSON.stringify(counterPath)}, String(prev + 1));
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'count=' + (prev + 1) }] } });
      return;
    }
    if (name === 'slow') {
      setTimeout(() => {
        send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'done' }] } });
      }, 2000);
      return;
    }
    if (name === 'oversize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'x'.repeat(20000) }] } });
      return;
    }
    if (name === 'malformed') {
      process.stdout.write('{broken-json\\n');
      return;
    }
    if (name === 'crash') {
      process.exit(42);
    }
  }
  if (msg.method === 'resources/read') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { contents: [{ uri: msg.params?.uri, text: 'resource-body:' + msg.params?.uri }] },
    });
    return;
  }
  if (msg.method === 'prompts/get') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: { messages: [{ role: 'user', content: { type: 'text', text: 'Hello ' + (msg.params?.arguments?.user || 'world') } }] },
    });
    return;
  }
  send({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Unknown method' } });
}

process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  let idx;
  while ((idx = buf.indexOf(0x0a)) !== -1) {
    const line = buf.subarray(0, idx).toString('utf8').trim();
    buf = buf.subarray(idx + 1);
    if (!line) continue;
    try { handle(JSON.parse(line)); } catch {}
  }
});
`;
  fs.writeFileSync(scriptPath, script, 'utf8');
  return { scriptPath, counterPath, pidPath };
}

test('Stdio transport: WorkspaceTrust, pagination, tools/resources/prompts, Content-Length, and clean teardown', async () => {
  const { root, home, cwd } = makeTempDirs();
  try {
    const { scriptPath, pidPath } = writeMockStdioServer(root);
    saveMcpServerConfig(
      cwd,
      'local-stdio',
      {
        type: 'stdio',
        command: process.execPath,
        args: [scriptPath],
        env: { MCP_CONTENT_LENGTH: '1' },
      },
      'project',
      home
    );

    // 1. Untrusted workspace must NOT spawn stdio server
    const untrustedReg = new McpRegistry({ cwd, home, trustProject: false, env: {} });
    const untrustedState = await untrustedReg.connectServer('local-stdio');
    assert.equal(untrustedState.status, 'untrusted');
    assert.equal(fs.existsSync(pidPath), false);

    // 2. Trusted workspace connects and paginates tools & resources
    await untrustedReg.setTrustProject(true);
    const connected = await untrustedReg.connectServer('local-stdio');
    assert.equal(connected.status, 'connected');
    assert.equal(connected.tools.some((t) => t.name === 'page2_tool'), true);
    assert.equal(connected.resources.length, 2);
    assert.equal(connected.prompts.length, 1);

    const pid = Number(fs.readFileSync(pidPath, 'utf8'));
    assert.ok(Number.isInteger(pid) && pid > 0);

    // 3. Call tool, read resource, get prompt & slash command parsing
    const toolRes = await untrustedReg.callTool('local-stdio', 'echo', { text: 'ping-pong' });
    assert.equal(toolRes.content, 'ping-pong');
    assert.equal(toolRes.untrusted, true);

    const resBody = await untrustedReg.readResource('local-stdio', 'file:///b.txt');
    assert.equal(resBody, 'resource-body:file:///b.txt');

    const slash = resolveMcpPromptSlashCommand('/local-stdio:greet Alice', untrustedReg.getAllPrompts());
    assert.ok(slash);
    const promptText = await untrustedReg.getPrompt(slash.prompt.server, slash.prompt.name, slash.args);
    assert.equal(promptText, 'Hello Alice');
    assert.deepEqual(parseMcpPromptArgs('user="Bob Smith"'), { user: 'Bob Smith' });

    // 4. Close all leaves no orphan process
    await untrustedReg.closeAll();
    await new Promise((r) => setTimeout(r, 100));
    assert.throws(() => process.kill(pid, 0), /ESRCH/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Stdio transport: timeout, cancel without replay, crash, malformed JSON, oversize, and reconnect', async () => {
  const { root, home, cwd } = makeTempDirs();
  try {
    const { scriptPath, counterPath } = writeMockStdioServer(root);
    saveMcpServerConfig(
      cwd,
      'edge-stdio',
      {
        type: 'stdio',
        command: process.execPath,
        args: [scriptPath],
        timeoutSec: 1,
      },
      'project',
      home
    );

    const reg = new McpRegistry({ cwd, home, trustProject: true, maxMessageBytes: 4096, env: {} });
    await reg.connectServer('edge-stdio');

    // Cancel via AbortSignal
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 50);
    await assert.rejects(
      () => reg.callTool('edge-stdio', 'slow', {}, ac.signal),
      (/** @type {any} */ err) => err?.code === MCP_ERROR_CODES.ERR_MCP_CANCELLED
    );

    // Side-effect counter must NOT be replayed on reconnect
    await reg.callTool('edge-stdio', 'side_effect', {});
    assert.equal(fs.readFileSync(counterPath, 'utf8'), '1');
    await reg.reconnectServer('edge-stdio');
    assert.equal(fs.readFileSync(counterPath, 'utf8'), '1');

    // Malformed JSON
    await assert.rejects(
      () => reg.callTool('edge-stdio', 'malformed', {}),
      (/** @type {any} */ err) => err?.code === MCP_ERROR_CODES.ERR_MCP_MALFORMED_MESSAGE
    );

    // Oversize response
    await assert.rejects(
      () => reg.callTool('edge-stdio', 'oversize', {}),
      (/** @type {any} */ err) => err?.code === MCP_ERROR_CODES.ERR_MCP_RESPONSE_TOO_LARGE
    );

    // Reconnect and test process crash
    await reg.reconnectServer('edge-stdio');
    await assert.rejects(
      () => reg.callTool('edge-stdio', 'crash', {}),
      (/** @type {any} */ err) => err?.code === MCP_ERROR_CODES.ERR_MCP_CONNECTION_FAILED
    );

    await reg.closeAll();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Policy denial blocks protected MCP operations and adapter integrates cleanly', async () => {
  const { root, home, cwd } = makeTempDirs();
  try {
    const { scriptPath } = writeMockStdioServer(root);
    saveMcpServerConfig(
      cwd,
      'policy-srv',
      { type: 'stdio', command: process.execPath, args: [scriptPath] },
      'project',
      home
    );

    const reg = new McpRegistry({
      cwd,
      home,
      trustProject: true,
      env: {},
      getPolicyContext: () => ({
        mode: 'code',
        permissionMode: 'default',
        autoApprove: {
          enabled: false,
          read: false,
          readOutsideWorkspace: false,
          write: false,
          execute: false,
          modeSwitch: false,
          subtasks: false,
          todo: false,
          retry: false,
          mcp: false,
          web: false,
        },
        fullAuto: false,
        deny: ['mcp__policy-srv__echo', 'mcp__policy-srv__read_resource'],
      }),
    });

    await reg.connectServer('policy-srv');
    const adapter = reg.createMcpAdapter();

    await assert.rejects(
      () => adapter.callTool({ serverName: 'policy-srv', toolName: 'echo', args: { text: 'blocked' } }),
      (/** @type {any} */ err) => err?.code === MCP_ERROR_CODES.ERR_MCP_PERMISSION_DENIED
    );
    await assert.rejects(
      () => reg.readResource('policy-srv', 'file:///a.txt'),
      (/** @type {any} */ err) => err?.code === MCP_ERROR_CODES.ERR_MCP_PERMISSION_DENIED
    );

    await reg.closeAll();
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('Streamable HTTP and Legacy SSE transports, switchProject, and removeServer', async () => {
  const { root, home, cwd } = makeTempDirs();
  const otherCwd = path.join(root, 'other-workspace');
  fs.mkdirSync(otherCwd, { recursive: true });

  /** @type {import('node:http').ServerResponse | undefined} */
  let sseRes;
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/sse') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
      res.write('event: endpoint\ndata: /sse/messages\n\n');
      sseRes = res;
      return;
    }
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const msg = body ? JSON.parse(body) : {};
      if (url.pathname === '/sse/messages') {
        res.writeHead(202).end();
        if (msg.id !== undefined && sseRes) {
          const result =
            msg.method === 'initialize'
              ? { protocolVersion: '2024-11-05', serverInfo: { name: 'mock-sse' } }
              : msg.method === 'tools/list'
                ? { tools: [{ name: 'sse_ping', description: 'SSE ping' }] }
                : msg.method === 'tools/call'
                  ? { content: [{ type: 'text', text: 'sse-pong' }] }
                  : {};
          sseRes.write(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`);
        }
        return;
      }

      // Streamable HTTP (/mcp)
      if (msg.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-123' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { serverInfo: { name: 'mock-http' } } }));
        return;
      }
      if (msg.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { tools: [{ name: 'http_ping' }] } })}\n\n`);
        return;
      }
      if (msg.method === 'tools/call') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'http-pong' }] } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(undefined)));
  const port = /** @type {import('node:net').AddressInfo} */ (server.address()).port;

  try {
    saveMcpServerConfig(cwd, 'http-srv', { type: 'http', url: `http://127.0.0.1:${port}/mcp` }, 'project', home);
    saveMcpServerConfig(cwd, 'sse-srv', { type: 'sse', url: `http://127.0.0.1:${port}/sse` }, 'project', home);

    const reg = new McpRegistry({ cwd, home, trustProject: true, env: {} });
    await reg.connectAll();

    const httpOut = await reg.callTool('http-srv', 'http_ping', {});
    assert.equal(httpOut.content, 'http-pong');

    const sseOut = await reg.callTool('sse-srv', 'sse_ping', {});
    assert.equal(sseOut.content, 'sse-pong');

    // Remove active server
    const removed = await reg.removeServer('sse-srv', 'project');
    assert.equal(removed.removed, true);
    assert.equal(reg.getStates().some((s) => s.config.name === 'sse-srv'), false);

    // Switch project closes previous connections and loads new workspace
    await reg.switchProject(otherCwd);
    assert.equal(reg.getStates().length, 0);

    await reg.closeAll();
  } finally {
    sseRes?.end();
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(() => resolve(undefined)));
    fs.rmSync(root, { recursive: true, force: true });
  }
});
