import React, { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowDownToLine, Check, Copy, MessageSquare, Users, UserRound } from 'lucide-react';
import { useAuthStore, usePersonalDataStore, usePoolStore } from '../../stores';
import { useCloudSync, usePersonalGameAccounts } from '../../hooks';
import { useSnapshotVersion } from '../../hooks/app/useSnapshotVersion.js';
import { useI18n } from '../../i18n/index.js';
import { ACCOUNT_RECOVERY_QQ_GROUP, ENGLISH_COMMUNITY_DISCORD_URL } from '../../constants/community.js';
import { characterCache } from '../../utils/characterUtils.js';
import { isGameAccountSelectionMatch, localizeGameAccountServerTag, normalizeGameAccountServerId } from '../../utils/gameAccountMetadata.js';
import { isContributorDemoUser } from '../../dev/contributorDemoMode.js';
import WorkbenchAccountEditor from './WorkbenchAccountEditor.jsx';
import WorkbenchDialog from './WorkbenchDialog.jsx';
import WorkbenchBetaBadge from '../import/WorkbenchBetaBadge.jsx';
import { isWorkbenchCatalogPool, loadWorkbenchCatalog } from './workbenchCatalog.js';
import './workbench.css';

const ImportManager = lazy(() => import('../import/ImportManager.jsx'));
const WorkbenchFileImport = lazy(() => import('./WorkbenchFileImport.jsx'));
const WorkbenchAkegfArchives = lazy(() => import('./WorkbenchAkegfArchives.jsx'));
const ImportMethodDialog = lazy(() => import('../import/ImportMethodDialog.jsx'));
const button = 'wb-button';

export default function DataWorkbenchPage(props) {
  const ownerId = useAuthStore((state) => state.user?.id);
  return <DataWorkbenchContent key={ownerId || 'guest'} {...props} />;
}

