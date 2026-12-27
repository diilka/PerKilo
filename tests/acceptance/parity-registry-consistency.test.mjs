import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '../..');
const repoDir = path.resolve(appDir, '../research/perkilo-2026-12-22/repos/PerplexiCode-Kilo');
const parityDir = path.resolve(appDir, 'docs/parity');

test('[STEP-013] Bidirectional parity registry covers 100% of upstream commands, settings, UI messages, and P-001..P-021 scenarios', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(repoDir, 'package.json'), 'utf8'));
  const controllerSrc = fs.readFileSync(path.join(repoDir, 'src/agent/controller.ts'), 'utf8');

  const inventoryMd = fs.readFileSync(path.join(parityDir, 'source-inventory.md'), 'utf8');
  const scenariosMd = fs.readFileSync(path.join(parityDir, 'scenarios.md'), 'utf8');
  const vscodeMapMd = fs.readFileSync(path.join(parityDir, 'vscode-api-map.md'), 'utf8');

  // 1. Every upstream command (38) must appear in source-inventory.md
  const upstreamCommands = (pkg.contributes?.commands ?? []).map((/** @type {{ command: string }} */ c) => c.command);
  assert.equal(upstreamCommands.length, 38);
  for (const cmd of upstreamCommands) {
    assert.ok(inventoryMd.includes(`\`${cmd}\``), `Missing upstream command in source-inventory.md: ${cmd}`);
  }

  // 2. Every upstream configuration setting (64) must appear in source-inventory.md
  const upstreamConfigs = Object.keys(pkg.contributes?.configuration?.properties ?? {});
  assert.equal(upstreamConfigs.length, 64);
  for (const cfg of upstreamConfigs) {
    assert.ok(inventoryMd.includes(`\`${cfg}\``), `Missing upstream setting in source-inventory.md: ${cfg}`);
  }

  // 3. Every switch-case UI message handled in controller.ts must appear in source-inventory.md
  const controllerMessageTypes = [
    ...new Set([...controllerSrc.matchAll(/case\s+['"]([A-Za-z0-9_]+)['"]\s*:/g)].map((m) => m[1])),
  ];
  assert.ok(controllerMessageTypes.length >= 60);
  for (const msgType of controllerMessageTypes) {
    assert.ok(
      inventoryMd.includes(`\`${msgType}\``),
      `Missing controller UI message in source-inventory.md: ${msgType}`
    );
  }

  // 4. All parent requirement IDs P-001..P-021 must expand into unique atomic P-XXX.Y scenarios with assigned STEP owners
  const scenarioIdMatches = [...scenariosMd.matchAll(/\|\s*\*\*(P-\d{3}\.\d+)\*\*\s*\|\s*(P-\d{3})\s*\|([^|\n]+)\|([^|\n]+)\|([^|\n]+)\|/g)];
  assert.ok(scenarioIdMatches.length >= 45, `Expected >= 45 atomic scenarios, got ${scenarioIdMatches.length}`);

  const seenScenarioIds = new Set();
  const coveredParents = new Set();
  for (const match of scenarioIdMatches) {
    const [, childId, parentId, , , stepOwner] = match;
    assert.equal(seenScenarioIds.has(childId), false, `Duplicate scenario ID: ${childId}`);
    seenScenarioIds.add(childId);
    coveredParents.add(parentId);
    assert.match(stepOwner, /STEP-\d{3}/, `Scenario ${childId} has no assigned STEP owner`);
  }

  for (let n = 1; n <= 21; n += 1) {
    const pid = `P-${String(n).padStart(3, '0')}`;
    assert.ok(coveredParents.has(pid), `Parent requirement ${pid} has no atomic scenarios in scenarios.md`);
  }

  // 5. All 10 vscode-dependent upstream files must be documented in vscode-api-map.md
  const expectedVscodeFiles = [
    'src/storage/accountManager.ts',
    'src/config/settingsStore.ts',
    'src/agent/taskStore.ts',
    'src/agent/coreBridge.ts',
    'src/agent/vscodeHost.ts',
    'src/providers/loginProvider.ts',
    'src/migration/legacyImport.ts',
    'src/ui/statusBar.ts',
    'src/extension.ts',
    'src/agent/controller.ts',
  ];
  for (const file of expectedVscodeFiles) {
    assert.ok(vscodeMapMd.includes(`\`${file}\``), `Missing vscode-dependent file in vscode-api-map.md: ${file}`);
  }
});
