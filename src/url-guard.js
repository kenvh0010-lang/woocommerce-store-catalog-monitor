import dns from 'node:dns/promises';

const BLOCKED_V4 = [
  ['127.0.0.0', '127.255.255.255'],
  ['10.0.0.0', '10.255.255.255'],
  ['172.16.0.0', '172.31.255.255'],
  ['192.168.0.0', '192.168.255.255'],
  ['169.254.0.0', '169.254.255.255'],
  ['0.0.0.0', '0.255.255.255'],
  ['100.64.0.0', '100.127.255.255']
].map(([a, b]) => [v4ToLong(a), v4ToLong(b)]);

const BLOCKED_HOSTS = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost']);
const BLOCKED_SUFFIXES = ['.local', '.internal', '.localhost'];

function v4ToLong(ip) {
  return ip.split('.').reduce((acc, n) => (acc << 8) + Number(n), 0) >>> 0;
}

function checkHost(hostname) {
  const host = hostname.toLowerCase();
  if (BLOCKED_HOSTS.has(host)) return 'forbidden_hostname';
  if (BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) return 'forbidden_suffix';
  if (host === '::1' || host === '[::1]' || host.startsWith('[')) return 'forbidden_ipv6';
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return v4Blocked(host) ? 'private_ip_range' : null;
  return null;
}

function v4Blocked(ip) {
  const n = v4ToLong(ip);
  return BLOCKED_V4.some(([lo, hi]) => n >= lo && n <= hi);
}

/**
 * Accepts only public https URLs. `lookup` is injectable so tests run offline.
 * Returns { valid: true, url, hostname } or { valid: false, reason }.
 */
export async function validatePublicUrl(rawUrl, lookup = dns.lookup) {
  if (!rawUrl || typeof rawUrl !== 'string') return { valid: false, reason: 'empty_or_non_string' };

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { valid: false, reason: 'invalid_url' };
  }

  if (parsed.protocol !== 'https:') return { valid: false, reason: 'not_https' };
  if (parsed.username || parsed.password) return { valid: false, reason: 'credentials_in_url' };

  const hostname = parsed.hostname;
  const hostProblem = checkHost(hostname);
  if (hostProblem) return { valid: false, reason: hostProblem };

  // Skip DNS for literal IPv4 that already passed the range check.
  if (/^\d+\.\d+\.\d+\.\d+$/.test(hostname)) {
    return { valid: true, url: parsed.href, hostname };
  }

  let addresses;
  try {
    addresses = await lookup(hostname, { all: true });
  } catch {
    return { valid: false, reason: 'dns_failed' };
  }

  const list = Array.isArray(addresses) ? addresses : [addresses];
  if (list.length === 0) return { valid: false, reason: 'dns_failed' };

  for (const entry of list) {
    const address = typeof entry === 'string' ? entry : entry.address;
    if (!address) return { valid: false, reason: 'dns_failed' };
    if (address.includes(':')) {
      if (address === '::1' || /^f[cd]/i.test(address) || /^fe80/i.test(address)) {
        return { valid: false, reason: 'private_ipv6' };
      }
    } else if (v4Blocked(address)) {
      return { valid: false, reason: 'private_ip_range' };
    }
  }

  return { valid: true, url: parsed.href, hostname };
}
