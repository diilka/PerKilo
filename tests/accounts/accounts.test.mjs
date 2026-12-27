import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { AccountMetaStore } from '@perkilo/storage';
import { InMemoryKeychainBackend, KeychainSecretStore } from '@perkilo/secrets';
import {
  AccountManager,
  FORBIDDEN_LOGIN_METHODS,
  LOGIN_METHODS,
  LoginCoordinator,
  RotationEngine,
  computeBackoffWithJitterMs,
  maskEmail,
  previewLegacyImport,
  runLegacyImport,
  toSafeAccountError,
} from '@perkilo/accounts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const accountsSrcDir = path.resolve(__dirname, '../../packages/accounts/src');

const TOKEN_A = 'synthetic-session-token-AAAAAAAAAAAAAAAA';
const TOKEN_B = 'synthetic-session-token-BBBBBBBBBBBBBBBB';
const TOKEN_C = 'synthetic-session-token-CCCCCCCCCCCCCCCC';
const CSRF = 'synthetic-csrf-token-0000000000';
const COOKIES = 'a=1; b=synthetic-cookie-value-zzzzzz';

/**
 * @param {{ backend?: any, now?: () => number, preferences?: any }} [opts]
 */
function createEnv(opts = {}) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-accounts-'));
  const backend = opts.backend ?? new InMemoryKeychainBackend();
  const secretStore = new KeychainSecretStore({ backend, namespace: 'accounts-test' });
  const metaStore = new AccountMetaStore({ baseDir });
  let clock = 1_800_000_000_000;
  const now = opts.now ?? (() => clock);
  let counter = 0;
  const manager = new AccountManager({
    metaStore,
    secretStore,
    now,
    preferences: opts.preferences,
    idGenerator: () => `acc${String(++counter).padStart(4, '0')}`,
    rotation: new RotationEngine({ now, rng: () => 0.5 }),
  });
  return {
    baseDir,
    backend,
    secretStore,
    metaStore,
    manager,
    advance: (/** @type {number} */ ms) => {
      clock += ms;
    },
    cleanup: () => fs.rmSync(baseDir, { recursive: true, force: true }),
  };
}

/** @param {string} baseDir */
function readAllFiles(baseDir) {
  /** @type {string[]} */
  const out = [];
  const walk = (/** @type {string} */ dir) => {
    for (const name of fs.readdirSync(dir)) {
      const full = path.join(dir, name);
      if (fs.statSync(full).isDirectory()) walk(full);
      else out.push(fs.readFileSync(full, 'utf8'));
    }
  };
  walk(baseDir);
  return out.join('\n');
}

test('P-003.2: добавление, дубликат и валидация; секреты только в Keychain', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    const added = await env.manager.addAccount({
      alias: 'Основной',
      sessionToken: TOKEN_A,
      csrfToken: CSRF,
      fullCookies: COOKIES,
      color: '#aabbcc',
    });
    assert.equal(added.account.alias, 'Основной');
    assert.equal(added.account.status, 'active');
    assert.equal(added.account.credentialState, 'ok');

    await assert.rejects(
      () => env.manager.addAccount({ alias: 'Копия', sessionToken: TOKEN_A }),
      { code: 'ERR_ACCOUNT_DUPLICATE' }
    );
    await assert.rejects(
      () => env.manager.addAccount({ sessionToken: 'short' }),
      { code: 'ERR_ACCOUNT_INVALID_INPUT' }
    );
    await assert.rejects(
      () => env.manager.addAccount({ sessionToken: 'has whitespace in token value' }),
      { code: 'ERR_ACCOUNT_INVALID_INPUT' }
    );
    await assert.rejects(
      () => env.manager.addAccount({ alias: 'x'.repeat(100), sessionToken: TOKEN_B }),
      { code: 'ERR_ACCOUNT_INVALID_INPUT' }
    );
    const second = await env.manager.addAccount({ sessionToken: TOKEN_B });
    assert.equal(second.account.alias, 'Account 2');

    const disk = readAllFiles(env.baseDir);
    for (const secret of [TOKEN_A, TOKEN_B, CSRF, COOKIES]) {
      assert.equal(disk.includes(secret), false, 'секрет не должен попадать на диск вне Keychain');
    }
    const publicJson = JSON.stringify(env.manager.getSnapshot());
    for (const secret of [TOKEN_A, TOKEN_B, CSRF, COOKIES]) {
      assert.equal(publicJson.includes(secret), false, 'секрет не должен попадать в DTO для renderer');
    }
    assert.equal(env.manager.listAccounts().length, 2);
  } finally {
    env.cleanup();
  }
});

