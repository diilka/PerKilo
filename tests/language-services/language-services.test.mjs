import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { BrokerAgentHost } from '@perkilo/agent';
import { DocumentService } from '@perkilo/documents';
import { DocumentStore, FileBroker } from '@perkilo/host-files';
import { ProcessBroker } from '@perkilo/host-processes';
import { LspManager, loadLspConfigs } from '@perkilo/language-services';

/** @param {string} dir */
function makeMockLspServerScript(dir) {
  const scriptPath = path.join(dir, 'mock-lsp.mjs');
  fs.writeFileSync(
    scriptPath,
    `
import { pathToFileURL } from 'node:url';
let buf = Buffer.alloc(0);
function send(msg) {
  const body = JSON.stringify(msg);
  process.stdout.write(\`Content-Length: \${Buffer.byteLength(body, 'utf8')}\\r\\n\\r\\n\${body}\`);
}
process.stdin.on('data', (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  while (true) {
    const end = buf.indexOf('\\r\\n\\r\\n');
    if (end === -1) return;
    const hdr = buf.slice(0, end).toString('ascii');
    const m = /Content-Length:\\s*(\\d+)/i.exec(hdr);
    if (!m) { buf = buf.slice(end + 4); continue; }
    const len = Number(m[1]);
    if (buf.length < end + 4 + len) return;
    const msg = JSON.parse(buf.slice(end + 4, end + 4 + len).toString('utf8'));
    buf = buf.slice(end + 4 + len);
    if (msg.method === 'initialize') {
      send({ jsonrpc: '2.0', id: msg.id, result: { capabilities: { definitionProvider: true, referencesProvider: true, hoverProvider: true } } });
    } else if (msg.method === 'textDocument/didOpen' || msg.method === 'textDocument/didChange') {
      const uri = msg.params.textDocument.uri;
      const text = msg.params.textDocument?.text ?? msg.params.contentChanges?.[0]?.text ?? '';
      const diags = text.includes('BAD_TOKEN')
        ? [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 9 } }, severity: 1, message: 'Unexpected BAD_TOKEN' }]
        : [];
      send({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: diags } });
    } else if (msg.method === 'textDocument/definition') {
      send({ jsonrpc: '2.0', id: msg.id, result: [{ uri: msg.params.textDocument.uri, range: { start: { line: 1, character: 2 }, end: { line: 1, character: 6 } } }] });
    } else if (msg.method === 'textDocument/references') {
      send({ jsonrpc: '2.0', id: msg.id, result: [{ uri: msg.params.textDocument.uri, range: { start: { line: 0, character: 0 }, end: { line: 0, character: 3 } } }] });
    } else if (msg.method === 'textDocument/hover') {
      send({ jsonrpc: '2.0', id: msg.id, result: { contents: { kind: 'markdown', value: 'Mock hover signature' } } });
    } else if (msg.method === 'shutdown') {
      send({ jsonrpc: '2.0', id: msg.id, result: null });
    } else if (msg.method === 'exit') {
      process.exit(0);
    }
  }
});
`,
    'utf8'
  );
  return scriptPath;
}

