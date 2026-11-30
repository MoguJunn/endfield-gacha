import { useMemo, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { getAkegfAccountScope } from '../../utils/akegfFormat.js';
import JsonReviewEditor from '../ui/JsonReviewEditor.jsx';
import RecordReviewTimeline from '../ui/RecordReviewTimeline.jsx';

export default function AkegfArchivePreview({ archive, verification, onExport, onDownloadSigned, onSave }) {
  const { t, isEnglish } = useI18n();
  const tt = (zh, en) => isEnglish ? en : zh;
  const status = verification?.status || 'unsigned';
  const [save, setSave] = useState({});
  const canReview = ['unsigned', 'verified', 'example'].includes(status);
  const messages = {
    unsigned: t('akegf.unverified'),
    verified: tt(`签名已验证 · ${verification?.provider || ''}`, `Signature verified · ${verification?.provider || ''}`),
    example: tt('官方示例验签通过 · 仅供测试', 'Official sample signature verified · Test only'),
    checking: tt('正在检索公钥并验证签名…', 'Looking up the public key and verifying the signature…'),
    unknown_key: tt('公钥尚未登记。', 'The public key is not registered.'),
    revoked: tt('此签名公钥已撤销。', 'The signing key has been revoked.'),
    bad_signature: tt('签名与档案内容不匹配。', 'The signature does not match the archive.'),
    invalid_key: tt('公钥信息与档案不匹配。', 'The public key metadata does not match the archive.'),
    directory_unavailable: tt('暂时无法访问 AKEGF 公钥目录，请稍后重试。', 'The AKEGF key directory is unavailable. Try again later.'),
    duplicate_member: tt('档案包含重复的 JSON 字段。', 'The archive contains duplicate JSON members.'),
    isolated_surrogate: tt('档案包含不完整的 Unicode 字符。', 'The archive contains an isolated Unicode surrogate.'),
    invalid_archive: tt('档案结构不符合 AKEGF v1.2。', 'The archive structure does not conform to AKEGF v1.2.'),
  };
  const events = useMemo(() => archive.endfield.flatMap(group => {
    const [region, server, uid] = getAkegfAccountScope(group);
    const account = `${t(`akegf.${region}`)} · ${server} · UID ${uid}`;
    return group.list.map(row => ({ account, pool: row.pool_name ?? row.pool_id, poolId: row.pool_id, poolType: row.pool_type,
      title: row.item_name ?? row.name_text ?? row.item_id, itemId: row.item_id,
      time: row.gacha_ts, seq: row.seq_id, rarity: row.rarity,
      detail: [row.record_type && t(`akegf.type.${row.record_type}`), t(`akegf.kind.${row.kind}`, {}, row.kind),
        row.is_free === true && t('akegf.free'), row.gift_reward_label].filter(Boolean).join(' · ') }));
  }), [archive, t]);
  const buttonClass = 'border border-yellow-500 px-3 py-2 font-semibold hover:bg-yellow-500/10';
  return <div className="space-y-4 p-4 text-sm text-slate-700 dark:text-zinc-300 sm:p-6">
    <p role={canReview || status === 'checking' ? 'status' : 'alert'} className="border border-amber-400/70 bg-amber-500/10 p-3">{messages[status]}</p>
    {canReview && <>
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={onExport} className={buttonClass}>{t('akegf.download')}</button>
        {onDownloadSigned && (status === 'verified' || status === 'example') && <button type="button" onClick={onDownloadSigned} className={buttonClass}>{tt('下载 v1.2 原档案', 'Download the original v1.2 archive')}</button>}
        {onSave && status === 'verified' && verification.canSave && <button type="button" disabled={save.busy || save.done} className={buttonClass} onClick={async () => {
          setSave({ busy: true });
          try { await onSave(); setSave({ done: true }); } catch (error) { setSave({ error: error.message }); }
        }}>{save.busy ? tt('正在保存…', 'Saving…') : save.done ? tt('已保存到私人档案', 'Saved to private archives') : tt('保存到私人档案', 'Save to private archives')}</button>}
      </div>
      {save.error && <p role="alert">{save.error}</p>}
      {status === 'verified' && verification.tooLargeToSave && <p>{tt('私人档案保存上限为 2 MiB，此档案可以查看和下载。', 'Private archives have a 2 MiB limit. This archive can be viewed and downloaded.')}</p>}
      <JsonReviewEditor value={archive} timeline={<RecordReviewTimeline events={events} />} />
    </>}
  </div>;
}
