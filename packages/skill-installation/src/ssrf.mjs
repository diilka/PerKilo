/**
 * SSRF protection for remote skill fetching and redirects.
 * Ported from PerplexiCode-Kilo (src/agent/ssrf.ts)
 * Copyright (c) 2026 yuki-20, MRX7999 (MIT License).
 */
import * as dns from 'node:dns';
import * as net from 'node:net';

/**
 * @typedef {'loopback' | 'private' | 'link-local' | 'metadata' | 'unspecified' | 'shared-private' | 'reserved'} BlockedAddressClass
 * @typedef {{ address: string, family: 4 | 6 }} ResolvedAddress
 * @typedef {(hostname: string) => Promise<ResolvedAddress[]>} DnsLookupFn
 */

export class SsrfBlockedError extends Error {
  /**
   * @param {string} message
   * @param {BlockedAddressClass | 'hostname' | 'protocol'} addressClass
   * @param {string} blockedTarget
   */
  constructor(message, addressClass, blockedTarget) {
    super(message);
    this.name = 'SsrfBlockedError';
    this.addressClass = addressClass;
    this.blockedTarget = blockedTarget;
  }
}

/** @type {DnsLookupFn} */
export const defaultDnsLookup = async (hostname) => {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return records
    .filter((entry) => entry.family === 4 || entry.family === 6)
    .map((entry) => ({ address: entry.address, family: /** @type {4 | 6} */ (entry.family) }));
};

/**
 * @param {string} ip
 * @returns {[number, number, number, number] | null}
 */
function parseIpv4Octets(ip) {
  if (!net.isIPv4(ip)) {
    return null;
  }
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return /** @type {[number, number, number, number]} */ (parts);
}

/**
 * @param {string} rawIp
 * @returns {number[] | null}
 */
function expandIpv6Words(rawIp) {
  const ip = rawIp.split('%')[0];
  if (!net.isIPv6(ip)) {
    return null;
  }

  let normalized = ip;
  const lastColon = normalized.lastIndexOf(':');
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes('.')) {
    const octets = parseIpv4Octets(normalized.slice(lastColon + 1));
    if (!octets) {
      return null;
    }
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split('::');
  if (halves.length > 2) {
    return null;
  }
  /** @param {string} side */
  const parseSide = (side) =>
    (side ? side.split(':').filter(Boolean).map((word) => parseInt(word, 16)) : []);

  const left = parseSide(halves[0]);
  const right = halves.length === 2 ? parseSide(halves[1]) : [];
  if (left.some(Number.isNaN) || right.some(Number.isNaN)) {
    return null;
  }
  if (halves.length === 1) {
    return left.length === 8 ? left : null;
  }
  const missing = 8 - (left.length + right.length);
  if (missing < 1) {
    return null;
  }
  return [...left, ...new Array(missing).fill(0), ...right];
}

/**
 * @param {[number, number, number, number]} octets
 * @returns {BlockedAddressClass | null}
 */
function classifyIpv4Octets([a, b, c, d]) {
  if (a === 169 && b === 254 && c === 169 && d === 254) {
    return 'metadata';
  }
  if (a === 127) {
    return 'loopback';
  }
  if (a === 0) {
    return 'unspecified';
  }
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
    return 'private';
  }
  if (a === 169 && b === 254) {
    return 'link-local';
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return 'shared-private';
  }
  if (
    (a === 192 && b === 0 && (c === 0 || c === 2))
    || (a === 198 && (b === 18 || b === 19))
    || (a === 198 && b === 51 && c === 100)
    || (a === 203 && b === 0 && c === 113)
    || a >= 224
  ) {
    return 'reserved';
  }
  return null;
}

/**
 * @param {string} rawIp
 * @returns {BlockedAddressClass | null}
 */
