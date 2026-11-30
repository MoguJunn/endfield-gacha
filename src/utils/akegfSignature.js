import { validateAkegfArchive } from './akegf.js';

const EXAMPLE_PROVIDER = 'akegf-example';
// Published alongside example-signed.json. This key can only produce the test-only status.
const EXAMPLE_KEY = Object.freeze({
  provider: EXAMPLE_PROVIDER, kid: '2rcMf12ThIe68qYu1eOOSUe3X7IZOb9J1ioRx-s8Hvk', alg: 'PS256', status: 'active',
  public_key: 'MIIBojANBgkqhkiG9w0BAQEFAAOCAY8AMIIBigKCAYEArGNu6tVlgQIKKVupYxqwo9K_SMY7U-HNkmsjlAHi0tBoCbTEgEbPadfV8qo6qEiPv4Je3QxJBivSvIrxMgLZIQlwxXPdQ6JEuDGAuGPNi1z0-E04Su7KP677kBSFO5hR-c3OyeBbTTi7nyFkhLQt2PjhHRNihr6h-o0um7zuhpT7f33ir-Pv3QZmycUlcTxEP1XC10ZDFskxbMGHaSko97DRKYt7JoLL6nP7LzcCgdudNAAZjI51daa4wC7H0ltdMRQyh3eB6OyjdRtw2IJxglu4bqIxvu4JShDJcI9Y9w9nJzYvnr-DY-PJPE2Zpu8EYe8iKoyn_cQY72virB8WW4FlWsnsEPQisWSeEfg1qvPfkw8TjaBL2cAr_D-C8BcoaAjkBMoxGZwNuvVYu8W2xhwprsmM_XaiiFZmlpSm6uNqrg4-TFAciw2zytHMeE0VsXimkApXpVLpkYj5SEpjybLzVMBoB5rH-0x91LPRSc9x-LDvWj5qa-Yc_eRnXoFpAgMBAAE',
});
const KEY_ORIGIN = 'https://verify.akedata.wiki';
const RSA_BITS = new Set([2048, 3072, 4096]);
const encodeBase64Url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const decodeBase64Url = value => Uint8Array.from(atob(value.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));

export function parseAkegfSignedText(value) {
  // Parse first for grammar, then inspect the original tokens for information JSON.parse discards.
  const archive = JSON.parse(value.replace(/^\uFEFF/, ''));
  const containers = [];
  const tokens = /"[^"\\]*(?:\\[\s\S][^"\\]*)*"([ \t\r\n]*:)?|[{}[\]]/g;
  for (const match of value.matchAll(tokens)) {
    const token = match[0];
    if (token === '{') containers.push(new Set());
    else if (token === '[') containers.push(null);
    else if (token === '}' || token === ']') containers.pop();
    else {
      const name = JSON.parse(match[1] ? token.slice(0, -match[1].length) : token);
      if (/[\uD800-\uDFFF]/u.test(name)) throw new Error('isolated_surrogate');
      if (match[1]) {
        const members = containers.at(-1);
        if (members.has(name)) throw new Error('duplicate_member');
        members.add(name);
      }
    }
  }
  return archive;
}

function canonicalize(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalize(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

export function buildAkegfSignaturePayload(archive) {
  const { info, endfield } = archive;
  const unsigned = { info: Object.fromEntries(Object.entries(info).filter(([key]) => key !== 'rsa_signature')), endfield };
  return new TextEncoder().encode(`AKEGF-RSA-PSS-v1\n${canonicalize(unsigned)}`);
}

export async function verifyAkegfSignedText(source, { fetcher = globalThis.fetch, signal } = {}) {
  let archive;
  try { archive = parseAkegfSignedText(source); }
  catch (error) {
    if (error.message === 'duplicate_member' || error.message === 'isolated_surrogate') return { status: error.message };
    return { status: 'invalid_archive' };
  }
  if (archive?.info?.version === 'v1.1') return { status: 'unsigned' };
  try { validateAkegfArchive(archive); } catch { return { status: 'invalid_archive' }; }
  const provider = archive.info.export_provider;
  const [kid, signature] = archive.info.rsa_signature.split('.');
  const example = provider === EXAMPLE_PROVIDER;
  let descriptor = example && kid === EXAMPLE_KEY.kid ? EXAMPLE_KEY : null;
  if (!descriptor) {
    const url = `${KEY_ORIGIN}/v1/providers/${provider}/keys/${kid}.json`;
    try {
      const timeout = AbortSignal.timeout(10000);
      const response = await fetcher(url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
      if (response.status === 404) return { status: 'unknown_key' };
      if (!response.ok) return { status: 'directory_unavailable' };
      descriptor = await response.json();
    } catch { return { status: 'directory_unavailable' }; }
  }
  if (descriptor?.provider !== provider || descriptor.kid !== kid || descriptor.alg !== 'PS256') return { status: 'invalid_key' };
  if (descriptor.status === 'revoked') return { status: 'revoked' };
  if (descriptor.status !== 'active' || typeof descriptor.public_key !== 'string' || !/^[A-Za-z0-9_-]{1,1024}$/.test(descriptor.public_key)) return { status: 'invalid_key' };
  try {
    const subtle = globalThis.crypto.subtle;
    const der = decodeBase64Url(descriptor.public_key);
    if (encodeBase64Url(new Uint8Array(await subtle.digest('SHA-256', der))) !== kid) return { status: 'invalid_key' };
    const key = await subtle.importKey('spki', der, { name: 'RSA-PSS', hash: 'SHA-256' }, false, ['verify']);
    if (!RSA_BITS.has(key.algorithm.modulusLength)) return { status: 'invalid_key' };
    const signatureBytes = decodeBase64Url(signature);
    if (encodeBase64Url(signatureBytes) !== signature) return { status: 'bad_signature' };
    const ok = await subtle.verify({ name: 'RSA-PSS', saltLength: 32 }, key, signatureBytes, buildAkegfSignaturePayload(archive));
    return ok ? { status: example ? 'example' : 'verified', provider, kid, archive } : { status: 'bad_signature' };
  } catch { return { status: 'invalid_key' }; }
}