test('Параллельные добавления сериализуются без потери данных', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    const tokens = Array.from({ length: 6 }, (_, i) => `parallel-session-token-${String(i).repeat(12)}`);
    await Promise.all(tokens.map((t, i) => env.manager.addAccount({ alias: `P${i}`, sessionToken: t })));
    assert.equal(env.manager.listAccounts().length, 6);
    assert.equal(env.metaStore.load().accounts.length, 6);
    assert.equal(new Set(env.manager.listAccounts().map((a) => a.id)).size, 6);
  } finally {
    env.cleanup();
  }
});

test('Перезапуск: метаданные и секреты восстанавливаются; сессия отдаётся одноразовой арендой', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    await env.manager.addAccount({ alias: 'A', sessionToken: TOKEN_A, csrfToken: CSRF, fullCookies: COOKIES });
    const second = new AccountManager({
      metaStore: new AccountMetaStore({ baseDir: env.baseDir }),
      secretStore: env.secretStore,
    });
    await second.initialize();
    assert.equal(second.listAccounts().length, 1);
    const begun = await second.beginRequest({ requestId: 'r1' });
    assert.equal(begun.ok, true);
    if (!begun.ok) return;
    const seen = await begun.withCredentials((secret) => ({ ...(/** @type {any} */ (secret)) }));
    assert.equal(seen.sessionToken, TOKEN_A);
    assert.equal(seen.csrfToken, CSRF);
    // Повторное использование и после завершения недоступно.
    await second.finishRequest('r1', { kind: 'success' });
    await assert.rejects(() => begun.withCredentials(() => 1), { code: 'ERR_ACCOUNT_CREDENTIALS_UNAVAILABLE' });
  } finally {
    env.cleanup();
  }
});

test('Toggle и подтверждённое удаление', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    const { account } = await env.manager.addAccount({ alias: 'A', sessionToken: TOKEN_A });
    const off = await env.manager.toggleAccount(account.id);
    assert.equal(off.account.status, 'disabled');
    const on = await env.manager.toggleAccount(account.id);
    assert.equal(on.account.status, 'active');

    await assert.rejects(
      () => env.manager.removeAccount(account.id),
      { code: 'ERR_CONFIRMATION_REQUIRED' }
    );
    await assert.rejects(
      () => env.manager.removeAccount(account.id, /** @type {any} */ ({ confirmed: 'yes' })),
      { code: 'ERR_CONFIRMATION_REQUIRED' }
    );
    assert.equal(env.manager.listAccounts().length, 1);
    assert.ok(await env.secretStore.getAccountCredentialsLease(account.id));

    await env.manager.removeAccount(account.id, { confirmed: true });
    assert.equal(env.manager.listAccounts().length, 0);
    assert.equal(await env.secretStore.getAccountCredentialsLease(account.id), null);
    assert.equal(env.metaStore.load().accounts.length, 0);
    await assert.rejects(
      () => env.manager.toggleAccount('nope'),
      { code: 'ERR_ACCOUNT_NOT_FOUND' }
    );
  } finally {
    env.cleanup();
  }
});