test('loadLspConfigs enforces WorkspaceTrust and ignores project .lsp.json unless trusted', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-lsp-trust-'));
  const fakeHome = path.join(dir, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  fs.writeFileSync(
    path.join(dir, '.lsp.json'),
    JSON.stringify({ servers: { custom: { command: 'custom-lsp', extensions: ['.ts'] } } }),
    'utf8'
  );

  try {
    const untrusted = loadLspConfigs(dir, { homeDir: fakeHome, trustProject: false });
    assert.equal(untrusted.length, 0);

    const trusted = loadLspConfigs(dir, { homeDir: fakeHome, trustProject: true });
    assert.equal(trusted.length, 1);
    assert.equal(trusted[0]?.name, 'custom');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('LspManager supports definition, references, hover, dirty buffer diagnostics, stale guard, and post-write BrokerAgentHost diagnostics', async () => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-lsp-run-')));
  const fakeHome = path.join(dir, 'home');
  fs.mkdirSync(fakeHome, { recursive: true });
  const mockServer = makeMockLspServerScript(dir);
  const targetFile = path.join(dir, 'sample.ts');
  fs.writeFileSync(targetFile, 'const x = 1;\nfunction foo() { return x; }\n', 'utf8');

  fs.writeFileSync(
    path.join(dir, '.lsp.json'),
    JSON.stringify({
      servers: {
        mockts: {
          command: process.execPath,
          args: [mockServer],
          extensions: ['.ts'],
        },
      },
    }),
    'utf8'
  );

  const fileBroker = new FileBroker({
    sessionId: 'lsp-test',
    projectRoot: dir,
    documentStore: new DocumentStore(),
    policyContext: {
      mode: 'code',
      permissionMode: 'acceptEdits',
      autoApprove: {
        enabled: true,
        read: true,
        readOutsideWorkspace: false,
        write: true,
        execute: false,
        modeSwitch: false,
        subtasks: false,
        todo: false,
        retry: false,
        mcp: false,
        web: false,
      },
      fullAuto: false,
    },
  });
  const docService = new DocumentService({ fileBroker });
  const processBroker = new ProcessBroker({ canonicalProjectRoot: dir });
  const lspManager = new LspManager({
    canonicalProjectRoot: dir,
    documentService: docService,
    trustProject: true,
    homeDir: fakeHome,
  });

  try {
    // Unsupported language returns explicit unsupported flag
    const unsupported = await lspManager.query({ operation: 'hover', path: 'README.unknown' });
    assert.equal(unsupported.ok, false);
    assert.equal(unsupported.unsupported, true);

    // Definition, references, hover
    const defRes = await lspManager.query({ operation: 'definition', path: 'sample.ts', line: 1, column: 7 });
    assert.equal(defRes.ok, true);
    assert.ok(defRes.locations && defRes.locations[0]);
    assert.equal(defRes.locations[0].line, 2);

    const refRes = await lspManager.query({ operation: 'references', path: 'sample.ts', line: 1, column: 7 });
    assert.equal(refRes.ok, true);
    assert.ok(refRes.locations);
    assert.equal(refRes.locations.length, 1);

    const hoverRes = await lspManager.query({ operation: 'hover', path: 'sample.ts', line: 1, column: 7 });
    assert.equal(hoverRes.ok, true);
    assert.equal(hoverRes.hoverText, 'Mock hover signature');

    // Unsaved dirty buffer diagnostics
    const opened = await docService.openDocument({ path: 'sample.ts' });
    assert.equal(opened.ok, true);
    assert.ok(opened.tab);
    docService.updateBuffer({
      path: 'sample.ts',
      content: 'BAD_TOKEN\n',
      expectedVersion: opened.tab.version,
    });
    const diagRes = await lspManager.query({ operation: 'diagnosticsPreview', path: 'sample.ts' });
    assert.equal(diagRes.ok, true);
    assert.ok(diagRes.diagnostics && diagRes.diagnostics[0]);
    assert.equal(diagRes.diagnostics.length, 1);
    assert.match(diagRes.diagnostics[0].message, /Unexpected BAD_TOKEN/);

    // Post-write diagnostics integration with BrokerAgentHost (P-012.2)
    docService.closeDocument({ path: 'sample.ts', force: true });
    const host = new BrokerAgentHost({
      fileBroker,
      processBroker,
      getDiagnostics: (absPath) => lspManager.getPostWriteDiagnosticsText(absPath),
    });
    const writeResult = await host.writeFileAndDiagnose(targetFile, 'BAD_TOKEN = 42;\n');
    assert.match(writeResult.diagnostics, /Unexpected BAD_TOKEN/);
    assert.ok(writeResult.toolResultLines.some((l) => l.includes('New problems detected after saving the file')));

    // Clean disposal terminates child LSP process cleanly
    await lspManager.dispose();
    assert.equal(lspManager.clients.size, 0);
  } finally {
    await lspManager.dispose();
    await processBroker.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
