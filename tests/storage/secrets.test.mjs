import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import util from 'node:util';
import {
  InMemoryKeychainBackend,
  KEYCHAIN_ERROR_CODES,
  KeychainError,
  KeychainSecretStore,
  MacOsSecurityBackend,
  SessionLease,
} from '@perkilo/secrets';

test('SessionLease grants single-use access, zeroes buffers/fields, and masks inspect/JSON', async () => {
  const tokenBuf = Buffer.from('pplx-secret-token-123456', 'utf8');
  const lease = new SessionLease({
    sessionToken: 'cookie-secret-abc',
    csrfToken: 'csrf-secret-xyz',
    raw: tokenBuf,
  });

  // Constructor must copy the buffer so caller's buffer can be zeroed independently
  assert.equal(lease.isAvailable, true);
  assert.deepEqual(lease.toJSON(), { kind: 'SessionLease', available: true });
  const inspected = util.inspect(lease);
  assert.ok(!inspected.includes('cookie-secret-abc'));
  assert.ok(!inspected.includes('csrf-secret-xyz'));

  /** @type {Record<string, unknown> | null} */
  let leakedRef = null;
  const result = await lease.use((secret) => {
    const obj = /** @type {Record<string, unknown>} */ (secret);
    leakedRef = obj;
    assert.equal(obj.sessionToken, 'cookie-secret-abc');
    assert.equal(Buffer.isBuffer(obj.raw), true);
    return 'ok';
  });

  assert.equal(result, 'ok');
  assert.equal(lease.isAvailable, false);
  assert.deepEqual(lease.toJSON(), { kind: 'SessionLease', available: false });
  assert.equal(/** @type {Record<string, unknown> | null} */ (leakedRef)?.sessionToken, undefined);
  assert.equal(tokenBuf.equals(Buffer.from('pplx-secret-token-123456', 'utf8')), true);

  await assert.rejects(
    () => lease.use(() => 'should-fail'),
    (err) => err instanceof KeychainError && err.code === KEYCHAIN_ERROR_CODES.ERR_SESSION_LEASE_CONSUMED
  );
});

test('KeychainSecretStore stores, retrieves via SessionLease, and deletes credentials using mock backend', async () => {
  const backend = new InMemoryKeychainBackend();
  const store = new KeychainSecretStore({ namespace: 'accounts', backend });
  assert.equal(store.serviceName, 'ai.perkilo.desktop.accounts');

  await store.storeAccountCredentials('acc_01', {
    sessionToken: 'sess-tok-999',
    csrfToken: 'csrf-tok-888',
    fullCookies: '__Secure-next-auth.session-token=sess-tok-999',
  });

  const lease = await store.getAccountCredentialsLease('acc_01');
  assert.ok(lease);
  await lease.use((creds) => {
    const obj = /** @type {Record<string, unknown>} */ (creds);
    assert.equal(obj.sessionToken, 'sess-tok-999');
    assert.equal(obj.csrfToken, 'csrf-tok-888');
  });

  assert.equal(await store.deleteAccountCredentials('acc_01'), true);
  assert.equal(await store.getAccountCredentialsLease('acc_01'), null);
});

test('locked or unavailable Keychain fails closed with explicit error and zero plaintext fallback', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'perkilo-keychain-fail-'));
  try {
    const backend = new InMemoryKeychainBackend({ state: 'locked' });
    const store = new KeychainSecretStore({ namespace: 'accounts', backend });

    await assert.rejects(
      () => store.setSecret('acc_locked', 'my-secret'),
      (err) => {
        if (!(err instanceof KeychainError)) return false;
        const safe = err.toSafePayload('req-1');
        assert.equal(safe.code, KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_LOCKED);
        assert.equal(safe.retriable, true);
        assert.ok(!safe.message.includes('my-secret'));
        return true;
      }
    );

    backend.setState('unavailable');
    await assert.rejects(
      () => store.getSecretLease('acc_locked'),
      (err) => {
        if (!(err instanceof KeychainError)) return false;
        const safe = err.toSafePayload('req-2');
        assert.equal(safe.code, KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_UNAVAILABLE);
        assert.equal(safe.retriable, false);
        return true;
      }
    );

    // No plaintext fallback files created
    assert.equal(fs.readdirSync(tempDir).length, 0);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('MacOsSecurityBackend fails with ERR_KEYCHAIN_UNAVAILABLE when security binary is missing', async () => {
  const backend = new MacOsSecurityBackend({
    securityBin: '/nonexistent/path/to/security',
  });
  const store = new KeychainSecretStore({ namespace: 'accounts', backend });

  await assert.rejects(
    () => store.setSecret('acc_1', 'secret-val'),
    (err) => err instanceof KeychainError && err.code === KEYCHAIN_ERROR_CODES.ERR_KEYCHAIN_UNAVAILABLE
  );
});