test('Ротация: round-robin, least-used, failover-only и закреплённый аккаунт без молчаливой замены', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    const a = (await env.manager.addAccount({ alias: 'A', sessionToken: TOKEN_A })).account;
    const b = (await env.manager.addAccount({ alias: 'B', sessionToken: TOKEN_B })).account;
    const c = (await env.manager.addAccount({ alias: 'C', sessionToken: TOKEN_C })).account;

    /** @param {string} id */
    const pick = async (id) => {
      const res = await env.manager.beginRequest({ requestId: id });
      assert.equal(res.ok, true);
      await env.manager.finishRequest(id, { kind: 'success' });
      return res.ok ? res.account.id : null;
    };
    env.manager.setRotationStrategy('round-robin');
    const order = [await pick('r1'), await pick('r2'), await pick('r3'), await pick('r4')];
    assert.deepEqual(new Set(order.slice(0, 3)), new Set([a.id, b.id, c.id]));
    assert.equal(order[0], order[3]);

    env.manager.setRotationStrategy('failover-only');
    const first = await pick('f1');
    assert.equal(first, await pick('f2'));

    env.manager.setRotationStrategy('least-used');
    const least = await pick('l1');
    assert.ok(least);
    const counts = Object.fromEntries(env.manager.listAccounts().map((x) => [x.id, x.queriesToday]));
    assert.ok(counts[least] >= 1);

    // Закрепление: недоступный закреплённый аккаунт не заменяется молча.
    await env.manager.setPreferredAccount(b.id);
    assert.equal(await pick('p1'), b.id);
    assert.equal((await env.manager.beginRequest({ requestId: 'p2' })).ok, true);
    await env.manager.finishRequest('p2', { kind: 'rate_limited' });
    const blocked = await env.manager.beginRequest({ requestId: 'p3' });
    assert.equal(blocked.ok, false, 'закреплённый аккаунт на cooldown не заменяется молча другим');
    assert.equal(blocked.ok === false && blocked.reason, 'preferred_unavailable');
    await env.manager.toggleAccount(b.id);
    assert.equal(env.manager.getSnapshot().preferredAccountId, null, 'отключение сбрасывает закрепление');
    assert.throws(() => env.manager.setRotationStrategy('random'), /Unknown rotation strategy/);
  } finally {
    env.cleanup();
  }
});

test('Квоты/RPM: окно 60с, ожидание слота, cooldown 429 с backoff и дневной сброс', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    await env.manager.addAccount({ alias: 'A', sessionToken: TOKEN_A });
    env.manager.setMaxRequestsPerMinute(2);
    assert.equal(env.manager.getSnapshot().rotation.maxRequestsPerMinute, 2);

    assert.equal((await env.manager.beginRequest({ requestId: 'q1' })).ok, true);
    assert.equal((await env.manager.beginRequest({ requestId: 'q2' })).ok, true);
    const third = await env.manager.beginRequest({ requestId: 'q3' });
    assert.equal(third.ok, false);
    assert.equal(third.ok === false && third.reason, 'rate_limited');
    assert.ok(third.ok === false && third.retryAfterMs > 0 && third.retryAfterMs <= 61_000);
    env.advance(61_000);
    assert.equal((await env.manager.beginRequest({ requestId: 'q4' })).ok, true);
    for (const id of ['q1', 'q2', 'q4']) await env.manager.finishRequest(id, { kind: 'success' });

    env.manager.setMaxRequestsPerMinute(50);
    assert.equal((await env.manager.beginRequest({ requestId: 'rl' })).ok, true);
    await env.manager.finishRequest('rl', { kind: 'rate_limited' });
    let view = env.manager.listAccounts()[0];
    assert.equal(view.status, 'rate_limited');
    assert.ok(view.cooldownUntil);
    const none = await env.manager.beginRequest({ requestId: 'after-429' });
    assert.equal(none.ok, false, 'на cooldown запросы не отправляются');
    env.advance(310_000);
    assert.equal((await env.manager.beginRequest({ requestId: 'after-cooldown' })).ok, true);
    await env.manager.finishRequest('after-cooldown', { kind: 'success' });
    view = env.manager.listAccounts()[0];
    assert.equal(view.status, 'active');

    for (let i = 0; i < 3; i += 1) {
      assert.equal((await env.manager.beginRequest({ requestId: `e${i}` })).ok, true);
      await env.manager.finishRequest(`e${i}`, { kind: 'error' });
    }
    assert.equal(env.manager.listAccounts()[0].status, 'error');
    await env.manager.resetDailyCounts();
    assert.equal(env.manager.listAccounts()[0].queriesToday, 0);

    const lows = [0, 0.999].map((rng) => computeBackoffWithJitterMs(3, { baseMs: 1000, maxMs: 30_000, rng: () => rng }));
    assert.ok(lows[0] >= 4000 && lows[1] <= 8000);
    assert.equal(maskEmail('user@domain.com'), 'u***@d***.com');
  } finally {
    env.cleanup();
  }
});

