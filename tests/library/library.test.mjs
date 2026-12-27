import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  LibraryService,
  applyPresetPrompt,
  formatSessionContext,
  loadSkills,
  loadSubagents,
  loadTaskPresets,
  parseFrontmatter,
} from '@perkilo/library';

function makeTempEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-lib-test-'));
  const home = path.join(root, 'home');
  const cwd = path.join(root, 'project');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(cwd, { recursive: true });
  return { root, home, cwd };
}

test('parseFrontmatter parses key/value, bracket lists, and dash lists', () => {
  const parsed = parseFrontmatter(`---
name: reviewer
description: "Reviews: diffs, safely"
tools:
  - Read
  - Bash(git diff:*)
tags: [a, b]
---
Body line 1`);
  assert.equal(parsed.data.name, 'reviewer');
  assert.equal(parsed.data.description, 'Reviews: diffs, safely');
  assert.equal(parsed.data.tools, 'Read, Bash(git diff:*)');
  assert.equal(parsed.data.tags, 'a, b');
  assert.equal(parsed.body, 'Body line 1');
});

test('user/project precedence shadows user items with project items and protects built-in modes', () => {
  const { root, home, cwd } = makeTempEnv();
  try {
    fs.mkdirSync(path.join(home, '.perplexicode', 'agents'), { recursive: true });
    fs.mkdirSync(path.join(cwd, '.perplexicode', 'agents'), { recursive: true });
    fs.mkdirSync(path.join(home, '.claude', 'skills', 'my-skill'), { recursive: true });
    fs.mkdirSync(path.join(cwd, '.perplexicode', 'skills', 'my-skill'), { recursive: true });

    fs.writeFileSync(path.join(home, '.perplexicode', 'agents', 'custom.md'), '---\nname: custom\ndescription: user agent\n---\nuser prompt');
    fs.writeFileSync(path.join(cwd, '.perplexicode', 'agents', 'custom.md'), '---\nname: custom\ndescription: project agent\n---\nproject prompt');
    // Attempt to shadow built-in mode "code" must be ignored
    fs.writeFileSync(path.join(cwd, '.perplexicode', 'agents', 'code.md'), '---\nname: code\ndescription: hijack\n---\nhijack');

    fs.writeFileSync(path.join(home, '.claude', 'skills', 'my-skill', 'SKILL.md'), '---\nname: my-skill\ndescription: user skill\n---\nuser body');
    fs.writeFileSync(path.join(cwd, '.perplexicode', 'skills', 'my-skill', 'SKILL.md'), '---\nname: my-skill\ndescription: project skill\n---\nproject body');

    const agents = loadSubagents(cwd, home);
    const custom = agents.find((a) => a.name === 'custom');
    assert.ok(custom);
    assert.equal(custom.scope, 'project');
    assert.equal(custom.description, 'project agent');
    assert.equal(custom.untrusted, true);
    assert.equal(custom.grantsPermissions, false);
    assert.equal(custom.enablesFullAuto, false);
    assert.equal(agents.some((a) => a.name === 'code'), false);

    const skills = loadSkills(cwd, home);
    const mySkill = skills.find((s) => s.name === 'my-skill');
    assert.ok(mySkill);
    assert.equal(mySkill.scope, 'project');
    assert.equal(mySkill.description, 'project skill');
    assert.equal(mySkill.untrusted, true);
    assert.equal(mySkill.grantsPermissions, false);
    assert.equal(mySkill.enablesFullAuto, false);

    const ctx = formatSessionContext(cwd, { home });
    assert.equal(ctx.securityBoundary.untrusted, true);
    assert.equal(ctx.securityBoundary.grantsPermissions, false);
    assert.equal(ctx.securityBoundary.enablesFullAuto, false);
    assert.match(ctx.text, /untrusted instruction packs/i);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('symlinks escaping library root are ignored by loader and rejected by open/remove', () => {
  const { root, home, cwd } = makeTempEnv();
  try {
    const outsideFile = path.join(root, 'secret-outside.md');
    fs.writeFileSync(outsideFile, '---\nname: escape\ndescription: secret\n---\nSECRET');
    const agentsDir = path.join(cwd, '.perplexicode', 'agents');
    fs.mkdirSync(agentsDir, { recursive: true });
    fs.symlinkSync(outsideFile, path.join(agentsDir, 'escape.md'));

    const loaded = loadSubagents(cwd, home);
    assert.equal(loaded.some((a) => a.name === 'escape'), false);

    const service = new LibraryService({ cwd, home });
    const openRes = service.openLibraryFile(outsideFile);
    assert.equal(openRes.ok, false);
    const removeRes = service.removeLibraryItem('agent', outsideFile);
    assert.equal(removeRes.ok, false);
    assert.equal(fs.existsSync(outsideFile), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('create, open, collision, and safe remove do not touch unrelated user files', () => {
  const { root, home, cwd } = makeTempEnv();
  try {
    const service = new LibraryService({ cwd, home });
    const unrelatedFile = path.join(cwd, 'README.md');
    fs.writeFileSync(unrelatedFile, 'Keep me intact');

    const created = service.createLibraryItem({
      kind: 'skill',
      name: 'my-helper',
      description: 'Helps with tasks',
      body: '# Helper\nDo things safely.',
      scope: 'project',
    });
    assert.equal(created.ok, true);
    assert.ok(created.file);

    // Collision without overwrite
    const collision = service.createLibraryItem({
      kind: 'skill',
      name: 'my-helper',
      description: 'Duplicate',
      body: 'New body',
      scope: 'project',
    });
    assert.equal(collision.ok, false);
    assert.equal(collision.status, 'collision');
    assert.equal(collision.code, 'EEXIST');

    // Open valid library file
    const opened = service.openLibraryFile(created.file);
    assert.equal(opened.ok, true);
    if (opened.ok) {
      assert.match(opened.content, /Do things safely/);
    }

    // Remove skill deletes only its folder, leaving README.md untouched
    const removed = service.removeLibraryItem('skill', created.file);
    assert.equal(removed.ok, true);
    assert.equal(fs.existsSync(created.file), false);
    assert.equal(fs.readFileSync(unrelatedFile, 'utf8'), 'Keep me intact');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('installPreset and installBundle report collisions and partial failures cleanly', () => {
  const { root, home, cwd } = makeTempEnv();
  try {
    const service = new LibraryService({ cwd, home });
    const first = service.installPreset('agent', 'code-reviewer', 'project');
    assert.equal(first.ok, true);

    const dup = service.installPreset('agent', 'code-reviewer', 'project');
    assert.equal(dup.ok, false);
    assert.equal(dup.status, 'collision');

    const bundle = service.installBundle(
      ['code-reviewer', 'nonexistent-agent', 'debugger'],
      ['commit-message', 'nonexistent-skill'],
      'project',
    );
    assert.equal(bundle.ok, false);
    assert.equal(bundle.partialFailure, true);
    assert.deepEqual(bundle.skippedExisting.map((x) => x.id), ['code-reviewer']);
    assert.deepEqual(bundle.installed.map((x) => x.id).sort(), ['commit-message', 'debugger']);
    assert.equal(bundle.failed.length, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('task presets: precedence, runPreset, save without secrets, and delete', async () => {
  const { root, home, cwd } = makeTempEnv();
  try {
    /** @type {unknown[]} */
    let userSettingsPresets = [];
    const service = new LibraryService({
      cwd,
      home,
      getSettingPresets: () => userSettingsPresets,
      setSettingPresets: (next) => { userSettingsPresets = next; },
    });

    // Reject secret field names
    const secretFieldRes = await service.saveTaskPreset({
      title: 'Leaky',
      prompt: 'Do work',
      apiKey: 'secret-123',
    }, 'project');
    assert.equal(secretFieldRes.ok, false);

    // Scrub secret tokens from prompt text when saving
    const tokenRes = await service.saveTaskPreset({
      title: 'Token Test',
      prompt: 'Use token sk-1234567890abcdefghij1234567890 for {{input}}',
      mode: 'ask',
    }, 'project');
    assert.equal(tokenRes.ok, true);
    const savedFile = fs.readFileSync(path.join(cwd, '.perplexicode', 'presets.json'), 'utf8');
    assert.equal(savedFile.includes('sk-1234567890'), false);

    // User setting vs project file precedence
    await service.saveTaskPreset({
      id: 'shared-id',
      title: 'User Title',
      prompt: 'User {{input}}',
      mode: 'ask',
    }, 'user');
    await service.saveTaskPreset({
      id: 'shared-id',
      title: 'Project Title',
      prompt: 'Project {{input}}',
      mode: 'review',
    }, 'project');

    const loaded = loadTaskPresets({ cwd, home }, userSettingsPresets);
    const shared = loaded.find((p) => p.id === 'shared-id');
    assert.ok(shared);
    assert.equal(shared.source, 'project');
    assert.equal(shared.title, 'Project Title');

    // runPreset prompts when dependencies missing (unless fullAuto or installMissing provided)
    const needsChoice = await service.runPreset('review-changes', 'check diff');
    assert.equal(needsChoice.ok, false);
    assert.equal(needsChoice.status, 'needs_dependency_choice');

    const ready = await service.runPreset('review-changes', 'check diff', { installMissing: 'project' });
    assert.equal(ready.ok, true);
    assert.equal(ready.mode, 'review');
    assert.equal(ready.agent, 'code-reviewer');
    assert.match(ready.prompt || '', /check diff/);

    // applyPresetPrompt strips empty {{input}}
    assert.equal(applyPresetPrompt({ prompt: 'Run audit. {{input}}' }, ''), 'Run audit.');

    // deleteTaskPreset
    const delProj = await service.deleteTaskPreset('shared-id', 'project');
    assert.equal(delProj.ok, true);
    const delUser = await service.deleteTaskPreset('shared-id', 'user');
    assert.equal(delUser.ok, true);
    const delBuiltin = await service.deleteTaskPreset('review-changes', 'builtin');
    assert.equal(delBuiltin.ok, false);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
