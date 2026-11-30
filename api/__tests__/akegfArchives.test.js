// @vitest-environment node
import { constants, createHash, generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { verifyAkegfSignedText } from '../../src/utils/akegfSignature.js';
import { handleAkegfArchiveRequest, resignAkegfArchive } from '../_lib/akegfArchives.js';

let raw, key, unsigned;
const url = new URL('https://example.invalid/api/data-workbench?mode=akegf-archives');
const ordered = value => Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(name => [name, ordered(value[name])])) : value;

beforeAll(() => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const der = publicKey.export({ type: 'spki', format: 'der' });
  const kid = createHash('sha256').update(der).digest('base64url');
  key = { provider: 'fixture', kid, status: 'active', alg: 'PS256', public_key: der.toString('base64url') };
  unsigned = { info: { version: 'v1.2', export_provider: key.provider }, endfield: [
    { uid: '000123', region: 'global', server_id: '1', list: [{ kind: 'gift_weapon' }] },
    { uid: '000123', region: 'global', server_id: '2', list: [{ kind: 'draw', pool_id: 'beginner', item_name: '测试干员',
      rarity: 6, gacha_ts: 1779999900123, seq_id: '90071992547409931' }] },
  ] };
  const signature = sign('sha256', Buffer.from(`AKEGF-RSA-PSS-v1\n${JSON.stringify(ordered(unsigned))}`), {
    key: privateKey, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32,
  });
  raw = JSON.stringify({ ...unsigned, info: { ...unsigned.info, rsa_signature: `${kid}.${signature.toString('base64url')}` } }, null, 2);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

describe('AKEGF signature and private archive', () => {
  it('verifies the contents via the fixed registry and preserves optional data', async () => {
    const fetcher = vi.fn().mockResolvedValue(Response.json(key));
    await expect(verifyAkegfSignedText(raw, { fetcher })).resolves.toMatchObject({ status: 'verified', archive: { endfield: unsigned.endfield } });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`https://verify.akedata.wiki/v1/providers/fixture/keys/${key.kid}.json`,
      expect.objectContaining({ cache: 'no-store', credentials: 'omit', redirect: 'error' }));
  });

  it('rejects tampering, equivalent duplicate keys, isolated surrogates, and revoked keys', async () => {
    const active = { fetcher: () => Promise.resolve(Response.json(key)) };
    await expect(verifyAkegfSignedText(raw.replace('90071992547409931', '90071992547409932'), active)).resolves.toEqual({ status: 'bad_signature' });
    await expect(verifyAkegfSignedText(raw.replace('"uid":', '"u\\u0069d":"000123","uid":'), active)).resolves.toEqual({ status: 'duplicate_member' });
    await expect(verifyAkegfSignedText(raw.replace('测试干员', '\\ud800'), active)).resolves.toEqual({ status: 'isolated_surrogate' });
    const revoked = { fetcher: () => Promise.resolve(Response.json({ ...key, status: 'revoked' })) };
    await expect(verifyAkegfSignedText(raw, revoked)).resolves.toEqual({ status: 'revoked' });
  });

  it('uses the authenticated owner and the exact verified text for storage', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(key)));
    const db = { rpc: vi.fn().mockResolvedValue({ data: { digest: 'digest' } }) };
    const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
    const source = `\uFEFF${raw}\r\n`;
    await handleAkegfArchiveRequest(db, 'owner', { method: 'POST', body: { user_id: 'other', archiveText: source } }, url, res);
    expect(db.rpc).toHaveBeenCalledExactlyOnceWith('save_akegf_archive', expect.objectContaining({
      p_user_id: 'owner', p_archive_text: source, p_record_count: 2, p_account_count: 2, p_provider: 'fixture', p_kid: key.kid,
    }));
    expect(res.status).toHaveBeenCalledWith(200);
  });

  it('fails without a database write when the key is unknown', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    const db = { rpc: vi.fn() };
    await expect(handleAkegfArchiveRequest(db, 'owner', { method: 'POST', body: { archiveText: raw } }, url, {}))
      .rejects.toMatchObject({ code: 'akegf_unknown_key', status: 422 });
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('queries only the configured relay key path and rejects a revoked key', async () => {
    vi.stubEnv('AKEGF_KEY_RELAY_ORIGIN', 'https://relay.example.invalid');
    const fetcher = vi.fn(async () => Response.json({ ...key, status: 'revoked' }));
    vi.stubGlobal('fetch', fetcher);
    const db = { rpc: vi.fn() };
    await expect(handleAkegfArchiveRequest(db, 'owner', { method: 'POST', body: { archiveText: raw } }, url, {}))
      .rejects.toMatchObject({ code: 'akegf_revoked', status: 422 });
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(`https://relay.example.invalid/v1/providers/fixture/keys/${key.kid}.json`,
      expect.objectContaining({ cache: 'no-store', credentials: 'omit', redirect: 'error' }));
    expect(fetcher.mock.calls[0][1]).not.toHaveProperty('body');
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it('re-signs an archive without changing records, and withholds output for an unregistered signing key', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const der = publicKey.export({ type: 'spki', format: 'der' });
    const signer = { ...key, provider: 'site-fixture', kid: createHash('sha256').update(der).digest('base64url'), public_key: der.toString('base64url') };
    vi.stubEnv('AKEGF_EXPORT_PROVIDER', signer.provider);
    vi.stubEnv('AKEGF_PRIVATE_KEY_PEM', privateKey.export({ type: 'pkcs8', format: 'pem' }));
    vi.stubGlobal('fetch', vi.fn(async path => Response.json(path.includes('/fixture/') ? key : signer)));
    const output = await resignAkegfArchive(raw);
    await expect(verifyAkegfSignedText(output)).resolves.toMatchObject({ status: 'verified', provider: signer.provider, archive: { endfield: unsigned.endfield } });

    vi.stubGlobal('fetch', vi.fn(async path => path.includes('/fixture/') ? Response.json(key) : new Response(null, { status: 404 })));
    await expect(resignAkegfArchive(raw)).rejects.toMatchObject({ code: 'akegf_signing_unavailable', status: 503 });
  });
});
