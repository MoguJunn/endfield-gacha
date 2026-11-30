import { constants, createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { buildAkegfEndfieldFromHistory, validateAkegfArchive } from '../../src/utils/akegf.js';
import { buildAkegfSignaturePayload, verifyAkegfSignedText } from '../../src/utils/akegfSignature.js';
import { AKEGF_ARCHIVE_STORAGE_LIMIT } from '../../src/utils/akegfFormat.js';
import { WorkbenchError } from './dataWorkbench.js';

const TABLE = 'akegf_archives';
const METADATA = 'digest,provider,saved_at,account_count,record_count';

function fetchRegistryKey(url, options) {
  const relayOrigin = process.env.AKEGF_KEY_RELAY_ORIGIN?.trim();
  if (!relayOrigin) return fetch(url, options);

  const relay = new URL(relayOrigin);
  if (relay.protocol !== 'https:' || relay.username || relay.password || relay.pathname !== '/' || relay.search || relay.hash) {
    throw new Error('Invalid AKEGF key relay origin');
  }
  // The verifier supplies the official public key path. No archive content leaves the server.
  return fetch(new URL(new URL(url).pathname, relay).href, options);
}

export function isAkegfSigningConfigured() {
  return Boolean(process.env.AKEGF_EXPORT_PROVIDER && process.env.AKEGF_PRIVATE_KEY_PEM);
}

export async function resignAkegfArchive(source) {
  if (!isAkegfSigningConfigured()) throw new WorkbenchError('akegf_signing_unavailable', '本站签名导出尚未启用。', 503);
  const prior = await verifyAkegfSignedText(source, { fetcher: fetchRegistryKey });
  if (prior.status === 'directory_unavailable') throw new WorkbenchError('akegf_directory_unavailable', 'AKEGF 公钥目录暂时无法访问。', 503);
  if (prior.status !== 'verified') throw new WorkbenchError('akegf_source_unverified', '原档案未通过重新验签。', 422);
  return signEndfield(prior.archive.endfield);
}

export async function signAkegfHistory(history, pools, { english = false } = {}) {
  const endfield = buildAkegfEndfieldFromHistory(history, pools);
  try {
    validateAkegfArchive({ info: { version: 'v1.1' }, endfield }, { english });
  } catch (error) {
    throw new WorkbenchError('akegf_history_invalid', error.message, 422);
  }
  return signEndfield(endfield, { maxBytes: AKEGF_ARCHIVE_STORAGE_LIMIT });
}

async function signEndfield(endfield, { maxBytes = Infinity } = {}) {
  const provider = process.env.AKEGF_EXPORT_PROVIDER;
  if (provider === 'akegf-example' || !/^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$(?![\s\S])/.test(provider)) {
    throw new WorkbenchError('akegf_signing_unavailable', '本站签名配置无效。', 503);
  }
  let text;
  try {
    const key = createPrivateKey(process.env.AKEGF_PRIVATE_KEY_PEM.replace(/\\n/g, '\n'));
    if (key.asymmetricKeyType !== 'rsa' || ![2048, 3072, 4096].includes(key.asymmetricKeyDetails.modulusLength)) throw new Error('unsupported key');
    const kid = createHash('sha256').update(createPublicKey(key).export({ type: 'spki', format: 'der' })).digest('base64url');
    const archive = { info: { version: 'v1.2', export_app: 'Endfield Gacha Analyzer', export_provider: provider, export_timestamp: Date.now() },
      endfield };
    const signature = sign('sha256', buildAkegfSignaturePayload(archive), {
      key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 32,
    });
    archive.info.rsa_signature = `${kid}.${signature.toString('base64url')}`;
    text = JSON.stringify(archive);
  } catch {
    throw new WorkbenchError('akegf_signing_unavailable', '本站签名配置无效。', 503);
  }
  if (Buffer.byteLength(text) > maxBytes) {
    throw new WorkbenchError('akegf_export_too_large', '签名档案超过 2 MiB，请按账号、卡池或日期分批导出。', 413);
  }
  const result = await verifyAkegfSignedText(text, { fetcher: fetchRegistryKey });
  if (result.status === 'directory_unavailable') throw new WorkbenchError('akegf_directory_unavailable', 'AKEGF 公钥目录暂时无法访问。', 503);
  if (result.status !== 'verified') {
    throw new WorkbenchError('akegf_signing_unavailable', '本站签名公钥尚未通过 AKEGF 目录验证。', 503);
  }
  return text;
}

export async function handleAkegfArchiveRequest(db, ownerId, req, url, res) {
  const digest = url.searchParams.get('digest');
  if (digest !== null && !/^[0-9a-f]{64}$/.test(digest)) throw new WorkbenchError('akegf_invalid_digest', '档案编号无效。');
  if (req.method === 'POST' && digest) {
    const { data, error } = await db.from(TABLE).select('archive_text').eq('user_id', ownerId).eq('digest', digest).maybeSingle();
    if (error) throw error;
    if (!data) throw new WorkbenchError('akegf_archive_not_found', '没有找到该私人档案。', 404);
    return res.status(200).json({ success: true, archiveText: await resignAkegfArchive(data.archive_text) });
  }
  if (req.method === 'POST') {
    let body = req.body;
    if (typeof body === 'string') {
      if (Buffer.byteLength(body) > 2 * AKEGF_ARCHIVE_STORAGE_LIMIT + 1024) throw new WorkbenchError('akegf_archive_too_large', '档案请求过大。', 413);
      try { body = JSON.parse(body); } catch { throw new WorkbenchError('akegf_invalid_upload', '档案请求格式无效。'); }
    }
    const source = body?.archiveText;
    if (typeof source !== 'string' || !source) throw new WorkbenchError('akegf_invalid_upload', '请提供原始 AKEGF v1.2 档案。');
    if (Buffer.byteLength(source) > AKEGF_ARCHIVE_STORAGE_LIMIT) throw new WorkbenchError('akegf_archive_too_large', '私人档案最大支持 2 MiB。', 413);

    const result = await verifyAkegfSignedText(source, { fetcher: fetchRegistryKey });
    if (result.status !== 'verified') {
      const messages = {
        example: '官方示例仅供测试。', unsigned: '私人档案需要有效的 v1.2 签名。', directory_unavailable: 'AKEGF 公钥目录暂时无法访问。',
        revoked: '签名公钥已经撤销。', unknown_key: '公钥尚未登记。', bad_signature: '签名与档案内容不匹配。',
      };
      throw new WorkbenchError(`akegf_${result.status}`, messages[result.status] || '档案未通过签名验证。', result.status === 'directory_unavailable' ? 503 : 422);
    }
    const archiveDigest = createHash('sha256').update(result.archive.info.rsa_signature).digest('hex');
    const { data, error } = await db.rpc('save_akegf_archive', { p_user_id: ownerId, p_digest: archiveDigest, p_provider: result.provider, p_kid: result.kid,
      p_archive_text: source, p_account_count: result.archive.endfield.length,
      p_record_count: result.archive.endfield.reduce((total, account) => total + account.list.length, 0) });
    if (error?.message === 'akegf_archive_limit') throw new WorkbenchError('akegf_archive_limit', '私人档案已达 20 份，请先删除旧档案。', 409);
    if (error) throw error;
    return res.status(200).json({ success: true, archive: data });
  }

  if (req.method === 'GET' && digest === null) {
    const { data, error } = await db.from(TABLE).select(METADATA).eq('user_id', ownerId).order('saved_at', { ascending: false }).limit(20);
    if (error) throw error;
    return res.status(200).json({ success: true, archives: data, signingConfigured: isAkegfSigningConfigured() });
  }
  if (req.method === 'GET') {
    const { data, error } = await db.from(TABLE).select('archive_text').eq('user_id', ownerId).eq('digest', digest).maybeSingle();
    if (error) throw error;
    if (!data) throw new WorkbenchError('akegf_archive_not_found', '没有找到该私人档案。', 404);
    return res.status(200).json({ success: true, archiveText: data.archive_text });
  }
  if (req.method === 'DELETE' && digest) {
    const { error } = await db.from(TABLE).delete().eq('user_id', ownerId).eq('digest', digest);
    if (error) throw error;
    return res.status(200).json({ success: true });
  }
  throw new WorkbenchError('method_not_allowed', '档案操作无效。', 405);
}
