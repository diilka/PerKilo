import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import test from 'node:test';
import {
  loadProjectSyncState,
  PROJECT_SPACE_ERROR_CODES,
  ProjectSpaceError,
  ProjectSpaceService,
} from '@perkilo/project-space';
import { containsSecretLeak } from '@perkilo/protocol';
import { SessionLease } from '@perkilo/secrets';

/**
 * @param {string} prefix
 */
function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/**
 * @param {string} root
 * @param {string} rel
 * @param {string} content
 */
function writeWorkspaceFile(root, rel, content) {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

const proAccount = {
  id: 'acc-pro-1',
  alias: 'Pro User',
  status: 'active',
  capabilities: { plan: 'pro' },
};

const secondProAccount = {
  id: 'acc-pro-2',
  alias: 'Second Pro User',
  status: 'active',
  capabilities: { plan: 'max' },
};

function makeCredentialLeaseFn(token = 'pplx-secret-session-token-123456') {
  /** @param {(secret: Record<string, unknown> | Buffer) => Promise<any>} consumer */
  return async (consumer) => {
    const lease = new SessionLease({
      sessionToken: token,
      csrfToken: 'csrf-secret-value-123456',
    });
    return lease.use(consumer);
  };
}

/**
 * @param {{
 *   collections?: Array<Record<string, unknown>>,
 *   createdUuid?: string,
 *   failS3OnCall?: number,
 *   onRequest?: (req: import('../../packages/project-space/src/project-client.mjs').ProjectHttpRequest, callIndex: number) => Promise<import('../../packages/project-space/src/project-client.mjs').ProjectHttpResponse | undefined>,
 * }} [options]
 */
function createMockPerplexityHttp(options = {}) {
  /** @type {Array<{ method: string, url: string, headers: Record<string, string> }>} */
  const calls = [];
  const collections = options.collections || [];
  let uploadCounter = 0;

  /** @param {import('../../packages/project-space/src/project-client.mjs').ProjectHttpRequest} req */
  const httpFn = async (req) => {
    calls.push({ method: req.method, url: req.url, headers: { ...req.headers } });

    if (options.onRequest) {
      const override = await options.onRequest(req, calls.length);
      if (override) return override;
    }

    if (req.url.includes('/rest/collections/list_user_collections')) {
      return { status: 200, body: JSON.stringify(collections) };
    }
    if (req.url.includes('/rest/collections/create_collection')) {
      const payload = JSON.parse(String(req.body || '{}'));
      const created = {
        uuid: options.createdUuid || 'space-uuid-001',
        slug: 'perplexicode-demo',
        title: payload.title,
        description: payload.description,
      };
      collections.push(created);
      return { status: 200, body: JSON.stringify(created) };
    }
    if (req.url.includes('/rest/uploads/batch_create_upload_urls')) {
      const payload = JSON.parse(String(req.body || '{}'));
      /** @type {Record<string, unknown>} */
      const results = {};
      for (const [clientId, meta] of Object.entries(payload.files || {})) {
        uploadCounter += 1;
        results[clientId] = {
          s3_bucket_url: `https://s3.mock.local/upload/${uploadCounter}`,
          s3_object_url: `https://s3.mock.local/files/${meta.filename}`,
          file_uuid: `file-uuid-${uploadCounter}`,
          fields: { key: `uploads/${meta.filename}` },
        };
      }
      return { status: 200, body: JSON.stringify({ results }) };
    }
    if (req.url.startsWith('https://s3.mock.local/upload/')) {
      if (options.failS3OnCall && uploadCounter >= options.failS3OnCall) {
        return { status: 500, body: 'S3 simulated failure' };
      }
      return { status: 204, body: '' };
    }
    if (req.url.includes('/rest/sse/attachment_processing/subscribe')) {
      return { status: 200, body: 'data: {"status":"done"}\n\n' };
    }
    return { status: 404, body: 'Not found' };
  };

  return { httpFn, calls, collections };
}

test('project-space lifecycle: disabled mode blocks sync even with forceResync=true', async (t) => {
  const workspace = makeTempDir('perkilo-ps-disabled-');
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  writeWorkspaceFile(workspace, 'src/a.ts', 'export const a = 1;\n');

  const { httpFn, calls } = createMockPerplexityHttp();
  const service = new ProjectSpaceService({ workspaceRoot: workspace, enabled: false, httpFn });

  await assert.rejects(
    () =>
      service.syncNow({
        account: proAccount,
        withCredentials: makeCredentialLeaseFn(),
        forceResync: true,
        consent: { granted: true },
      }),
    (err) => err instanceof ProjectSpaceError && err.code === PROJECT_SPACE_ERROR_CODES.ERR_PROJECT_DISABLED
  );
  assert.equal(calls.length, 0);
});

test('project-space lifecycle: consent refusal blocks upload with zero network calls even with forceResync=true', async (t) => {
  const workspace = makeTempDir('perkilo-ps-consent-');
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  writeWorkspaceFile(workspace, 'src/a.ts', 'export const a = 1;\n');

  const { httpFn, calls } = createMockPerplexityHttp();
  const service = new ProjectSpaceService({ workspaceRoot: workspace, enabled: true, httpFn });

  await assert.rejects(
    () =>
      service.syncNow({
        account: proAccount,
        withCredentials: makeCredentialLeaseFn(),
        forceResync: true,
      }),
    (err) => err instanceof ProjectSpaceError && err.code === PROJECT_SPACE_ERROR_CODES.ERR_CONSENT_REQUIRED
  );

  await assert.rejects(
    () =>
      service.syncNow({
        account: proAccount,
        withCredentials: makeCredentialLeaseFn(),
        forceResync: true,
        onRequestConsent: async (preview) => {
          assert.equal(preview.experimental, true);
          assert.equal(preview.toUpload.length, 1);
          return { granted: false, planHash: preview.planHash };
        },
      }),
    (err) => err instanceof ProjectSpaceError && err.code === PROJECT_SPACE_ERROR_CODES.ERR_CONSENT_DENIED
  );
  assert.equal(calls.length, 0);
});

test('project-space lifecycle: empty selection skips upload cleanly', async (t) => {
  const workspace = makeTempDir('perkilo-ps-empty-');
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  writeWorkspaceFile(workspace, '.env', 'SECRET=1\n');

  const { httpFn, calls } = createMockPerplexityHttp();
  const service = new ProjectSpaceService({ workspaceRoot: workspace, enabled: true, httpFn });

  const result = await service.syncNow({
    account: proAccount,
    withCredentials: makeCredentialLeaseFn(),
    consent: { granted: true },
  });
  assert.equal(result.uploadedNow.length, 0);
  assert.ok(result.skippedReason);
  assert.equal(calls.length, 0);
});

test('project-space lifecycle: incremental sync, forceResync, credential isolation, and local reset vs remote', async (t) => {
  const workspace = makeTempDir('perkilo-ps-full-');
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  writeWorkspaceFile(workspace, 'src/a.ts', 'export const a = 1;\n');
  writeWorkspaceFile(workspace, '.env', 'SECRET=pplx-leakedtoken123456\n');

  const { httpFn, calls } = createMockPerplexityHttp();
  const service = new ProjectSpaceService({ workspaceRoot: workspace, enabled: true, httpFn });

  // 1. Initial sync with explicit consent
  const res1 = await service.syncNow({
    account: proAccount,
    withCredentials: makeCredentialLeaseFn(),
    onRequestConsent: async (preview) => ({
      granted: true,
      planHash: preview.planHash,
      accountId: preview.accountId,
    }),
  });
  assert.equal(res1.createdProject, true);
  assert.deepEqual(res1.uploadedNow, ['src/a.ts']);
  assert.equal(res1.attachedPaths.includes('.env'), false);

  // Verify S3 upload NEVER received Perplexity Cookie header
  const s3Calls = calls.filter((c) => c.url.startsWith('https://s3.mock.local/'));
  assert.equal(s3Calls.length, 1);
  assert.equal(s3Calls[0].headers.Cookie, undefined);
  assert.equal(s3Calls[0].headers.cookie, undefined);

  // Verify persisted state has no secret leaks
  const savedState = await loadProjectSyncState(workspace);
  assert.ok(savedState);
  assert.equal(containsSecretLeak(JSON.stringify(savedState)), false);

  // 2. Second sync reuses cached file
  const callsBefore2 = calls.length;
  const res2 = await service.syncNow({
    account: proAccount,
    withCredentials: makeCredentialLeaseFn(),
    consent: { granted: true },
  });
  assert.equal(res2.createdProject, false);
  assert.deepEqual(res2.uploadedNow, []);
  assert.deepEqual(res2.reusedCached, ['src/a.ts']);
  assert.equal(
    calls.slice(callsBefore2).some((c) => c.url.startsWith('https://s3.mock.local/')),
    false
  );

  // 3. Force resync re-uploads eligible files, still skips .env
  const res3 = await service.syncNow({
    account: proAccount,
    withCredentials: makeCredentialLeaseFn(),
    forceResync: true,
    consent: { granted: true },
  });
  assert.deepEqual(res3.uploadedNow, ['src/a.ts']);
  assert.equal(res3.attachedPaths.includes('.env'), false);

  // 4. Local reset clears local cache ONLY and clearly states remote is untouched
  const resetRes = await service.resetLocalLink();
  assert.equal(resetRes.localCleared, true);
  assert.equal(resetRes.remoteDeleted, false);
  assert.equal(resetRes.remoteDeletionSupported, false);
  assert.match(resetRes.warning, /НЕ удалены/);
  assert.equal(await loadProjectSyncState(workspace), undefined);

  // 5. Relink after reset requires consent again and reuses existing remote Space by tag
  const res4 = await service.syncNow({
    account: proAccount,
    withCredentials: makeCredentialLeaseFn(),
    consent: { granted: true },
  });
  assert.equal(res4.createdProject, false);
  assert.equal(res4.collectionUuid, res1.collectionUuid);
  assert.deepEqual(res4.uploadedNow, ['src/a.ts']);
});

test('project-space lifecycle: partial upload saves completed files and retries only remaining files', async (t) => {
  const workspace = makeTempDir('perkilo-ps-partial-');
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  writeWorkspaceFile(workspace, 'src/a.ts', 'export const a = 1;\n');
  writeWorkspaceFile(workspace, 'src/b.ts', 'export const b = 2;\n');

  let failSecond = true;
  const { httpFn } = createMockPerplexityHttp({
    onRequest: async (req) => {
      if (failSecond && req.url.endsWith('/upload/2')) {
        return { status: 500, body: 'Simulated S3 500 on 2nd file' };
      }
      return undefined;
    },
  });
  const service = new ProjectSpaceService({ workspaceRoot: workspace, enabled: true, httpFn });

  await assert.rejects(
    () =>
      service.syncNow({
        account: proAccount,
        withCredentials: makeCredentialLeaseFn(),
        consent: { granted: true },
      }),
    (err) => err instanceof ProjectSpaceError && err.code === PROJECT_SPACE_ERROR_CODES.ERR_PARTIAL_UPLOAD
  );

  const partialState = await loadProjectSyncState(workspace);
  assert.ok(partialState?.files['src/a.ts']);
  assert.equal(partialState?.files['src/b.ts'], undefined);

  failSecond = false;
  const res = await service.syncNow({
    account: proAccount,
    withCredentials: makeCredentialLeaseFn(),
    consent: { granted: true },
  });
  assert.deepEqual(res.reusedCached, ['src/a.ts']);
  assert.deepEqual(res.uploadedNow, ['src/b.ts']);
});

test('project-space lifecycle: timeout/cancel during POST records unknownOutcome and blocks blind retry until acknowledged', async (t) => {
  const workspace = makeTempDir('perkilo-ps-unknown-');
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  writeWorkspaceFile(workspace, 'src/a.ts', 'export const a = 1;\n');

  let simulateTimeout = true;
  const { httpFn } = createMockPerplexityHttp({
    onRequest: async (req) => {
      if (simulateTimeout && req.url.startsWith('https://s3.mock.local/upload/')) {
        throw new ProjectSpaceError(PROJECT_SPACE_ERROR_CODES.ERR_TIMEOUT, 'S3 upload timed out', {
          unknownOutcome: true,
        });
      }
      return undefined;
    },
  });
  const service = new ProjectSpaceService({ workspaceRoot: workspace, enabled: true, httpFn });

  await assert.rejects(
    () =>
      service.syncNow({
        account: proAccount,
        withCredentials: makeCredentialLeaseFn(),
        consent: { granted: true },
      }),
    (err) => err instanceof ProjectSpaceError && err.code === PROJECT_SPACE_ERROR_CODES.ERR_TIMEOUT
  );

  const status = await service.getStatus();
  assert.ok(status.unknownOutcome);
  assert.equal(status.unknownOutcome.phase, 's3_upload');

  // Blind retry is blocked while unknownOutcome is pending
  simulateTimeout = false;
  await assert.rejects(
    () =>
      service.syncNow({
        account: proAccount,
        withCredentials: makeCredentialLeaseFn(),
        consent: { granted: true },
      }),
    (err) => err instanceof ProjectSpaceError && err.code === PROJECT_SPACE_ERROR_CODES.ERR_UNKNOWN_OUTCOME_PENDING
  );

  // Acknowledge and retry succeeds
  const acked = await service.acknowledgeUnknownOutcome(status.unknownOutcome.operationId);
  assert.equal(acked, true);
  const res = await service.syncNow({
    account: proAccount,
    withCredentials: makeCredentialLeaseFn(),
    consent: { granted: true },
  });
  assert.deepEqual(res.uploadedNow, ['src/a.ts']);
});

test('project-space lifecycle: AbortController cancellation and hidden account switch guard', async (t) => {
  const workspace = makeTempDir('perkilo-ps-acct-');
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }));
  writeWorkspaceFile(workspace, 'src/a.ts', 'export const a = 1;\n');

  const { httpFn } = createMockPerplexityHttp();
  const service = new ProjectSpaceService({ workspaceRoot: workspace, enabled: true, httpFn });

  // Cancel before start
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () =>
      service.syncNow({
        account: proAccount,
        withCredentials: makeCredentialLeaseFn(),
        consent: { granted: true },
        signal: ac.signal,
      }),
    (err) => err instanceof ProjectSpaceError && err.code === PROJECT_SPACE_ERROR_CODES.ERR_ABORTED
  );

  // Normal sync with account 1
  const res1 = await service.syncNow({
    account: proAccount,
    withCredentials: makeCredentialLeaseFn(),
    consent: { granted: true },
  });
  assert.equal(res1.accountId, proAccount.id);

  // Hidden switch to account 2 is blocked
  await assert.rejects(
    () =>
      service.syncNow({
        account: secondProAccount,
        withCredentials: makeCredentialLeaseFn(),
        consent: { granted: true },
      }),
    (err) => err instanceof ProjectSpaceError && err.code === PROJECT_SPACE_ERROR_CODES.ERR_ACCOUNT_MISMATCH
  );

  // Explicit switch with allowAccountSwitch: true creates/links Space on account 2
  const res2 = await service.syncNow({
    account: secondProAccount,
    allowAccountSwitch: true,
    withCredentials: makeCredentialLeaseFn(),
    consent: { granted: true },
  });
  assert.equal(res2.accountId, secondProAccount.id);
  assert.deepEqual(res2.uploadedNow, ['src/a.ts']);
});
