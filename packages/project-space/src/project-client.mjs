import * as crypto from 'node:crypto';
import * as https from 'node:https';
import * as path from 'node:path';
import {
  DEFAULT_TIMEOUT_MS,
  PROCESSING_TIMEOUT_MS,
  PROJECT_SPACE_ERROR_CODES,
} from './constants.mjs';
import { ProjectSpaceError } from './errors.mjs';

const PERPLEXITY_HOST = 'www.perplexity.ai';
const API_VERSION = '2.18';
const USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

/**
 * @typedef {{
 *   uuid: string,
 *   slug?: string,
 *   title: string,
 *   description?: string,
 *   instructions?: string,
 * }} PerplexityCollection
 *
 * @typedef {{
 *   filename: string,
 *   content: Buffer,
 *   contentType?: string,
 * }} ProjectUploadInput
 *
 * @typedef {{
 *   filename: string,
 *   fileUuid: string,
 *   s3ObjectUrl: string,
 *   size: number,
 * }} UploadedProjectFile
 *
 * @typedef {{
 *   method: 'GET' | 'POST',
 *   url: string,
 *   headers: Record<string, string>,
 *   body?: Buffer | string,
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 * }} ProjectHttpRequest
 *
 * @typedef {{
 *   status: number,
 *   body: string,
 * }} ProjectHttpResponse
 *
 * @typedef {(req: ProjectHttpRequest) => Promise<ProjectHttpResponse>} ProjectHttpFn
 * @typedef {(consumer: (secret: Record<string, unknown> | Buffer) => Promise<any>) => Promise<any>} CredentialLeaseFn
 */

const projectAgent = new https.Agent({
  keepAlive: true,
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.3',
});

/**
 * @param {string | undefined} plan
 * @param {'auto' | 'pro' | 'max'} [override]
 * @returns {boolean}
 */
export function isSubscribedPlan(plan, override) {
  if (override === 'pro' || override === 'max') {
    return true;
  }
  if (!plan || plan === 'unknown') {
    return true;
  }
  return plan === 'pro' || plan === 'max' || plan === 'enterprise';
}

/**
 * @param {string} collectionUuid
 * @param {string} [slug]
 * @returns {string}
 */
export function projectUrlFor(collectionUuid, slug) {
  if (slug) {
    return `https://www.perplexity.ai/spaces/${slug}`;
  }
  return `https://www.perplexity.ai/spaces/${collectionUuid}`;
}

/**
 * @param {string} filename
 * @returns {string}
 */
export function guessContentType(filename) {
  const ext = path.extname(filename).toLowerCase();
  /** @type {Record<string, string>} */
  const map = {
    '.ts': 'text/plain',
    '.tsx': 'text/plain',
    '.js': 'text/javascript',
    '.jsx': 'text/plain',
    '.mjs': 'text/javascript',
    '.cjs': 'text/javascript',
    '.json': 'application/json',
    '.md': 'text/markdown',
    '.txt': 'text/plain',
    '.py': 'text/x-python',
    '.go': 'text/plain',
    '.rs': 'text/plain',
    '.java': 'text/plain',
    '.kt': 'text/plain',
    '.swift': 'text/plain',
    '.c': 'text/plain',
    '.h': 'text/plain',
    '.cpp': 'text/plain',
    '.hpp': 'text/plain',
    '.cs': 'text/plain',
    '.rb': 'text/plain',
    '.php': 'text/plain',
    '.sh': 'text/plain',
    '.yaml': 'text/yaml',
    '.yml': 'text/yaml',
    '.toml': 'text/plain',
    '.xml': 'application/xml',
    '.html': 'text/html',
    '.css': 'text/css',
    '.scss': 'text/plain',
    '.sql': 'text/plain',
    '.csv': 'text/csv',
    '.pdf': 'application/pdf',
  };
  return map[ext] || 'text/plain';
}