export function classifyBlockedIp(rawIp) {
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, '');
  const withoutZone = trimmed.split('%')[0];

  const v4 = parseIpv4Octets(withoutZone);
  if (v4) {
    return classifyIpv4Octets(v4);
  }

  const words = expandIpv6Words(withoutZone);
  if (!words) {
    return 'reserved';
  }

  const allZeroPrefix6 = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0;
  if (allZeroPrefix6 && words[5] === 0 && words[6] === 0) {
    if (words[7] === 0) return 'unspecified';
    if (words[7] === 1) return 'loopback';
  }

  const isMapped = allZeroPrefix6 && (words[5] === 0xffff || words[5] === 0);
  const isTranslated = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0xffff && words[5] === 0;
  const isNat64 = words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0;
  if (isMapped || isTranslated || isNat64) {
    /** @type {[number, number, number, number]} */
    const embedded = [
      (words[6] >> 8) & 0xff,
      words[6] & 0xff,
      (words[7] >> 8) & 0xff,
      words[7] & 0xff,
    ];
    return classifyIpv4Octets(embedded) || 'reserved';
  }

  const w0 = words[0];
  if ((w0 & 0xffc0) === 0xfe80 || trimmed.includes('%')) {
    return 'link-local';
  }
  if ((w0 & 0xfe00) === 0xfc00 || (w0 & 0xffc0) === 0xfec0) {
    return 'private';
  }
  if ((w0 & 0xff00) === 0xff00 || (w0 === 0x2001 && words[1] === 0x0db8) || (w0 === 0x0100 && words[1] === 0)) {
    return 'reserved';
  }

  return null;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata.google.internal',
  'metadata',
  'instance-data',
]);

/**
 * @param {string} rawHost
 * @returns {boolean}
 */
export function isBlockedHostname(rawHost) {
  const host = rawHost.trim().replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase();
  if (!host) {
    return true;
  }
  if (BLOCKED_HOSTNAMES.has(host)) {
    return true;
  }
  if (host.endsWith('.localhost') || host.endsWith('.internal')) {
    return true;
  }
  return false;
}

/**
 * Validates URL scheme, hostname, and every resolved A/AAAA IP address.
 * @param {string} rawUrl
 * @param {DnsLookupFn} [lookup]
 * @param {{ requireHttps?: boolean }} [options]
 * @returns {Promise<{ url: URL, pinned: ResolvedAddress }>}
 */
export async function validateSafeFetchUrl(rawUrl, lookup = defaultDnsLookup, options = {}) {
  /** @type {URL} */
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(`Invalid URL '${rawUrl}'.`, 'protocol', rawUrl);
  }

  const allowedProtocols = options.requireHttps ? ['https:'] : ['http:', 'https:'];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new SsrfBlockedError(
      `Blocked URL protocol '${parsed.protocol}' (only ${allowedProtocols.join(' / ')} allowed).`,
      'protocol',
      rawUrl
    );
  }

  if (parsed.username || parsed.password) {
    throw new SsrfBlockedError('Blocked URL containing embedded credentials.', 'protocol', rawUrl);
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isBlockedHostname(host)) {
    throw new SsrfBlockedError(
      `SSRF protection blocked loopback/internal host '${host}'.`,
      host === 'metadata.google.internal' || host === 'metadata' ? 'metadata' : 'loopback',
      host
    );
  }

  const literalVersion = net.isIP(host.split('%')[0]);
  if (literalVersion === 4 || literalVersion === 6) {
    const blocked = classifyBlockedIp(host);
    if (blocked) {
      throw new SsrfBlockedError(
        `SSRF protection blocked ${blocked} IP address '${host}'.`,
        blocked,
        host
      );
    }
    return {
      url: parsed,
      pinned: { address: host.split('%')[0], family: /** @type {4 | 6} */ (literalVersion) },
    };
  }

  const records = await lookup(host);
  if (!records || records.length === 0) {
    throw new Error(`Could not resolve hostname '${host}'.`);
  }

  for (const record of records) {
    const blocked = classifyBlockedIp(record.address);
    if (blocked) {
      throw new SsrfBlockedError(
        `SSRF protection blocked '${host}' because it resolved to ${blocked} IP '${record.address}'.`,
        blocked,
        record.address
      );
    }
  }

  return { url: parsed, pinned: records[0] };
}
