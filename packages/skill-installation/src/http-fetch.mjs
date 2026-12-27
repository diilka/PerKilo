/**
 * SSRF-safe HTTP client for skill registries and downloads.
 * Ported from PerplexiCode-Kilo (src/core/skillSources.ts)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */
import * as http from 'node:http';
import * as https from 'node:https';
import { validateSafeFetchUrl } from './ssrf.mjs';

/**
 * @typedef {{
 *   status: number,
 *   contentType: string,
 *   body: Buffer,
 *   url: string,
 * }} SkillHttpResponse
 * @typedef {(url: string, options?: { accept?: string, maxBytes?: number, signal?: AbortSignal }) => Promise<SkillHttpResponse>} SkillHttpFetch
 * @typedef {{
 *   timeoutMs?: number,
 *   signal?: AbortSignal,
 *   lookup?: import('./ssrf.mjs').DnsLookupFn,
 *   _testSocketAddress?: string,
 *   env?: NodeJS.ProcessEnv | Record<string, string | undefined>,
 *   requireHttps?: boolean,
 * }} SafeSkillFetchOptions
 */

const USER_AGENT = 'PerKilo-Desktop/0.1 (+https://github.com/MRX7999/PerplexiCode-Kilo)';
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

/**
 * Builds request headers; GitHub tokens are sent only to https://api.github.com and never logged.
 * @param {URL} url
 * @param {NodeJS.ProcessEnv | Record<string, string | undefined>} env
 * @param {string} accept
 * @returns {Record<string, string>}
 */
export function skillRequestHeaders(url, env, accept) {
  /** @type {Record<string, string>} */
  const headers = { 'User-Agent': USER_AGENT, Accept: accept };
  const token = (env.GITHUB_TOKEN || env.GH_TOKEN || '').trim();
  if (token && url.protocol === 'https:' && url.hostname === 'api.github.com') {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

/**
 * Creates an SSRF-safe GET fetcher with pinned DNS, redirect re-validation, timeout, AbortSignal, and byte cap.
 * @param {SafeSkillFetchOptions} [options]
 * @returns {SkillHttpFetch}
 */
export function createSafeSkillFetch(options = {}) {
  const env = options.env || process.env;
  const requireHttps = options.requireHttps !== false;
  return async (rawUrl, request = {}) => {
    const maxBytes = request.maxBytes || DEFAULT_MAX_BYTES;
    const signal = request.signal || options.signal;
    let current = rawUrl;
    for (let redirects = 0; redirects <= 5; redirects += 1) {
      if (signal?.aborted) throw new Error('Aborted');
      const { url, pinned } = await validateSafeFetchUrl(current, options.lookup, { requireHttps });
      const dialAddress = options._testSocketAddress || pinned.address;
      const dialFamily = options._testSocketAddress ? 4 : pinned.family;
      const headers = skillRequestHeaders(url, env, request.accept || '*/*');
      /** @type {{ status: number, location?: string, contentType: string, body: Buffer }} */
      const result = await new Promise((resolve, reject) => {
        const client = url.protocol === 'https:' ? https : http;
        /** @type {import('node:net').LookupFunction} */
        const lookup = (_host, opts, cb) => {
          if (opts && typeof opts === 'object' && opts.all) {
            cb(null, [{ address: dialAddress, family: dialFamily }]);
          } else {
            cb(null, dialAddress, dialFamily);
          }
        };
        const req = client.request({
          method: 'GET',
          hostname: url.hostname,
          port: url.port || (url.protocol === 'https:' ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          servername: url.protocol === 'https:' ? url.hostname.replace(/^\[|\]$/g, '') : undefined,
          lookup,
          headers,
          timeout: options.timeoutMs || 20_000,
        }, (res) => {
          /** @type {Buffer[]} */
          const chunks = [];
          let size = 0;
          res.on('data', (/** @type {Buffer} */ chunk) => {
            size += chunk.length;
            if (size > maxBytes) {
              req.destroy(new Error(`Response from ${url.hostname} is larger than ${Math.round(maxBytes / 1024)} KB.`));
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', () => resolve({
            status: res.statusCode || 0,
            location: typeof res.headers.location === 'string' ? res.headers.location : undefined,
            contentType: String(res.headers['content-type'] || '').toLowerCase(),
            body: Buffer.concat(chunks),
          }));
          res.on('error', reject);
        });
        if (signal) {
          signal.addEventListener('abort', () => req.destroy(new Error('Aborted')), { once: true });
        }
        req.on('error', reject);
        req.on('timeout', () => req.destroy(new Error(`Request to ${url.hostname} timed out`)));
        req.end();
      });
      if ([301, 302, 303, 307, 308].includes(result.status) && result.location) {
        current = new URL(result.location, current).toString();
        continue;
      }
      return { status: result.status, contentType: result.contentType, body: result.body, url: current };
    }
    throw new Error(`Too many redirects for ${rawUrl}`);
  };
}

/**
 * @param {SkillHttpFetch} fetcher
 * @param {string} url
 * @param {string} what
 * @param {string} [accept]
 * @param {number} [maxBytes]
 * @param {AbortSignal} [signal]
 * @returns {Promise<SkillHttpResponse>}
 */
export async function getOk(fetcher, url, what, accept, maxBytes, signal) {
  const res = await fetcher(url, { accept, maxBytes, signal });
  if (res.status === 403 && /api\.github\.com/.test(url)) {
    throw new Error(`GitHub API refused the request (rate limit?). Set GITHUB_TOKEN in the environment and retry. (${what})`);
  }
  if (res.status === 404) throw new Error(`${what} not found (HTTP 404).`);
  if (res.status < 200 || res.status >= 300) {
    const detail = res.contentType.includes('text') || res.contentType.includes('json')
      ? `: ${res.body.toString('utf8').slice(0, 200)}`
      : '';
    throw new Error(`${what}: HTTP ${res.status}${detail}`);
  }
  return res;
}

/**
 * @template T
 * @param {SkillHttpFetch} fetcher
 * @param {string} url
 * @param {string} what
 * @param {AbortSignal} [signal]
 * @returns {Promise<T>}
 */
export async function getJson(fetcher, url, what, signal) {
  const res = await getOk(fetcher, url, what, 'application/json', undefined, signal);
  try {
    return /** @type {T} */ (JSON.parse(res.body.toString('utf8')));
  } catch {
    throw new Error(`${what}: invalid JSON response.`);
  }
}