test('Фильтрация по плану/квотам и пометка модели недоступной (наличие в каталоге ≠ доступность)', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    const free = (await env.manager.addAccount({ alias: 'Free', sessionToken: TOKEN_A })).account;
    const max = (await env.manager.addAccount({ alias: 'Max', sessionToken: TOKEN_B })).account;
    await env.manager.setCapabilities(free.id, { capabilities: { plan: 'free', email: 'secret.user@example.com' } });
    await env.manager.setCapabilities(max.id, { capabilities: { plan: 'max', canUseComputer: true } });
    const requirement = { modelId: 'pplx_asi', featureMode: 'asi', quotaBucket: /** @type {const} */ ('computer'), requiredPlan: /** @type {const} */ ('max') };
    for (let i = 0; i < 3; i += 1) {
      const res = await env.manager.beginRequest({ requestId: `c${i}`, requirement });
      assert.equal(res.ok && res.account.id, max.id);
      await env.manager.finishRequest(`c${i}`, { kind: 'success' });
    }
    const view = env.manager.listAccounts().find((a) => a.id === free.id);
    assert.equal(view?.emailMasked, 's***@e***.com');
    assert.equal(JSON.stringify(env.manager.getSnapshot()).includes('secret.user@example.com'), false);

    const ok = await env.manager.beginRequest({ requestId: 'm1', requirement: { ...requirement, modelId: 'claude55opus', featureMode: 'search', quotaBucket: 'pro_search', requiredPlan: 'pro' } });
    assert.equal(ok.ok, true);
    await env.manager.finishRequest('m1', { kind: 'error', modelId: 'claude55opus', modelUnavailable: true });
    const inputs = env.manager.getAvailabilityInputs();
    assert.ok(inputs.some((i) => i.blockedModelIds.includes('claude55opus')));
  } finally {
    env.cleanup();
  }
});

test('Удаление/отключение при активном запросе: отзыв без авто-replay и без утечки секрета', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    const a = (await env.manager.addAccount({ alias: 'A', sessionToken: TOKEN_A })).account;
    await env.manager.addAccount({ alias: 'B', sessionToken: TOKEN_B });
    await env.manager.setPreferredAccount(a.id);
    /** @type {any[]} */
    const revoked = [];
    env.manager.on('request-revoked', (e) => revoked.push(e));

    const begun = await env.manager.beginRequest({ requestId: 'live-1' });
    assert.equal(begun.ok && begun.account.id, a.id);
    assert.ok(env.manager.suggestFailover('live-1'), 'до отзыва замена может быть предложена');

    await env.manager.removeAccount(a.id, { confirmed: true });
    assert.equal(revoked.length, 1);
    assert.deepEqual(
      { requestId: revoked[0].requestId, reason: revoked[0].reason },
      { requestId: 'live-1', reason: 'account_removed' }
    );
    if (!begun.ok) return;
    await assert.rejects(() => begun.withCredentials(() => 'x'), { code: 'ERR_ACCOUNT_CREDENTIALS_UNAVAILABLE' });
    assert.equal(env.manager.suggestFailover('live-1'), null, 'для отозванного запроса замена не предлагается');
    assert.deepEqual(env.manager.getRequestStatus('live-1'), { revoked: true, reason: 'account_removed' });
    const finished = await env.manager.finishRequest('live-1', { kind: 'success' });
    assert.equal(finished.applied, false);
    assert.equal(finished.revoked, true);
    assert.equal(env.manager.getRequestStatus('live-1'), null);
    // Запрос не был повторён на втором аккаунте: у B нет ни одного использования.
    assert.equal(env.manager.listAccounts()[0].queriesToday, 0);
    assert.equal(env.manager.getSnapshot().preferredAccountId, null);

    // Отключение аккаунта также отзывает активный запрос.
    const bId = env.manager.listAccounts()[0].id;
    const second = await env.manager.beginRequest({ requestId: 'live-2' });
    assert.equal(second.ok, true);
    await env.manager.toggleAccount(bId);
    assert.equal(revoked.length, 2);
    assert.equal(revoked[1].reason, 'account_disabled');
  } finally {
    env.cleanup();
  }
});