function DataWorkbenchContent({ onOpenFileImport, questionnaireReadDelayMs = 15000 }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { isEnglish, locale } = useI18n();
  const tt = (zh, en) => (isEnglish ? en : zh);
  const mobile = location.pathname.startsWith('/m/');
  const user = useAuthStore((state) => state.user);
  const authResolved = useAuthStore((state) => state.authResolved);
  const accountPhase = usePersonalDataStore(state => {
    if (state.ownerId !== user?.id) return 'loading';
    return state.hasSnapshot ? 'ready' : state.phase;
  });
  const openAuthModal = useAuthStore((state) => state.openAuthModal);
  const allPools = usePoolStore((state) => state.pools);
  const currentPoolId = usePoolStore((state) => state.currentPoolId);
  const currentGameUid = usePoolStore((state) => state.currentGameUid);
  const accounts = usePersonalGameAccounts();
  const [accountChoice, setAccountChoice] = useState('');
  const [newScope, setNewScope] = useState({ gameUid: '', serverScope: '' });
  const [accountDialog, setAccountDialog] = useState(false);
  const [confirmedScope, setConfirmedScope] = useState(null);
  const [entities, setEntities] = useState([]);
  const [catalogError, setCatalogError] = useState(false);
  const [rosterResult, setRosterResult] = useState(null);
  const [rosterRetry, setRosterRetry] = useState(0);
  const importMethod = new URLSearchParams(location.search).get('import');
  const [source, setSource] = useState(() => importMethod === 'choose' ? 'choose' : '');
  const [archiveFile, setArchiveFile] = useState(null);
  const changeSource = (next) => {
    setSource(next);
    const params = new URLSearchParams(location.search);
    if (!['choose', 'manual', 'screenshot'].includes(params.get('import'))) return;
    params.delete('import');
    navigate({ pathname: location.pathname, search: params.toString(), hash: location.hash }, { replace: true, state: location.state });
  };
  const [dirty, setDirty] = useState(false);
  const [startRequest, setStartRequest] = useState('');
  const requestedEntry = startRequest || (['manual', 'screenshot'].includes(importMethod) ? importMethod : '');
  const [groupCopyStatus, setGroupCopyStatus] = useState('');
  const { refreshPersonalData } = useCloudSync({ showToast: () => {} });
  const scopes = useMemo(
    () => accountPhase !== 'ready' ? [] : accounts
        .map((account) => ({
          gameUid: String(account.gameUid || account.game_uid || ''),
          serverScope: String(
            account.serverScope || account.server_scope || normalizeGameAccountServerId(account) || ''
          ),
          name: account.nickName || account.nick_name || account.gameUid,
          serverTag: account.serverTag,
        }))
        .filter((account) => account.gameUid && account.serverScope),
    [accounts, accountPhase]
  );
  const choices = useMemo(() => {
    const available = [...scopes];
    if (
      confirmedScope &&
      !available.some(
        (account) => account.gameUid === confirmedScope.gameUid && account.serverScope === confirmedScope.serverScope
      )
    )
      available.push(confirmedScope);
    return available.map((account) => ({ ...account, key: JSON.stringify([account.gameUid, account.serverScope]) }));
  }, [scopes, confirmedScope]);
  const selectedKey =
    accountChoice ||
    (confirmedScope ? JSON.stringify([confirmedScope.gameUid, confirmedScope.serverScope]) : null) ||
    choices.find((account) => isGameAccountSelectionMatch(account, currentGameUid))?.key ||
    choices[0]?.key ||
    'new';
  const selected = choices.find((account) => account.key === selectedKey);
  const selectedUid = selected?.gameUid;
  const selectedServer = selected?.serverScope;
  const scope = useMemo(
    () => (selectedUid ? { gameUid: selectedUid, serverScope: selectedServer } : confirmedScope),
    [selectedUid, selectedServer, confirmedScope]
  );
  const accountPools = useMemo(() => (allPools || []).filter(isWorkbenchCatalogPool), [allPools]);
  const catalogVersion = useSnapshotVersion()?.catalogVersion || '';
  const previousCatalogVersion = React.useRef(catalogVersion);
  const previousRosterRetry = React.useRef(rosterRetry);
  const accountPoolKey = JSON.stringify(accountPools.map(pool => [pool.id, pool.updated_at]).sort());
  const currentRoster = rosterResult?.version === catalogVersion && rosterResult.source === accountPoolKey && rosterResult.retry === rosterRetry ? rosterResult : null;
  const pools = currentRoster?.pools || accountPools;
  const rosterError = currentRoster?.error || '';
  const catalogReady = Boolean(currentRoster?.pools?.length);
  // 首次读取、重算和失败都不能证明用户没有账号。保留入口，直到当前用户的快照可用。
  const waitingForAccounts = !scope && accountPhase !== 'ready';
  const accountDialogOpen = accountDialog || Boolean(requestedEntry && !source && !scope && !waitingForAccounts);
  const canLoadCatalog = Boolean(user && !isContributorDemoUser(user));
  useEffect(() => {
    if (!canLoadCatalog) return undefined;
    let active = true;
    const forceRefresh = previousRosterRetry.current !== rosterRetry ||
      Boolean(previousCatalogVersion.current && previousCatalogVersion.current !== catalogVersion);
    previousRosterRetry.current = rosterRetry;
    previousCatalogVersion.current = catalogVersion;
    loadWorkbenchCatalog(accountPools, { version: catalogVersion, forceRefresh })
      .then(next => { if (active) setRosterResult({ source: accountPoolKey, version: catalogVersion, retry: rosterRetry, pools: next }); })
      .catch(failure => { if (active) setRosterResult({ source: accountPoolKey, version: catalogVersion, retry: rosterRetry, error: failure.message }); });
    return () => { active = false; };
  }, [accountPools, accountPoolKey, canLoadCatalog, catalogVersion, rosterRetry]);

  // Refreshing analysis may temporarily clear its account manifest. Keep the
  // explicitly displayed editing scope until the user chooses another account.
  if (selectedUid && !confirmedScope) {
    setConfirmedScope({ gameUid: selectedUid, serverScope: selectedServer });
  }

  useEffect(() => {
    let active = true;
    characterCache
      .load()
      .then(() => {
        if (active) setEntities(characterCache.getAll());
      })
      .catch(() => {
        if (active) setCatalogError(true);
      });
    return () => {
      active = false;
    };
  }, []);
  const fileImport = () => {
    setStartRequest('');
    if (onOpenFileImport) {
      changeSource('');
      onOpenFileImport();
    } else changeSource('file');
  };
  const finishStartRequest = () => {
    setStartRequest('');
    changeSource('');
  };
  const startWorkbench = (entry) => {
    changeSource('');
    setStartRequest(entry);
  };
  const cancelAccountDialog = () => {
    setAccountDialog(false);
    if (!scope && requestedEntry) finishStartRequest();
  };
  const refresh = () => refreshPersonalData(user, { kind: 'mutation', reason: 'data_workbench_saved' });
  const confirmLeave = () =>
    !dirty ||
    window.confirm(tt('尚有待提交草稿或未保存修改。当前变化会按原账号和区服保留 24 小时。确定切换或离开吗？',
      'Unsaved changes will be kept for this account and server for 24 hours. Switch accounts or leave?'));
  const copyFeedbackGroup = async () => {
    try {
      await navigator.clipboard.writeText(ACCOUNT_RECOVERY_QQ_GROUP);
      setGroupCopyStatus('copied');
    } catch {
      setGroupCopyStatus('failed');
    }
  };
  const accountHeader = <div className="wb-account-bar">
    <label className="wb-account-label">
      <span className="wb-account-icon"><UserRound size={19} /></span>
      <span className="wb-account-caption">{tt('游戏账号与区服', 'Game account and server')}</span>
      <select className="wb-account-select" aria-label={tt('补录所属账号与区服', 'Account and server for these records')} value={selectedKey} onChange={event => {
        if (event.target.value === 'new') { setAccountDialog(true); return; }
        if (!confirmLeave()) return;
        setDirty(false); setAccountChoice(event.target.value);
        const next = choices.find(account => account.key === event.target.value);
        setConfirmedScope(next ? { gameUid: next.gameUid, serverScope: next.serverScope } : null);
      }}>
        {choices.map(account => <option key={account.key} value={account.key}>{account.name} · {account.gameUid} · {localizeGameAccountServerTag(account.serverTag, locale) || account.serverScope}</option>)}
        <option value="new">{tt('填写尚无记录的账号', 'Enter an account with no records')}</option>
      </select>
    </label>
    <button className="wb-text-button" onClick={() => setAccountDialog(true)}>＋ {tt('添加账号', 'Add account')}</button>
  </div>;
  return (
    <div
      className={`wb-page ${mobile ? 'wb-page--mobile flex-1 overflow-y-auto' : ''}`}
    >
      <header className="wb-page-header">
        <div className="wb-page-title"><h1>{tt('手动导入／修改', 'Import and correct records')}</h1><WorkbenchBetaBadge /></div>
        <nav className="wb-page-actions" aria-label={tt('导入方式', 'Import method')}>
          <button className="wb-button" disabled={!user} onClick={() => setSource('choose')}><ArrowDownToLine size={15} /> {tt('选择导入方式', 'Choose import method')}</button>
          {user && <button type="button" className="wb-button" onClick={() => setSource('akegf')}>{tt('AKEGF 私人档案', 'Private AKEGF archives')}</button>}
        </nav>
      </header>
      <section className="wb-beta-notice" aria-label={tt('测试版说明与反馈', 'Beta information and feedback')}>
        <div className="wb-beta-copy">
          <p>{tt('此功能正在测试中。遇到识别、数据或操作问题，欢迎提交工单或加群反馈。',
            'This feature is in beta. Report recognition, data or interaction issues through a support ticket or the community.')}</p>
          <small>{tt('反馈时请附上问题截图和操作步骤。', 'Please include a screenshot and the steps to reproduce the issue.')}</small>
        </div>
        <div className="wb-beta-actions">
          <Link className="wb-button" onClick={event => { if (!confirmLeave()) event.preventDefault(); }}
            to={{ pathname: mobile ? '/m/tickets' : '/tickets', search: `?poolId=${encodeURIComponent(currentPoolId || '')}` }}>
            <MessageSquare size={15} />{tt('提交工单', 'Submit a ticket')}
          </Link>
          {isEnglish ? <a className="wb-button" href={ENGLISH_COMMUNITY_DISCORD_URL} target="_blank" rel="noreferrer">
            <Users size={15} />Discord feedback
          </a> : <button type="button" className="wb-button" onClick={copyFeedbackGroup}>
            {groupCopyStatus === 'copied' ? <Check size={15} /> : <Copy size={15} />}
            加群反馈 · QQ {ACCOUNT_RECOVERY_QQ_GROUP}
          </button>}
        </div>
        {!isEnglish && <small className="wb-beta-group-hint" role={groupCopyStatus ? 'status' : undefined}>
          {groupCopyStatus === 'copied' ? '群号已复制，在 QQ 中搜索群号并申请加入即可反馈。'
            : groupCopyStatus === 'failed' ? `复制失败，请在 QQ 中搜索群号 ${ACCOUNT_RECOVERY_QQ_GROUP} 并申请加入。`
              : '点击加群反馈可复制群号，在 QQ 中搜索群号并申请加入。'}
        </small>}
      </section>
      <p className="wb-notice" role="note" aria-label={tt('统计范围说明', 'Statistics eligibility')}>
        {tt('手动修改和已保存的补录会展示在你的个人分析中；资料缺失的数量、出率和保底保留为未知。发生手动添加或修改的账号、区服、卡池整池不参与全服统计。跨池修改排除原池和目标池；删除、重新导入或撤回不会恢复全服统计资格。',
          'Manual edits and saved supplements appear in your personal analysis. Missing counts, rates and pity remain unknown. The affected game account, server and banner are excluded from community statistics. Moving a record excludes both banners; deleting, reimporting or reverting does not restore community eligibility.')}
      </p>
      {!user && !authResolved ? <p role="status">{tt('正在确认登录状态…', 'Checking sign-in status…')}</p> : !user ? (
        <section className="wb-surface p-6">
          <p>{tt('登录后可按账号保存草稿及补录。', 'Sign in to save drafts and supplements to your account.')}</p>
          <button className={button} onClick={() => openAuthModal()}>
            {tt('登录', 'Sign in')}
          </button>
        </section>
      ) : isContributorDemoUser(user) ? (
        <p className="border p-4">{tt('演示账号不写入个人补录，请登录自己的账号使用。', 'Sign in with your own account to add records. The demo account cannot save them.')}</p>
      ) : (
        <section id="manual-workbench" className="wb-manual">
          {waitingForAccounts && <div className="wb-surface p-6">
            {accountPhase === 'error' ? <p role="alert">{tt('游戏账号读取失败，请重试。', 'Could not load your game accounts. Please retry.')}</p>
              : <p role="status">{accountPhase === 'building'
                ? tt('正在准备账号数据，稍后可重新检查。', 'Your account data is being prepared. Check again shortly.')
                : tt('正在读取游戏账号与区服…', 'Loading game accounts and servers…')}</p>}
            {['building', 'error'].includes(accountPhase) && <button className="wb-button" onClick={() => refreshPersonalData(user, { kind: 'explicit', reason: 'workbench_accounts_retry' })}>{tt('重试', 'Retry')}</button>}
          </div>}
          {!scope && !waitingForAccounts && <>{accountHeader}
            <div className="wb-surface p-6"><p>{tt('先选择补录所属的游戏账号与区服。', 'Select the game account and server for these records.')}</p><button className="wb-button wb-button--primary" onClick={() => setAccountDialog(true)}>{tt('填写账号', 'Enter account')}</button></div>
          </>}
          {accountDialogOpen && (
            <WorkbenchDialog title={tt('添加游戏账号', 'Add game account')} onClose={cancelAccountDialog} description={tt('补录和草稿会按账号、区服分别保存。', 'Records and drafts are saved separately for each account and server.')}
              footer={<>
                <button className="wb-button" onClick={cancelAccountDialog}>{tt('取消', 'Cancel')}</button>
                <button className="wb-button wb-button--primary" disabled={!newScope.gameUid.trim() || !newScope.serverScope.trim()}
                  onClick={() => {
                    if (!confirmLeave()) return;
                    const next = { gameUid: newScope.gameUid.trim(), serverScope: newScope.serverScope.trim() };
                    setConfirmedScope(next);
                    setAccountChoice(JSON.stringify([next.gameUid, next.serverScope]));
                    setDirty(false);
                    setAccountDialog(false);
                  }}>{tt('确认账号与区服', 'Confirm account and server')}</button>
              </>}>
            <div className="wb-new-account wb-field-grid">
              <label className="text-sm">
                {tt('游戏 UID', 'Game UID')}
                <input
                  className="wb-input"
                  maxLength={160}
                  value={newScope.gameUid}
                  onChange={(event) => {
                    setNewScope((previous) => ({ ...previous, gameUid: event.target.value }));
                  }}
                />
              </label>
              <label className="text-sm">
                {tt('区服', 'Server')}
                <select
                  className="wb-input"
                  value={newScope.serverScope}
                  onChange={(event) => {
                    setNewScope((previous) => ({ ...previous, serverScope: event.target.value }));
                  }}
                >
                  <option value="">{tt('请选择', 'Select a server')}</option>
                  <option value="1">{tt('国服 · 官方', 'CN · Official')}</option>
                  <option value="bilibili">{tt('国服 · 哔哩哔哩', 'CN · Bilibili')}</option>
                  <option value="2">{tt('国际服 · 亚洲', 'Global · Asia')}</option>
                  <option value="3">{tt('国际服 · 欧美', 'Global · Americas / Europe')}</option>
                </select>
              </label>
            </div>
            </WorkbenchDialog>
          )}
          {catalogError && <p role="alert">{tt('角色目录加载失败，请刷新后重试。草稿仍可保留。', 'Could not load the character catalog. Refresh to retry. Your draft is kept.')}</p>}
          {rosterError ? <div className="wb-notice" role="alert">{tt(rosterError, 'Could not load banner rosters.')}<button className="wb-button" onClick={() => setRosterRetry(value => value + 1)}>{tt('重新读取卡池名单', 'Retry loading rosters')}</button></div>
            : !catalogReady && <p role="status">{tt('正在读取完整卡池名单…', 'Loading banner rosters…')}</p>}
          {scope && (
            <WorkbenchAccountEditor
              key={JSON.stringify([user.id, scope.gameUid, scope.serverScope])}
              ownerId={user.id}
              scope={scope}
              pools={pools}
              entities={entities}
              currentPoolId={currentPoolId}
              onRefresh={refresh}
              onDirtyChange={setDirty}
              accountHeader={accountHeader}
              autoPromptEnabled={!source && !accountDialogOpen && catalogReady}
              catalogReady={catalogReady}
              startRequest={requestedEntry}
              onStartHandled={finishStartRequest}
              questionnaireReadDelayMs={questionnaireReadDelayMs}
            />
          )}
        </section>
      )}
      <Suspense fallback={<p role="status">{tt('正在加载导入模块…', 'Loading import tools…')}</p>}>
        {/* 身份恢复会按账号重建工作台，完成前不接收无法跨账号保留的文件。 */}
        {source === 'choose' && (authResolved || user) && <ImportMethodDialog onClose={() => changeSource('')} onOfficial={() => { setStartRequest(''); changeSource('official'); }}
          onFile={fileImport} onManual={() => startWorkbench('manual')} onScreenshot={() => startWorkbench('screenshot')} />}
        {source === 'official' && (
          <ImportManager
            isOpen
            onClose={() => setSource('')}
            onImportComplete={refresh}
            onOpenFileImport={fileImport}
          />
        )}
        {source === 'akegf' && user && <WorkbenchAkegfArchives ownerId={user.id} onClose={() => setSource('')}
          onOpenArchive={file => { setArchiveFile(file); setSource('file'); }} />}
        {source === 'file' && <WorkbenchFileImport initialFile={archiveFile} onClose={() => { setSource(''); setArchiveFile(null); }} />}
      </Suspense>
    </div>
  );
}