/**
 * @param {Record<string, string>} fields
 * @param {{ filename: string, content: Buffer, contentType: string }} file
 * @param {string} [boundary]
 * @returns {{ body: Buffer, contentType: string }}
 */
export function buildMultipartBody(
  fields,
  file,
  boundary = `----PerKiloBoundary${crypto.randomBytes(12).toString('hex')}`
) {
  /** @type {Buffer[]} */
  const chunks = [];
  for (const [name, value] of Object.entries(fields)) {
    const safeName = name.replace(/["\r\n]/g, '');
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${safeName}"\r\n\r\n${value}\r\n`,
        'utf8'
      )
    );
  }
  const safeFilename =
    path.posix.basename(file.filename.replace(/\\/g, '/')).replace(/["\r\n]/g, '_') || 'file.txt';
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${safeFilename}"\r\nContent-Type: ${file.contentType}\r\n\r\n`,
      'utf8'
    )
  );
  chunks.push(file.content);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));
  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

/**
 * @param {string} relPath
 * @returns {string}
 */
export function sanitizeUploadFilename(relPath) {
  const posix = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const flat = posix.replace(/\//g, '__').replace(/[^a-zA-Z0-9._-]/g, '_');
  return flat.length > 180 ? flat.slice(-180) : flat || 'code.txt';
}

/**
 * @param {Record<string, unknown> | Buffer} secret
 * @returns {string}
 */
function buildCookieHeaderFromSecret(secret) {
  if (Buffer.isBuffer(secret)) {
    return secret.toString('utf8');
  }
  if (typeof secret.fullCookies === 'string' && secret.fullCookies) {
    return secret.fullCookies;
  }
  const parts = [];
  if (typeof secret.sessionToken === 'string' && secret.sessionToken) {
    parts.push(`__Secure-next-auth.session-token=${secret.sessionToken}`);
  }
  if (typeof secret.csrfToken === 'string' && secret.csrfToken) {
    parts.push(`next-auth.csrf-token=${secret.csrfToken}`);
  }
  return parts.join('; ');
}

/**
 * @param {ProjectHttpRequest} req
 * @returns {Promise<ProjectHttpResponse>}
 */
export function defaultProjectHttp(req) {
  return new Promise((resolve, reject) => {
    if (req.signal?.aborted) {
      reject(new ProjectSpaceError(PROJECT_SPACE_ERROR_CODES.ERR_ABORTED, 'Request aborted before dispatch.'));
      return;
    }

    const url = new URL(req.url);
    const bodyBuf =
      req.body === undefined
        ? undefined
        : Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(req.body, 'utf8');
    /** @type {Record<string, string>} */
    const headers = { ...req.headers };
    if (bodyBuf && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-length')) {
      headers['Content-Length'] = String(bodyBuf.length);
    }

    let settled = false;
    /** @param {unknown} err */
    const finishReject = (err) => {
      if (settled) return;
      settled = true;
      req.signal?.removeEventListener('abort', onAbort);
      reject(err);
    };

    const request = https.request(
      {
        method: req.method,
        hostname: url.hostname,
        port: url.port ? Number(url.port) : undefined,
        path: `${url.pathname}${url.search}`,
        agent: projectAgent,
        headers,
        timeout: req.timeoutMs || DEFAULT_TIMEOUT_MS,
      },
      (res) => {
        /** @type {Buffer[]} */
        const chunks = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          if (settled) return;
          settled = true;
          req.signal?.removeEventListener('abort', onAbort);
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
        res.on('error', finishReject);
      }
    );

    const onAbort = () => {
      const err = new ProjectSpaceError(PROJECT_SPACE_ERROR_CODES.ERR_ABORTED, 'Request aborted by caller.', {
        unknownOutcome: req.method === 'POST',
      });
      request.destroy(err);
      finishReject(err);
    };

    req.signal?.addEventListener('abort', onAbort, { once: true });

    request.on('error', (err) => {
      finishReject(err);
    });
    request.on('timeout', () => {
      const err = new ProjectSpaceError(
        PROJECT_SPACE_ERROR_CODES.ERR_TIMEOUT,
        `Request to ${url.hostname} timed out.`,
        { unknownOutcome: req.method === 'POST', retriable: false }
      );
      request.destroy(err);
      finishReject(err);
    });
    if (bodyBuf) {
      request.write(bodyBuf);
    }
    request.end();
  });
}

/**
 * Client for Perplexity Spaces (Collections) and S3 presigned file uploads.
 * Uses single-use credential leases; never stores raw cookies on the instance and never sends cookies to S3.
 */
export class PerplexityProjectClient {
  /** @type {CredentialLeaseFn} */
  #withCredentials;
  /** @type {ProjectHttpFn} */
  #httpFn;

  /**
   * @param {CredentialLeaseFn} withCredentials
   * @param {ProjectHttpFn} [httpFn]
   */
  constructor(withCredentials, httpFn = defaultProjectHttp) {
    if (typeof withCredentials !== 'function') {
      throw new ProjectSpaceError(
        PROJECT_SPACE_ERROR_CODES.ERR_ACCOUNT_UNAVAILABLE,
        'PerplexityProjectClient requires a credential lease function.'
      );
    }
    this.#withCredentials = withCredentials;
    this.#httpFn = httpFn;
  }

  /**
   * @param {string} cookie
   * @param {Record<string, string>} [extra]
   * @returns {Record<string, string>}
   */
  #perplexityHeaders(cookie, extra = {}) {
    return {
      Accept: 'application/json',
      'Accept-Language': 'en-US,en;q=0.9',
      Cookie: cookie,
      Origin: `https://${PERPLEXITY_HOST}`,
      Referer: `https://${PERPLEXITY_HOST}/`,
      'User-Agent': USER_AGENT,
      'sec-fetch-dest': 'empty',
      'sec-fetch-mode': 'cors',
      'sec-fetch-site': 'same-origin',
      ...extra,
    };
  }

  /**
   * @param {ProjectHttpRequest} reqWithoutCookie
   * @param {string} phase
   * @param {boolean} hasSideEffect
   * @returns {Promise<ProjectHttpResponse>}
   */
  async #sendPerplexityRequest(reqWithoutCookie, phase, hasSideEffect) {
    if (reqWithoutCookie.signal?.aborted) {
      throw new ProjectSpaceError(PROJECT_SPACE_ERROR_CODES.ERR_ABORTED, 'Operation cancelled.', {
        phase,
        unknownOutcome: false,
      });
    }
    return this.#withCredentials(async (secret) => {
      const cookie = buildCookieHeaderFromSecret(secret);
      try {
        return await this.#httpFn({
          ...reqWithoutCookie,
          headers: this.#perplexityHeaders(cookie, reqWithoutCookie.headers),
        });
      } catch (err) {
        if (err instanceof ProjectSpaceError) {
          throw err;
        }
        const msg = err instanceof Error ? err.message : String(err);
        const isTimeout = /timeout|timed out/i.test(msg);
        const isAbort = /abort|cancel/i.test(msg);
        throw new ProjectSpaceError(
          isAbort
            ? PROJECT_SPACE_ERROR_CODES.ERR_ABORTED
            : isTimeout
              ? PROJECT_SPACE_ERROR_CODES.ERR_TIMEOUT
              : PROJECT_SPACE_ERROR_CODES.ERR_NETWORK_FAILED,
          msg,
          {
            cause: err,
            phase,
            unknownOutcome: hasSideEffect && (isTimeout || isAbort || /ECONNRESET|socket hang up/i.test(msg)),
          }
        );
      }
    });
  }

  /**
   * @param {number} [limit]
   * @param {number} [offset]
   * @param {{ signal?: AbortSignal, timeoutMs?: number }} [opts]
   * @returns {Promise<PerplexityCollection[]>}
   */
  async listUserCollections(limit = 50, offset = 0, opts = {}) {
    const res = await this.#sendPerplexityRequest(
      {
        method: 'GET',
        url: `https://${PERPLEXITY_HOST}/rest/collections/list_user_collections?limit=${limit}&offset=${offset}&version=${API_VERSION}&source=default`,
        headers: {},
        signal: opts.signal,
        timeoutMs: opts.timeoutMs,
      },
      'list_collections',
      false
    );
    if (res.status < 200 || res.status >= 300) {
      throw new ProjectSpaceError(
        PROJECT_SPACE_ERROR_CODES.ERR_NETWORK_FAILED,
        `Failed to list Perplexity Projects (HTTP ${res.status}): ${res.body.slice(0, 180)}`,
        { phase: 'list_collections' }
      );
    }
    const parsed = JSON.parse(res.body);
    /** @type {Array<Record<string, unknown>>} */
    const rawList = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray(parsed.collections)
        ? parsed.collections
        : [];
    /** @type {PerplexityCollection[]} */
    const collections = [];
    for (const entry of rawList) {
      const uuid = String(entry.uuid || entry.id || '').trim();
      const title = String(entry.title || entry.name || '').trim();
      if (!uuid || !title) continue;
      collections.push({
        uuid,
        slug: typeof entry.slug === 'string' ? entry.slug : undefined,
        title,
        description: typeof entry.description === 'string' ? entry.description : undefined,
        instructions: typeof entry.instructions === 'string' ? entry.instructions : undefined,
      });
    }
    return collections;
  }

  /**
   * @param {{
   *   title: string,
   *   description?: string,
   *   instructions?: string,
   *   emoji?: string,
   *   signal?: AbortSignal,
   *   timeoutMs?: number,
   * }} params
   * @returns {Promise<PerplexityCollection>}
   */
  async createCollection(params) {
    const payload = JSON.stringify({
      title: params.title,
      description: params.description || 'Workspace project created automatically by PerKilo.',
      emoji: params.emoji || '1f4c1',
      appearance: null,
      instructions: params.instructions || '',
      access: 1,
    });
    const res = await this.#sendPerplexityRequest(
      {
        method: 'POST',
        url: `https://${PERPLEXITY_HOST}/rest/collections/create_collection?version=${API_VERSION}&source=default`,
        headers: { 'Content-Type': 'application/json' },
        body: payload,
        signal: params.signal,
        timeoutMs: params.timeoutMs,
      },
      'create_collection',
      true
    );
    if (res.status < 200 || res.status >= 300) {
      throw new ProjectSpaceError(
        PROJECT_SPACE_ERROR_CODES.ERR_NETWORK_FAILED,
        `Failed to create Perplexity Project (HTTP ${res.status}): ${res.body.slice(0, 180)}`,
        { phase: 'create_collection' }
      );
    }
    const data = /** @type {Record<string, unknown>} */ (JSON.parse(res.body));
    const uuid = String(data.uuid || data.id || '').trim();
    if (!uuid) {
      throw new ProjectSpaceError(
        PROJECT_SPACE_ERROR_CODES.ERR_NETWORK_FAILED,
        'Perplexity create_collection response did not include a project UUID.',
        { phase: 'create_collection' }
      );
    }
    return {
      uuid,
      slug: typeof data.slug === 'string' ? data.slug : undefined,
      title: String(data.title || params.title),
      description: typeof data.description === 'string' ? data.description : params.description,
      instructions: typeof data.instructions === 'string' ? data.instructions : params.instructions,
    };
  }

  /**
   * @param {{
   *   workspaceName: string,
   *   workspaceHash: string,
   *   existingUuid?: string,
   *   instructions?: string,
   *   signal?: AbortSignal,
   *   timeoutMs?: number,
   * }} options
   * @returns {Promise<{ collection: PerplexityCollection, created: boolean }>}
   */
  async ensureWorkspaceCollection(options) {
    const tag = `[pk:${options.workspaceHash.slice(0, 6)}]`;
    const targetTitle = `PerplexiCode: ${options.workspaceName}`.slice(0, 80);
    const collections = await this.listUserCollections(50, 0, {
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });

    if (options.existingUuid) {
      const byUuid = collections.find((entry) => entry.uuid === options.existingUuid);
      if (byUuid) {
        return { collection: byUuid, created: false };
      }
    }

    const byTagOrTitle = collections.find(
      (entry) =>
        (entry.description && entry.description.includes(tag)) ||
        entry.title.trim().toLowerCase() === targetTitle.toLowerCase()
    );
    if (byTagOrTitle) {
      return { collection: byTagOrTitle, created: false };
    }

    const created = await this.createCollection({
      title: targetTitle,
      description: `Auto-synced code workspace for ${options.workspaceName} ${tag}`,
      instructions:
        options.instructions ||
        'You are a coding assistant working inside this repository. Uploaded files are direct source files from the workspace.',
      signal: options.signal,
      timeoutMs: options.timeoutMs,
    });
    return { collection: created, created: true };
  }

  /**
   * Uploads files using Perplexity's 3-step presigned S3 upload flow.
   * Supports partial progress via `onFileUploaded` and marks unknownOutcome on timeout/abort after dispatch.
   *
   * @param {ProjectUploadInput[]} files
   * @param {{
   *   signal?: AbortSignal,
   *   timeoutMs?: number,
   *   onFileUploaded?: (file: UploadedProjectFile) => void | Promise<void>,
   * }} [options]
   * @returns {Promise<UploadedProjectFile[]>}
   */
  async uploadFiles(files, options = {}) {
    if (files.length === 0) {
      return [];
    }

    /** @type {Record<string, unknown>} */
    const manifest = {};
    /** @type {Map<string, { input: ProjectUploadInput, uploadName: string, contentType: string }>} */
    const byClientId = new Map();

    for (const file of files) {
      const clientId = crypto.randomUUID();
      const uploadName = sanitizeUploadFilename(file.filename);
      const contentType = file.contentType || guessContentType(file.filename);
      byClientId.set(clientId, { input: file, uploadName, contentType });
      manifest[clientId] = {
        filename: uploadName,
        content_type: contentType,
        source: 'default',
        file_size: file.content.length,
        force_image: false,
        skip_parsing: false,
        persistent_upload: true,
      };
    }

    // Step 1: request presigned S3 upload URLs
    const batchRes = await this.#sendPerplexityRequest(
      {
        method: 'POST',
        url: `https://${PERPLEXITY_HOST}/rest/uploads/batch_create_upload_urls?version=${API_VERSION}&source=default`,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ files: manifest }),
        signal: options.signal,
        timeoutMs: options.timeoutMs,
      },
      'batch_create_upload_urls',
      false
    );
    if (batchRes.status < 200 || batchRes.status >= 300) {
      throw new ProjectSpaceError(
        PROJECT_SPACE_ERROR_CODES.ERR_NETWORK_FAILED,
        `Perplexity batch_create_upload_urls failed (HTTP ${batchRes.status}): ${batchRes.body.slice(0, 180)}`,
        { phase: 'batch_create_upload_urls' }
      );
    }

    const batchJson = /** @type {{ results?: Record<string, { s3_bucket_url?: string, s3_object_url?: string, file_uuid?: string, fields?: Record<string, string>, error?: string | null }> }} */ (
      JSON.parse(batchRes.body)
    );
    const resultsMap = batchJson.results || {};
    /** @type {UploadedProjectFile[]} */
    const uploaded = [];
    /** @type {string[]} */
    const fileUuids = [];

    // Step 2: upload each file to its presigned S3 POST endpoint (NO Perplexity cookies sent!)
    for (const [clientId, entry] of byClientId.entries()) {
      if (options.signal?.aborted) {
        throw new ProjectSpaceError(PROJECT_SPACE_ERROR_CODES.ERR_ABORTED, 'Upload cancelled by caller.', {
          phase: 's3_upload',
          unknownOutcome: false,
          details: { uploadedCount: uploaded.length },
        });
      }
      const presigned = resultsMap[clientId];
      if (!presigned || presigned.error || !presigned.s3_bucket_url || !presigned.s3_object_url) {
        throw new ProjectSpaceError(
          PROJECT_SPACE_ERROR_CODES.ERR_PARTIAL_UPLOAD,
          `Upload URL creation failed for ${entry.input.filename}: ${presigned?.error || 'missing S3 metadata'}`,
          { phase: 's3_upload', details: { failedFile: entry.input.filename, uploadedCount: uploaded.length } }
        );
      }
      const multipart = buildMultipartBody(presigned.fields || {}, {
        filename: entry.uploadName,
        content: entry.input.content,
        contentType: entry.contentType,
      });

      /** @type {ProjectHttpResponse} */
      let s3Res;
      try {
        s3Res = await this.#httpFn({
          method: 'POST',
          url: presigned.s3_bucket_url,
          headers: {
            'Content-Type': multipart.contentType,
            'User-Agent': USER_AGENT,
          },
          body: multipart.body,
          signal: options.signal,
          timeoutMs: options.timeoutMs,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        const isTimeout = err instanceof ProjectSpaceError
          ? err.code === PROJECT_SPACE_ERROR_CODES.ERR_TIMEOUT
          : /timeout|timed out/i.test(msg);
        const isAbort = err instanceof ProjectSpaceError
          ? err.code === PROJECT_SPACE_ERROR_CODES.ERR_ABORTED
          : /abort|cancel/i.test(msg);
        throw new ProjectSpaceError(
          isAbort
            ? PROJECT_SPACE_ERROR_CODES.ERR_ABORTED
            : isTimeout
              ? PROJECT_SPACE_ERROR_CODES.ERR_TIMEOUT
              : PROJECT_SPACE_ERROR_CODES.ERR_PARTIAL_UPLOAD,
          msg,
          {
            cause: err,
            phase: 's3_upload',
            unknownOutcome: isTimeout || isAbort || /ECONNRESET|socket hang up/i.test(msg),
            details: { failedFile: entry.input.filename, uploadedCount: uploaded.length },
          }
        );
      }

      if (s3Res.status < 200 || s3Res.status >= 300) {
        throw new ProjectSpaceError(
          PROJECT_SPACE_ERROR_CODES.ERR_PARTIAL_UPLOAD,
          `S3 upload failed for ${entry.input.filename} (HTTP ${s3Res.status}): ${s3Res.body.slice(0, 160)}`,
          { phase: 's3_upload', details: { failedFile: entry.input.filename, uploadedCount: uploaded.length } }
        );
      }
      const fileUuid = String(presigned.file_uuid || clientId);
      fileUuids.push(fileUuid);
      const uploadedFile = {
        filename: entry.input.filename,
        fileUuid,
        s3ObjectUrl: presigned.s3_object_url,
        size: entry.input.content.length,
      };
      uploaded.push(uploadedFile);
      if (options.onFileUploaded) {
        await options.onFileUploaded(uploadedFile);
      }
    }

    // Step 3: best-effort attachment processing subscribe
    if (fileUuids.length > 0 && !options.signal?.aborted) {
      try {
        await this.#sendPerplexityRequest(
          {
            method: 'POST',
            url: `https://${PERPLEXITY_HOST}/rest/sse/attachment_processing/subscribe`,
            headers: {
              Accept: 'text/event-stream',
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ file_uuids: fileUuids }),
            timeoutMs: PROCESSING_TIMEOUT_MS,
            signal: options.signal,
          },
          'attachment_processing',
          false
        );
      } catch {
        // S3 upload already succeeded; Perplexity parses attachments asynchronously when attached.
      }
    }

    return uploaded;
  }
}