test('Keychain locked/unavailable: fail-closed, метаданные не теряются, plaintext-fallback отсутствует', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    await env.manager.addAccount({ alias: 'A', sessionToken: TOKEN_A });
    const metaBefore = fs.readFileSync(env.metaStore.filePath, 'utf8');

    env.backend.setState('locked');
    const locked = new AccountManager({ metaStore: new AccountMetaStore({ baseDir: env.baseDir }), secretStore: env.secretStore });
    await locked.initialize();
    assert.equal(locked.listAccounts().length, 1, 'аккаунт не удалён из-за locked Keychain');
    assert.equal(locked.listAccounts()[0].credentialState, 'keychain_locked');
    assert.equal(locked.getSnapshot().keychain.state, 'locked');
    const res = await locked.beginRequest({ requestId: 'x' });
    assert.equal(res.ok, false, 'аккаунт без доступных секретов не выбирается');
    await assert.rejects(
      () => locked.addAccount({ sessionToken: TOKEN_B }),
      { code: 'ERR_KEYCHAIN_LOCKED' }
    );
    await assert.rejects(
      () => locked.removeAccount(locked.listAccounts()[0].id, { confirmed: true }),
      { code: 'ERR_KEYCHAIN_LOCKED' }
    );
    assert.equal(locked.listAccounts().length, 1, 'сбой Keychain при удалении не оставляет рассинхрон');
    assert.equal(fs.readFileSync(env.metaStore.filePath, 'utf8'), metaBefore);
    assert.equal(readAllFiles(env.baseDir).includes(TOKEN_B), false);

    const payload = toSafeAccountError(Object.assign(new Error(`Bearer ${TOKEN_A} failed`), { code: 'ERR_KEYCHAIN_LOCKED' }), 'req-1');
    assert.equal(payload.code, 'ERR_KEYCHAIN_LOCKED');
    assert.equal(JSON.stringify(payload).includes(TOKEN_A), false);

    env.backend.setState('unavailable');
    const unavailable = new AccountManager({ metaStore: new AccountMetaStore({ baseDir: env.baseDir }), secretStore: env.secretStore });
    await unavailable.initialize();
    assert.equal(unavailable.listAccounts()[0].credentialState, 'keychain_unavailable');

    env.backend.setState('available');
    const back = new AccountManager({ metaStore: new AccountMetaStore({ baseDir: env.baseDir }), secretStore: env.secretStore });
    await back.initialize();
    assert.equal(back.listAccounts()[0].credentialState, 'ok');
  } finally {
    env.cleanup();
  }
});

test('Откат: сбой записи метаданных удаляет только что сохранённый секрет', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    const original = env.metaStore.save.bind(env.metaStore);
    env.metaStore.save = () => {
      throw new Error('disk full');
    };
    await assert.rejects(() => env.manager.addAccount({ sessionToken: TOKEN_A }), /disk full/);
    assert.equal(env.manager.listAccounts().length, 0);
    assert.equal(await env.secretStore.getAccountCredentialsLease('acc0001'), null);
    env.metaStore.save = original;
    assert.equal((await env.manager.addAccount({ sessionToken: TOKEN_A })).account.status, 'active');
  } finally {
    env.cleanup();
  }
});

