import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { deleteAkegfArchive, listAkegfArchives, readAkegfArchive, signSavedAkegfArchive } from '../../services/dataWorkbenchService.js';
import { useAuthStore } from '../../stores';
import WorkbenchDialog from './WorkbenchDialog.jsx';

export default function WorkbenchAkegfArchives({ ownerId, onClose, onOpenArchive }) {
  const { isEnglish, formatDateTime } = useI18n();
  const tt = (zh, en) => isEnglish ? en : zh;
  const [items, setItems] = useState(null);
  const [signingConfigured, setSigningConfigured] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const request = new AbortController();
    listAkegfArchives({ expectedOwnerId: ownerId, signal: request.signal }).then(next => {
      if (!request.signal.aborted) { setItems(next.archives); setSigningConfigured(next.signingConfigured); }
    }).catch(failure => {
      if (!request.signal.aborted) setError(failure.message);
    }).finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [ownerId]);

  async function act(action) {
    setBusy(true);
    setError('');
    try { await action(); } catch (failure) { setError(failure.message); }
    finally { setBusy(false); }
  }

  return <WorkbenchDialog title={tt('AKEGF 私人档案', 'Private AKEGF archives')} onClose={onClose} busy={busy}>
    <p className="text-sm">{tt('保存的档案可重新验签、查看和下载。', 'Reverify, inspect, and download your saved archives.')}</p>
    {loading && <p role="status">{tt('正在读取…', 'Loading…')}</p>}
    {error && <p className="wb-notice wb-notice--error" role="alert">{error}</p>}
    {items?.length === 0 && <p>{tt('还没有保存的档案。', 'No saved archives.')}</p>}
    {!!items?.length && <ul className="mt-4 space-y-2">{items.map(item => <li key={item.digest} className="flex flex-wrap items-center justify-between gap-3 border border-zinc-300 p-3 dark:border-zinc-700">
      <div className="min-w-0 break-words"><strong>{item.provider}</strong><div className="text-xs">{formatDateTime(item.saved_at)} · {item.account_count} {tt('个账号', 'accounts')} · {item.record_count} {tt('条流水', 'records')}</div></div>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="wb-button" disabled={busy} onClick={() => act(async () => {
          const raw = await readAkegfArchive(item.digest, { expectedOwnerId: ownerId });
          if (useAuthStore.getState().user?.id !== ownerId) return;
          if (typeof raw !== 'string') throw new Error(tt('档案读取失败。', 'Could not read the archive.'));
          onOpenArchive(new File([raw], 'akegf-saved-v1.2.json', { type: 'application/json' }));
        })}>{tt('验签并查看', 'Verify and view')}</button>
        {signingConfigured && <button type="button" className="wb-button" disabled={busy} onClick={() => act(async () => {
          const raw = await signSavedAkegfArchive(item.digest, { expectedOwnerId: ownerId });
          if (useAuthStore.getState().user?.id !== ownerId) return;
          if (typeof raw !== 'string') throw new Error(tt('未收到签名档案。', 'No signed archive was returned.'));
          const url = URL.createObjectURL(new Blob([raw], { type: 'application/json;charset=utf-8' }));
          const link = document.createElement('a');
          link.href = url;
          link.download = 'endfield-akegf-v1.2.json';
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
        })}>{tt('本站签名下载', 'Download with site signature')}</button>}
        <button type="button" className="wb-button" disabled={busy} onClick={() => {
          if (!window.confirm(tt('删除这个私人档案？', 'Delete this private archive?'))) return;
          void act(async () => {
            await deleteAkegfArchive(item.digest, { expectedOwnerId: ownerId });
            setItems(previous => previous.filter(row => row.digest !== item.digest));
          });
        }}>{tt('删除', 'Delete')}</button>
      </div>
    </li>)}</ul>}
  </WorkbenchDialog>;
}
