import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  CatalogManager,
  CatalogVerificationError,
  MAX_CATALOG_BYTES,
  evaluateModelAvailability,
  listModelsWithAvailability,
  loadBundledCatalog,
  parseSha256Digest,
  verifyAndParseRemoteCatalog,
} from '@perkilo/models-catalog';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dataDir = path.resolve(__dirname, '../../../packages/models/catalog/data');
const bundledBytes = fs.readFileSync(path.join(dataDir, 'bundledModelsConfig.json'));
const bundledDoc = JSON.parse(bundledBytes.toString('utf8'));

const sha = (/** @type {string | Uint8Array} */ v) => createHash('sha256').update(v).digest('hex');

/**
 * Создаёт «удалённый» каталог на основе bundled с более новой датой и дополнительной моделью.
 * @param {(doc: any) => void} [mutate]
 */
function makeRemote(mutate) {
  const doc = structuredClone(bundledDoc);
  doc.snapshot_date = '2026-12-20';
  doc.models.synthetic_remote_model = {
    label: 'Synthetic Remote Model',
    description: 'test',
    mode: 'search',
    provider: 'OPENAI',
  };
  mutate?.(doc);
  const bytes = Buffer.from(JSON.stringify(doc), 'utf8');
  return { doc, bytes, sha: sha(bytes) };
}

/**
 * @param {Record<string, Uint8Array | Error>} routes
 */
function makeFetcher(routes) {
  /** @type {Array<{ url: string, maxBytes?: number }>} */
  const calls = [];
  return {
    calls,
    fn: async (/** @type {string} */ url, /** @type {{ maxBytes?: number }} */ opts) => {
      calls.push({ url, maxBytes: opts?.maxBytes });
      const route = routes[url];
      if (!route) throw new Error('no route (offline)');
      if (route instanceof Error) throw route;
      return route;
    },
  };
}

const URL_CAT = 'https://catalog.example.test/models.json';
const URL_SHA = 'https://catalog.example.test/models.json.sha256';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-catalog-'));
}