test('P-002.1: разрешены только manual_entry и isolated_session; профили браузеров не читаются', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    /** @type {any[]} */
    const calls = [];
    const port = {
      run: async (/** @type {any} */ opts) => {
        calls.push(opts);
        return { sessionToken: TOKEN_B, csrfToken: CSRF };
      },
    };
    const coordinator = new LoginCoordinator({ accountManager: env.manager, isolatedLoginPort: port });
    const methods = coordinator.listMethods();
    assert.deepEqual(methods.allowed.map((m) => m.id), [LOGIN_METHODS.MANUAL_ENTRY, LOGIN_METHODS.ISOLATED_SESSION]);
    assert.equal(methods.liveGate.status, 'not_checked');
    assert.ok(methods.forbidden.includes('browser_profile_cookies'));

    for (const method of [...FORBIDDEN_LOGIN_METHODS, 'chrome_profile', 'cookies_from_browser', '']) {
      await assert.rejects(
        () => coordinator.login({ method, alias: 'X', credentials: { sessionToken: TOKEN_A } }),
        { code: 'ERR_LOGIN_METHOD_FORBIDDEN' }
      );
    }
    assert.equal(env.manager.listAccounts().length, 0);
    assert.equal(calls.length, 0);

    const manual = await coordinator.login({ method: 'manual_entry', alias: 'Ручной', credentials: { sessionToken: TOKEN_A } });
    assert.equal(manual.account.alias, 'Ручной');
    const isolated = await coordinator.login({ method: 'isolated_session', alias: 'Окно' });
    assert.equal(calls.length, 1);
    assert.equal(isolated.account.alias, 'Окно');

    // Повторный вход обновляет сессию существующего аккаунта.
    const relogin = await coordinator.login({
      method: 'manual_entry',
      accountId: manual.account.id,
      credentials: { sessionToken: TOKEN_C },
    });
    assert.equal(relogin.account.id, manual.account.id);
    const lease = await env.secretStore.getAccountCredentialsLease(manual.account.id);
    assert.equal(await lease?.use((s) => /** @type {any} */ (s).sessionToken), TOKEN_C);

    const cancelling = new LoginCoordinator({ accountManager: env.manager, isolatedLoginPort: { run: async () => ({ cancelled: true }) } });
    await assert.rejects(
      () => cancelling.login({ method: 'isolated_session' }),
      { code: 'ERR_LOGIN_CANCELLED' }
    );
    const noPort = new LoginCoordinator({ accountManager: env.manager });
    await assert.rejects(() => noPort.login({ method: 'isolated_session' }), { code: 'ERR_LOGIN_METHOD_FORBIDDEN' });

    // Статический страж: исходники пакета не обращаются к профилям браузеров и их хранилищам.
    const forbiddenPatterns = [
      /Application Support\/(Google|Chromium|BraveSoftware|Firefox|Microsoft Edge)/i,
      /Library\/Cookies/i,
      /Cookies\.binarycookies/i,
      /Login Data/,
      /Chrome Safe Storage/i,
      /puppeteer/i,
      /sql\.js|sqlite/i,
      /safeStorage/,
    ];
    for (const name of fs.readdirSync(accountsSrcDir)) {
      const code = fs.readFileSync(path.join(accountsSrcDir, name), 'utf8')
        .split('\n')
        .filter((line) => !line.trim().startsWith('*') && !line.trim().startsWith('//') && !line.trim().startsWith('/*'))
        .join('\n');
      for (const pattern of forbiddenPatterns) {
        assert.equal(pattern.test(code), false, `${name} содержит запрещённый путь доступа: ${pattern}`);
      }
    }
  } finally {
    env.cleanup();
  }
});

/**
 * @param {string} dir
 * @param {Record<string, unknown>} doc
 */
function writeExport(dir, doc) {
  const file = path.join(dir, 'legacy-export.json');
  fs.writeFileSync(file, JSON.stringify(doc, null, 2));
  return file;
}

test('P-020.1: контролируемая миграция на синтетическом профиле (preview, подтверждение, дубликаты, частичный сбой)', async () => {
  const env = createEnv();
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-legacy-'));
  try {
    await env.manager.initialize();
    await env.manager.addAccount({ alias: 'Уже есть', sessionToken: TOKEN_C });
    const file = writeExport(srcDir, {
      formatVersion: 1,
      rotationStrategy: 'least-used',
      accounts: [
        { meta: { id: 'legacy01', alias: 'Старый 1', queriestoday: 5, queriesTotalLifetime: 100 }, sessionToken: TOKEN_A, csrfToken: CSRF },
        { meta: { id: 'legacy02', alias: 'Старый 2' }, sessionToken: TOKEN_B, fullCookies: COOKIES },
        { meta: { id: 'legacy03', alias: 'Дубликат' }, sessionToken: TOKEN_C },
        { meta: { id: 'legacy04', alias: 'Битый' }, sessionToken: 'x' },
        { meta: { alias: 'Без id' }, sessionToken: 'synthetic-session-token-DDDDDDDDDDDDDDDD' },
      ],
    });
    const hashBefore = createHash('sha256').update(fs.readFileSync(file)).digest('hex');

    const preview = await previewLegacyImport({ sourcePath: file, accountManager: env.manager });
    assert.equal(preview.newCount, 2);
    assert.equal(preview.duplicateCount, 1);
    assert.equal(preview.invalidCount, 2);
    assert.equal(preview.sha256, hashBefore);
    assert.equal(JSON.stringify(preview).includes(TOKEN_A), false, 'preview не содержит секретов');
    assert.equal(env.manager.listAccounts().length, 1, 'preview ничего не записывает');

    await assert.rejects(
      () => runLegacyImport({ sourcePath: file, accountManager: env.manager }),
      { code: 'ERR_CONFIRMATION_REQUIRED' }
    );
    await assert.rejects(
      () => runLegacyImport({ sourcePath: file, confirmed: true, expectedSha256: '0'.repeat(64), accountManager: env.manager }),
      { code: 'ERR_IMPORT_FAILED' }
    );
    assert.equal(env.manager.listAccounts().length, 1);

    const result = await runLegacyImport({ sourcePath: file, confirmed: true, expectedSha256: preview.sha256, accountManager: env.manager });
    assert.equal(result.status, 'imported');
    assert.equal(result.imported, 2);
    assert.equal(result.duplicates, 1);
    assert.equal(result.invalid, 2);
    assert.equal(result.failed, 0);
    assert.equal(result.rotationApplied, true);
    assert.equal(env.manager.getSnapshot().rotation.strategy, 'least-used');
    const imported = env.manager.listAccounts().find((a) => a.id === 'legacy01');
    assert.equal(imported?.alias, 'Старый 1');
    assert.equal(imported?.queriesToday, 5);
    assert.equal(imported?.status, 'active');

    // Источник сохранён побайтно, повторный импорт идемпотентен.
    assert.equal(createHash('sha256').update(fs.readFileSync(file)).digest('hex'), hashBefore);
    const again = await runLegacyImport({ sourcePath: file, confirmed: true, accountManager: env.manager });
    assert.equal(again.imported, 0);
    assert.equal(again.status, 'nothing-to-import');
    assert.equal(readAllFiles(env.baseDir).includes(TOKEN_A), false);

    // Явная настройка пользователя не перезаписывается мигрируемой стратегией.
    env.manager.setRotationStrategy('failover-only');
    const rerun = await runLegacyImport({ sourcePath: file, confirmed: true, accountManager: env.manager });
    assert.equal(rerun.rotationApplied, false);
    assert.equal(env.manager.getSnapshot().rotation.strategy, 'failover-only');
  } finally {
    env.cleanup();
    fs.rmSync(srcDir, { recursive: true, force: true });
  }
});