test('Bundled fallback: работает offline, целостность по .sha256, сеть не вызывается', () => {
  const fetcher = makeFetcher({});
  const dir = tmpDir();
  try {
    const manager = new CatalogManager({ cacheDir: dir, fetchBytesFn: fetcher.fn });
    manager.loadCache();
    const status = manager.getStatus();
    assert.equal(status.source, 'bundled');
    assert.equal(status.snapshotDate, '2026-11-27');
    assert.ok(status.modelCount > 50);
    assert.equal(status.remoteConfigured, false);
    assert.equal(fetcher.calls.length, 0, 'инициализация не обращается к сети');
    const catalog = loadBundledCatalog();
    assert.equal(catalog.sha256, sha(bundledBytes));
    assert.equal(catalog.getModelById('turbo')?.label, 'Best');
    const sonnet = catalog.getModelById('claude55sonnet');
    assert.equal(sonnet?.supportsThinking, true);
    assert.equal(sonnet?.thinkingModelId, 'claude55sonnetthinking');
    assert.equal(catalog.getModelById('pplx_asi')?.requestMode, 'ASI');
    assert.equal(catalog.getModelById('pplx_alpha')?.searchMode, 'research');
    assert.equal(catalog.config.computer_harness?.modes?.ultra?.orchestrator_model, 'pplx_asi_fable_5');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Повреждённый bundled-пакет обнаруживается (fail-closed)', () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'bundledModelsConfig.json'), bundledBytes.subarray(0, 4000));
    fs.copyFileSync(path.join(dataDir, 'bundledModelsConfig.json.sha256'), path.join(dir, 'bundledModelsConfig.json.sha256'));
    assert.throws(() => loadBundledCatalog({ dataDir: dir }), CatalogVerificationError);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Разрешение моделей без молчаливой подмены', () => {
  const catalog = loadBundledCatalog();
  const known = catalog.resolve('claude55sonnet', true);
  assert.deepEqual(
    { known: known.known, req: known.requestModelId, thinking: known.thinkingApplied },
    { known: true, req: 'claude55sonnetthinking', thinking: true }
  );
  assert.equal(catalog.resolve('claude55sonnetthinking', false).baseModelId, 'claude55sonnet');
  assert.equal(catalog.isThinkingModelId('claude55sonnetthinking'), true);

  const noThinking = catalog.resolve('turbo', true);
  assert.equal(noThinking.thinkingApplied, false);
  assert.equal(noThinking.requestModelId, 'turbo');

  const unknown = catalog.resolve('claude-9000-ultra', true);
  assert.equal(unknown.known, false);
  assert.equal(unknown.requestModelId, 'claude-9000-ultra', 'неизвестная модель не заменяется на turbo');
  assert.equal(catalog.getResolvedModelId('claude-9000-ultra', true), 'claude-9000-ultra');
  assert.equal(catalog.hasModel('claude-9000-ultra'), false);
  assert.equal(catalog.getBaseModelId('best'), 'turbo', 'явный устаревший алиас');
  assert.equal(catalog.getModelLabel('claude55sonnetthinking'), 'Claude Sonnet 5.5 Thinking');
  assert.equal(catalog.getModelLabel('unknown_x'), 'unknown_x');
});

test('P-004.1: «есть в каталоге» отделено от «доступна аккаунту»', () => {
  const catalog = loadBundledCatalog();
  const opus = /** @type {any} */ (catalog.getModelById('claude55opus'));
  const sonnet = /** @type {any} */ (catalog.getModelById('claude55sonnet'));
  const turbo = /** @type {any} */ (catalog.getModelById('turbo'));
  const asi = /** @type {any} */ (catalog.getModelById('pplx_asi'));
  const acc = (/** @type {any} */ over) => ({ id: 'a1', usable: true, plan: 'pro', blockedModelIds: [], ...over });

  const none = evaluateModelAvailability(opus, []);
  assert.equal(none.inCatalog, true);
  assert.equal(none.state, 'unavailable');
  assert.deepEqual(none.reasons, ['no_accounts']);

  assert.equal(evaluateModelAvailability(sonnet, [acc({})]).state, 'available');
  const low = evaluateModelAvailability(opus, [acc({ plan: 'pro' })]);
  assert.equal(low.state, 'unavailable');
  assert.deepEqual(low.reasons, ['plan_too_low']);
  assert.ok(low.reasonLabels[0].length > 0);
  assert.equal(evaluateModelAvailability(opus, [acc({ plan: 'pro' }), acc({ id: 'a2', plan: 'max' })]).availableOn[0], 'a2');
  assert.equal(evaluateModelAvailability(opus, [acc({ plan: 'unknown' })]).state, 'unverified');
  assert.equal(evaluateModelAvailability(turbo, [acc({ plan: 'unknown' })]).state, 'available');
  assert.equal(evaluateModelAvailability(sonnet, [acc({ blockedModelIds: ['claude55sonnet'] })]).reasons[0], 'blocked_by_account');
  assert.equal(evaluateModelAvailability(sonnet, [acc({ usable: false })]).reasons[0], 'account_unusable');
  assert.equal(evaluateModelAvailability(asi, [acc({ plan: 'max', canUseComputer: false })]).reasons[0], 'feature_unavailable');

  // Явный список моделей аккаунта приоритетнее плана; thinking-id тоже засчитывается.
  const listed = acc({ plan: 'free', availableModelIds: ['claude55opusthinking'] });
  assert.equal(evaluateModelAvailability(opus, [listed]).state, 'available');
  assert.equal(evaluateModelAvailability(sonnet, [listed]).reasons[0], 'not_in_account_models');

  const rows = listModelsWithAvailability(catalog, [acc({})]);
  assert.equal(rows.length, catalog.models.length, 'каталог не фильтруется по доступности');
  assert.ok(rows.find((r) => r.id === 'claude55opus')?.availability.state === 'unavailable');
  assert.equal(JSON.stringify(rows).includes('sessionToken'), false);
});

test('Проверка SHA-256, лимитов размера и схемы', () => {
  const remote = makeRemote();
  const ok = verifyAndParseRemoteCatalog(remote.bytes, `${remote.sha}  models.json\n`);
  assert.equal(ok.snapshotDate, '2026-12-20');
  assert.ok(ok.models.some((m) => m.id === 'synthetic_remote_model'));
  assert.equal(parseSha256Digest(JSON.stringify({ sha256: remote.sha.toUpperCase() })), remote.sha);

  assert.throws(() => verifyAndParseRemoteCatalog(remote.bytes, '0'.repeat(64)), /mismatch/);
  assert.throws(() => verifyAndParseRemoteCatalog(remote.bytes, 'not-a-digest'), /Invalid SHA-256/);
  assert.throws(() => verifyAndParseRemoteCatalog(remote.bytes, ''), /Empty SHA-256/);
  assert.throws(() => verifyAndParseRemoteCatalog(new Uint8Array(0), remote.sha), /empty/);
  assert.throws(() => verifyAndParseRemoteCatalog(remote.bytes, remote.sha, { maxBytes: 100 }), /exceeds/);
  const big = Buffer.alloc(MAX_CATALOG_BYTES + 1, 0x20);
  assert.throws(() => verifyAndParseRemoteCatalog(big, sha(big)), /exceeds/);

  const garbage = Buffer.from('{not json', 'utf8');
  assert.throws(() => verifyAndParseRemoteCatalog(garbage, sha(garbage)), /not valid JSON/);
  const empty = Buffer.from(JSON.stringify({ snapshot_date: '2026-12-20', models: {}, config: [] }));
  assert.throws(() => verifyAndParseRemoteCatalog(empty, sha(empty)), /schema/);
  const noDate = makeRemote((d) => {
    delete d.snapshot_date;
  });
  assert.throws(() => verifyAndParseRemoteCatalog(noDate.bytes, noDate.sha), /snapshot_date/);
  const hostile = makeRemote((d) => {
    d.models['__proto__'] = { label: 'x', mode: 'search' };
    d.models.evil = { label: 'y'.repeat(5000), mode: 'search' };
  });
  const parsed = verifyAndParseRemoteCatalog(hostile.bytes, hostile.sha);
  assert.ok(parsed.config.models.evil.label.length <= 512);
  assert.equal(Object.prototype.hasOwnProperty.call(parsed.config.models, '__proto__'), false);
});

test('Обновление: успешная проверка → атомарный кэш 0600 → активация; повторная загрузка из кэша', async () => {
  const dir = tmpDir();
  try {
    const remote = makeRemote();
    const fetcher = makeFetcher({ [URL_CAT]: remote.bytes, [URL_SHA]: Buffer.from(`${remote.sha}  models.json`) });
    const manager = new CatalogManager({ cacheDir: dir, catalogUrl: URL_CAT, sha256Url: URL_SHA, fetchBytesFn: fetcher.fn });
    manager.loadCache();
    const res = await manager.updateFromRemote();
    assert.equal(res.updated, true);
    assert.equal(res.usedFallback, false);
    assert.equal(res.source, 'remote-verified');
    assert.equal(manager.active.hasModel('synthetic_remote_model'), true);
    assert.equal(manager.active.snapshotDate, '2026-12-20');
    assert.equal(fetcher.calls.find((c) => c.url === URL_CAT)?.maxBytes, MAX_CATALOG_BYTES);
    assert.ok((fetcher.calls.find((c) => c.url === URL_SHA)?.maxBytes ?? 0) <= 4096);
    assert.equal((fs.statSync(manager.cacheFile).mode & 0o777).toString(8), '600');
    assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('.tmp.')), []);

    const restarted = new CatalogManager({ cacheDir: dir });
    assert.equal(restarted.loadCache().loaded, true);
    assert.equal(restarted.getStatus().source, 'remote-verified');
    assert.equal(restarted.active.hasModel('synthetic_remote_model'), true);

    const again = await manager.updateFromRemote();
    assert.equal(again.updated, false);
    assert.equal(again.reason, 'up_to_date');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Повреждённый/враждебный ответ сохраняет последний валидный кэш и активный каталог', async () => {
  const dir = tmpDir();
  try {
    const good = makeRemote();
    const goodFetcher = makeFetcher({ [URL_CAT]: good.bytes, [URL_SHA]: Buffer.from(good.sha) });
    const manager = new CatalogManager({ cacheDir: dir, catalogUrl: URL_CAT, sha256Url: URL_SHA, fetchBytesFn: goodFetcher.fn });
    manager.loadCache();
    await manager.updateFromRemote();
    const cacheBefore = fs.readFileSync(manager.cacheFile);
    const activeSha = manager.active.sha256;

    const newer = makeRemote((d) => {
      d.snapshot_date = '2026-12-23';
    });
    const cases = /** @type {Array<[string, Record<string, Uint8Array | Error>, string]>} */ ([
      ['sha mismatch', { [URL_CAT]: newer.bytes, [URL_SHA]: Buffer.from('f'.repeat(64)) }, 'sha_mismatch'],
      ['truncated body', { [URL_CAT]: newer.bytes.subarray(0, 500), [URL_SHA]: Buffer.from(newer.sha) }, 'sha_mismatch'],
      ['bad manifest', { [URL_CAT]: newer.bytes, [URL_SHA]: Buffer.from('<html>404</html>') }, 'bad_manifest'],
      ['oversize manifest', { [URL_CAT]: newer.bytes, [URL_SHA]: Buffer.alloc(8000, 0x61) }, 'too_large'],
      ['network error', { [URL_CAT]: new Error('ECONNRESET'), [URL_SHA]: Buffer.from(newer.sha) }, 'network'],
      [
        'valid sha, empty schema',
        (() => {
          const b = Buffer.from(JSON.stringify({ snapshot_date: '2026-12-25', models: {}, config: [] }));
          return { [URL_CAT]: b, [URL_SHA]: Buffer.from(sha(b)) };
        })(),
        'bad_schema',
      ],
      [
        'rollback to older snapshot',
        (() => {
          const old = makeRemote((d) => {
            d.snapshot_date = '2026-11-30';
          });
          return { [URL_CAT]: old.bytes, [URL_SHA]: Buffer.from(old.sha) };
        })(),
        'stale_snapshot',
      ],
    ]);
    for (const [name, routes, reason] of cases) {
      const attempt = new CatalogManager({ cacheDir: dir, catalogUrl: URL_CAT, sha256Url: URL_SHA, fetchBytesFn: makeFetcher(routes).fn });
      attempt.loadCache();
      const res = await attempt.updateFromRemote();
      assert.equal(res.updated, false, name);
      assert.equal(res.reason, reason, name);
      assert.equal(attempt.active.sha256, activeSha, `${name}: активный каталог не изменился`);
      assert.deepEqual(fs.readFileSync(attempt.cacheFile), cacheBefore, `${name}: кэш не затёрт`);
      assert.ok(attempt.active.models.length > 0);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Небезопасные/ненастроенные источники: сеть не вызывается', async () => {
  const dir = tmpDir();
  try {
    const fetcher = makeFetcher({});
    const unconfigured = new CatalogManager({ cacheDir: dir, fetchBytesFn: fetcher.fn });
    const r1 = await unconfigured.updateFromRemote();
    assert.equal(r1.reason, 'remote_not_configured');
    assert.equal(r1.usedFallback, true);
    for (const url of ['http://insecure.example.test/m.json', 'file:///etc/passwd', 'ftp://x/y', 'not a url']) {
      const m = new CatalogManager({ cacheDir: dir, catalogUrl: url, sha256Url: URL_SHA, fetchBytesFn: fetcher.fn });
      assert.equal((await m.updateFromRemote()).reason, 'invalid_url', url);
    }
    assert.equal(fetcher.calls.length, 0);
    // Источник каталога расширения не используется по умолчанию.
    assert.equal(unconfigured.getStatus().remoteConfigured, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Повреждённый кэш карантинится, активен bundled, затем обновление восстанавливает кэш', async () => {
  const dir = tmpDir();
  try {
    fs.writeFileSync(path.join(dir, 'models-catalog-cache.json'), '{"sha256":"abc","rawJson":"{broken');
    const remote = makeRemote();
    const manager = new CatalogManager({
      cacheDir: dir,
      catalogUrl: URL_CAT,
      sha256Url: URL_SHA,
      fetchBytesFn: makeFetcher({ [URL_CAT]: remote.bytes, [URL_SHA]: Buffer.from(remote.sha) }).fn,
    });
    const loaded = manager.loadCache();
    assert.equal(loaded.loaded, false);
    assert.equal(manager.getStatus().source, 'bundled');
    assert.ok(manager.getStatus().cacheError);
    assert.equal(fs.existsSync(path.join(dir, 'models-catalog-cache.json')), false);
    assert.ok(fs.existsSync(path.join(dir, 'quarantine')));
    assert.equal((await manager.updateFromRemote()).updated, true);
    assert.equal(new CatalogManager({ cacheDir: dir }).loadCache().loaded, true);

    // Подменённый кэш (sha не совпадает с содержимым) не активируется.
    const cache = JSON.parse(fs.readFileSync(path.join(dir, 'models-catalog-cache.json'), 'utf8'));
    cache.rawJson = cache.rawJson.replace('Synthetic Remote Model', 'Tampered Model');
    fs.writeFileSync(path.join(dir, 'models-catalog-cache.json'), JSON.stringify(cache));
    const tampered = new CatalogManager({ cacheDir: dir });
    assert.equal(tampered.loadCache().loaded, false);
    assert.equal(tampered.getStatus().source, 'bundled');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Кэш старее bundled не активируется и не удаляется', () => {
  const dir = tmpDir();
  try {
    const old = makeRemote((d) => {
      d.snapshot_date = '2026-01-01';
    });
    fs.writeFileSync(
      path.join(dir, 'models-catalog-cache.json'),
      JSON.stringify({ sha256: old.sha, rawJson: old.bytes.toString('utf8') })
    );
    const manager = new CatalogManager({ cacheDir: dir });
    assert.equal(manager.loadCache().reason, 'cache_older_than_bundled');
    assert.equal(manager.getStatus().source, 'bundled');
    assert.ok(fs.existsSync(path.join(dir, 'models-catalog-cache.json')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