test('P-020.1: частичный сбой Keychain не прерывает импорт остальных; небезопасные источники отклоняются', async () => {
  const inner = new InMemoryKeychainBackend();
  let failFor = '';
  const flaky = {
    setSecret: async (/** @type {string} */ service, /** @type {string} */ account, /** @type {Buffer} */ buf) => {
      if (failFor && account.endsWith(failFor)) throw new Error('simulated keychain write failure');
      return inner.setSecret(service, account, buf);
    },
    getSecret: (/** @type {string} */ s, /** @type {string} */ a) => inner.getSecret(s, a),
    deleteSecret: (/** @type {string} */ s, /** @type {string} */ a) => inner.deleteSecret(s, a),
    setState: (/** @type {any} */ s) => inner.setState(s),
  };
  const env = createEnv({ backend: flaky });
  const srcDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-legacy-'));
  try {
    await env.manager.initialize();
    failFor = 'legacy02';
    const file = writeExport(srcDir, {
      formatVersion: 1,
      accounts: [
        { meta: { id: 'legacy01', alias: 'ok-1' }, sessionToken: TOKEN_A },
        { meta: { id: 'legacy02', alias: 'fail' }, sessionToken: TOKEN_B },
        { meta: { id: 'legacy03', alias: 'ok-2' }, sessionToken: TOKEN_C },
      ],
    });
    const result = await runLegacyImport({ sourcePath: file, confirmed: true, accountManager: env.manager });
    assert.equal(result.imported, 2);
    assert.equal(result.failed, 1);
    assert.deepEqual(env.manager.listAccounts().map((a) => a.id).sort(), ['legacy01', 'legacy03']);
    assert.equal(env.metaStore.load().accounts.length, 2);

    const link = path.join(srcDir, 'link.json');
    fs.symlinkSync(file, link);
    await assert.rejects(() => previewLegacyImport({ sourcePath: link, accountManager: env.manager }), { code: 'ERR_IMPORT_FAILED' });
    const wrong = writeExport(srcDir, { formatVersion: 99, accounts: [] });
    await assert.rejects(() => previewLegacyImport({ sourcePath: wrong, accountManager: env.manager }), { code: 'ERR_IMPORT_FAILED' });
    await assert.rejects(() => previewLegacyImport({ sourcePath: path.join(srcDir, 'missing.json'), accountManager: env.manager }), { code: 'ERR_IMPORT_FAILED' });
    await assert.rejects(() => previewLegacyImport({ sourcePath: '/Users/someone/Library/Application Support/Google/Chrome/Default/Cookies', accountManager: env.manager }), { code: 'ERR_IMPORT_FAILED' });
    fs.writeFileSync(path.join(srcDir, 'big.json'), 'x'.repeat(5 * 1024 * 1024 + 1));
    await assert.rejects(() => previewLegacyImport({ sourcePath: path.join(srcDir, 'big.json'), accountManager: env.manager }), { code: 'ERR_IMPORT_FAILED' });
  } finally {
    env.cleanup();
    fs.rmSync(srcDir, { recursive: true, force: true });
  }
});

test('События изменения: безопасный снимок без секретов при каждом изменении', async () => {
  const env = createEnv();
  try {
    await env.manager.initialize();
    /** @type {string[]} */
    const payloads = [];
    env.manager.on('changed', (snapshot) => payloads.push(JSON.stringify(snapshot)));
    const { account } = await env.manager.addAccount({ alias: 'A', sessionToken: TOKEN_A, csrfToken: CSRF, fullCookies: COOKIES });
    await env.manager.toggleAccount(account.id);
    await env.manager.removeAccount(account.id, { confirmed: true });
    assert.equal(payloads.length, 3);
    for (const payload of payloads) {
      for (const secret of [TOKEN_A, CSRF, COOKIES]) assert.equal(payload.includes(secret), false);
    }
  } finally {
    env.cleanup();
  }
});
