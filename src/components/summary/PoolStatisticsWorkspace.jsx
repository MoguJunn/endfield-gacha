import React, { useEffect, useMemo, useState } from 'react';
import { BarChart3, Cloud, ListFilter, RefreshCw, User, Clock3, Users, Gift, BookOpen, ArrowUpRight } from 'lucide-react';
import { useI18n } from '../../i18n/index.js';
import { useTheme } from '../../contexts/ThemeContext';
import { useAppStore, useAuthStore, usePoolStore } from '../../stores/index.js';
import { loadPersonalStatistics, loadPublicStatistics as readStats } from '../../services/scheduledStatisticsService.js';
import { resolvePoolCapabilities } from '../../utils/poolCapabilities.js';
import { getStatisticsGroup, getStatisticsGroupPools, normalizeStatisticsPool } from '../../../shared/statisticsScopes.js';
import StatisticsPoolList from './StatisticsPoolList.jsx';
import ScopedLegacyStatisticsPanel from './ScopedLegacyStatisticsPanel.jsx';
import PoolObservationCharts from './PoolObservationCharts.jsx';
import PoolTargetPrediction from './PoolTargetPrediction.jsx';
import { useSnapshotVersion } from '../../hooks/app/useSnapshotVersion.js';
import { mergePoolCollections } from '../../services/poolReadService.js';
import GameAccountPicker from '../pool/GameAccountPicker.jsx';
import StatisticsInfo from './StatisticsInfo.jsx';
import '../home/homeLandingDemo.css';
import '../ui/experienceFoundation.css';
import './poolStatisticsWorkspace.css';

const EMPTY_PRIVATE_DATA = { data: null, error: false, meta: null };

// Public filters survive sign-in. Private results must unmount on every owner change.
export default function PoolStatisticsWorkspace({ lockedDataSource = null, mobile = false, overview = null, initialPoolId = null, onOpenPool }) {
  const user = useAuthStore((state) => state.user);
  const [sourceChoice, setSourceChoice] = useState('global');
  const source = lockedDataSource || sourceChoice;
  const sessionKey = source === 'global' ? 'global' : `local:${user?.id || 'guest'}`;
  return <StatisticsSession key={sessionKey} user={user} source={source} mobile={mobile}
    sourceLocked={Boolean(lockedDataSource)} onSourceChange={setSourceChoice} overview={overview}
    initialPoolId={initialPoolId} onOpenPool={onOpenPool} />;
}

function StatisticsSession({ user, source, mobile, sourceLocked, onSourceChange, overview, initialPoolId, onOpenPool }) {
  const { isEnglish, locale } = useI18n();
  const { isDark } = useTheme();
  const t = (zh, en) => isEnglish ? en : zh;
  const openAuthModal = useAuthStore((state) => state.openAuthModal);
  const storedPools = usePoolStore((state) => state.pools);
  const currentPoolId = usePoolStore((state) => state.currentPoolId);
  const versions = useSnapshotVersion(source === 'local' ? user?.id : '');
  const catalogVersion = versions?.catalogVersion;
  const countsVersion = versions?.public?.pool_counts;
  const personalVersion = versions?.personal?.statistics;
  const overviewMeta = useAppStore((state) => state.globalStats?.meta);
  const overviewCatalogMeta = useAppStore((state) => state.globalStats?.characterCatalog?.meta);
  const fetchGlobalStats = useAppStore((state) => state.fetchGlobalStats);
  const [catalog, setCatalog] = useState({ pools: [], error: false });
  const [scopeChoice, setScopeChoice] = useState(() => source === 'global' && /^[\w-]{1,160}$/u.test(initialPoolId || '')
    ? { kind: 'pool', poolId: initialPoolId } : null);
  const [accountKey, setAccountKey] = useState('');
  const [globalCounts, setGlobalCounts] = useState({});
  const [tab, setTab] = useState('observed');
  const [refresh, setRefresh] = useState(0);
  const [forcedRefresh, setForcedRefresh] = useState(-1);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshMessage, setRefreshMessage] = useState('');
  const forceRefresh = forcedRefresh === refresh;
  const [privateResponse, setPrivateData] = useState(EMPTY_PRIVATE_DATA);
  const [globalData, setGlobalData] = useState({ scopeKey: null, data: null, error: false });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [openedAt] = useState(() => Date.now());
  const privateData = privateResponse;
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([readStats('pools', controller.signal, null, { forceRefresh }), source === 'global' ? readStats('pool_counts', controller.signal, null, { forceRefresh }).catch(() => null) : null]).then(([result, counts]) => {
      if (controller.signal.aborted) return;
      const pools = result.data?.pools;
      setCatalog(previous => previous.pools === pools && !previous.error ? previous
        : { pools: Array.isArray(pools) ? pools : [], error: !Array.isArray(pools) });
      if (source === 'global' && counts?.data?.counts) setGlobalCounts(counts.data.counts);
      if (!pools?.length) setRefreshing(false);
    }).catch(() => { if (!controller.signal.aborted) { setCatalog((old) => ({ ...old, error: true })); setRefreshing(false); } });
    return () => controller.abort();
  }, [refresh, source, forceRefresh, catalogVersion, countsVersion]);
  useEffect(() => {
    if (source !== 'local' || !user?.id) return undefined;
    const controller = new AbortController();
    loadPersonalStatistics(controller.signal, { ownerId: user.id, checkVersion: forceRefresh, forceRefresh }).then((result) => {
      if (result.meta?.ownerId !== user.id || result.meta?.truncated) {
        throw new Error('Incomplete or mismatched account history');
      }
      if (!controller.signal.aborted) {
        setPrivateData(previous => previous.data === result.data && previous.meta === result.meta && !previous.error
          ? previous : { data: result.data, meta: result.meta, error: false });
        if (forceRefresh) setRefreshMessage(result.meta?.stale || !result.data ? 'pending' : 'ready');
      }
    }).catch(() => { if (!controller.signal.aborted) { setPrivateData((old) => ({ ...old, error: true })); setRefreshMessage('failed'); } })
      .finally(() => { if (!controller.signal.aborted) setRefreshing(false); });
    return () => controller.abort();
  }, [source, user?.id, refresh, personalVersion, forceRefresh]);
  const pools = useMemo(() => {
    return mergePoolCollections(catalog.pools, source === 'local' ? [...storedPools, ...(privateData.data?.pools || [])] : [])
      .map(normalizeStatisticsPool).filter((pool) => !/^(?:__)?group_/.test(String(pool.id)));
  }, [catalog.pools, storedPools, source, privateData.data?.pools]);
  const accounts = privateData.data?.accounts || [];
  const selectedAccountKey = accounts.some((account) => account.key === accountKey) ? accountKey : '';
  const personalScope = privateData.data?.scopes?.[selectedAccountKey];
  const availablePools = useMemo(() => source === 'local' && personalScope ? pools.filter((pool) => personalScope[pool.id]?.total > 0) : pools,
    [source, pools, personalScope]);
  const defaultPool = availablePools.find((pool) => pool.id === currentPoolId)
    || availablePools.find((pool) => pool.type === 'limited' && new Date(pool.start_time || 0).getTime() <= openedAt) || availablePools[0];
  const pool = scopeChoice?.kind === 'pool' ? pools.find((item) => item.id === scopeChoice.poolId) : defaultPool;
  const group = scopeChoice?.kind === 'group' ? getStatisticsGroup(scopeChoice.groupKey) : null;
  const scope = group ? scopeChoice : { kind: 'pool', poolId: pool?.id || (scopeChoice?.kind === 'pool' ? scopeChoice.poolId : '') };
  const poolId = scope.kind === 'pool' ? scope.poolId : '';
  const groupKey = group?.key || '';
  const scopeKey = group ? `group:${groupKey}` : `pool:${poolId}`;
  const scopeVersion = versions?.public?.[scopeKey];
  const overviewVersion = versions?.public?.global_summary;
  const overviewCatalogVersion = versions?.public?.character_catalog;
  const selectScope = (nextScope) => {
    setRefreshing(false); setRefreshMessage('');
    setScopeChoice(nextScope);
    if (tab === 'theory' && nextScope.kind === 'group') setTab('observed');
  };
  useEffect(() => {
    if (source !== 'global' || tab === 'overview' || (!poolId && !groupKey)) return undefined;
    const controller = new AbortController();
    const requestScope = groupKey ? { kind: 'group', groupKey } : { kind: 'pool', poolId };
    readStats(groupKey ? 'group_statistics' : 'pool_observations', controller.signal, requestScope, { forceRefresh }).then((result) => {
      if (!controller.signal.aborted) {
        setGlobalData(previous => previous.scopeKey === scopeKey && previous.data === result.data && !previous.error
          ? previous : { scopeKey, data: result.data, error: !result.data });
        if (forceRefresh) setRefreshMessage(result.data?.meta?.stale || !result.data?.observations ? 'pending' : 'ready');
      }
    }).catch(() => { if (!controller.signal.aborted) { setGlobalData({ scopeKey, data: null, error: true, refresh }); setRefreshMessage('failed'); } })
      .finally(() => { if (!controller.signal.aborted) setRefreshing(false); });
    return () => controller.abort();
  }, [source, tab, poolId, groupKey, scopeKey, refresh, forceRefresh, scopeVersion]);
  useEffect(() => {
    if (source !== 'global' || tab !== 'overview') return undefined;
    let active = true;
    Promise.resolve(fetchGlobalStats(forceRefresh)).then(result => {
      if (active && forceRefresh) setRefreshMessage(!result || result.meta?.stale || result.meta?.status !== 'ready'
        || !result.characterCatalog || result.characterCatalog.meta?.status === 'stale' ? 'pending' : 'ready');
    }).catch(() => { if (active) setRefreshMessage('failed'); })
      .finally(() => { if (active) setRefreshing(false); });
    return () => { active = false; };
  }, [source, tab, refresh, fetchGlobalStats, forceRefresh, overviewVersion, overviewCatalogVersion]);
  const localGroup = privateData.data?.groupScopes?.[selectedAccountKey]?.[groupKey];
  const localStats = group ? localGroup?.observations : personalScope?.[poolId];
  const hasGlobalResponse = globalData.scopeKey === scopeKey;
  const stats = source === 'local' ? localStats : hasGlobalResponse ? globalData.data?.observations : null;
  const legacy = source === 'local' ? group ? localGroup?.legacy : privateData.data?.legacyScopes?.[selectedAccountKey]?.[poolId]
    : hasGlobalResponse ? globalData.data?.legacy : null;
  const poolPullCounts = Object.fromEntries(Object.entries(personalScope || {}).map(([id, value]) => [id, value.total]));
  const freshness = source === 'global' ? tab === 'overview' ? overviewMeta : hasGlobalResponse ? globalData.data?.meta : null : privateData.meta;
  const capabilities = resolvePoolCapabilities(pool);
  const weapon = group ? group.entityType === 'weapon' : capabilities.entityType === 'weapon';
  const canPredict = !group && pool?.up_character && ['limited', 'limited_character', 'weapon', 'limited_weapon'].includes(pool.type);
  const error = catalog.error || (source === 'local' ? privateData.error : hasGlobalResponse && globalData.error);
  const updatedAt = freshness?.updatedAt;
  const poolName = (item) => isEnglish ? item.name_en || item.name || item.id : item.name || item.id;
  const date = (value) => value ? new Date(value).toLocaleString(locale) : '—';
  const scopeName = group ? t(group.name, group.nameEn) : pool ? poolName(pool) : '—';
  const memberPools = group ? getStatisticsGroupPools(pools, group.key) : pool ? [pool] : [];
  const members = group ? stats?.members || [] : pool ? [{ id: pool.id, name: pool.name, nameEn: pool.name_en, total: stats?.total }] : [];
  const guest = source === 'local' && !user;
  const eligibilityNote = source === 'local' ? t('我的数据包含手动修改和已保存的补录；缺少完整明细时，只展示已知结果，无法核实的间隔与出率保持未知。',
    'My data includes manual edits and saved supplements. Incomplete history shows known results; unverifiable intervals and rates remain unknown.')
    : t('手动添加或修改会使该游戏账号、区服、卡池整池退出全服统计；其他账号和区服不受影响。删除、重新导入或撤回不会恢复全服统计资格。个人分析仍保留这些资料。',
      'Manual changes exclude the affected game account, server and banner from community statistics. Other accounts and servers are unaffected. Deleting, reimporting or reverting does not restore community eligibility. Personal analysis retains this data.');
  const refreshResults = () => { setRefreshing(true); setRefreshMessage(''); setForcedRefresh(refresh + 1); setRefresh(value => value + 1); };
  return <div className="experience-ui hl-theme ex-integrated" data-theme={isDark ? 'dark' : 'light'} data-variant={mobile ? 'mobile' : 'desktop'} data-source={source}>
    <div className="ex-main ex-workspace-grid">
      <aside className="ex-sidebar" aria-label={t('统计筛选', 'Statistics filters')}>
        <div className="ex-sidebar-heading"><h2><ListFilter size={16} />{t('统计范围', 'Statistics scope')}</h2>
          <button className="ex-sidebar-toggle" aria-expanded={filtersOpen} aria-controls="statistics-filter-fields" onClick={() => setFiltersOpen(!filtersOpen)}>{filtersOpen ? t('收起', 'Hide') : t('展开', 'Show')}</button></div>
        <div id="statistics-filter-fields" className={`ex-sidebar-fields ${filtersOpen ? 'is-open' : ''}`}>
          <section className="ex-sidebar-section"><h3>{source === 'global' ? <Cloud size={15} /> : <User size={15} />}{t('数据来源', 'Data source')}</h3>
            {sourceLocked ? <p className="ex-source-label">{source === 'global' ? t('全服真实记录', 'Community records') : t('我的真实记录', 'My records')}</p> : <div className="ex-sidebar-options">
              <button aria-pressed={source === 'global'} onClick={() => onSourceChange('global')}>{t('全服数据', 'Community')}</button><button aria-pressed={source === 'local'} onClick={() => onSourceChange('local')}>{t('我的数据', 'My records')}</button></div>}
          </section>
          <section className="ex-sidebar-section space-y-2" aria-label={t('账号与结果更新', 'Account and result updates')}>
            <GameAccountPicker accounts={source === 'local' ? accounts : []} value={selectedAccountKey} locale={locale} disabled={source === 'global' || guest}
              allLabel={source === 'global' ? t('全部贡献账号（匿名聚合）', 'All contributing accounts') : t('我的全部游戏账号', 'All my game accounts')}
              onChange={value => { setAccountKey(value); if (scopeChoice?.kind !== 'group') setScopeChoice(null); }} />
            <button type="button" className="ex-refresh" disabled={refreshing || guest} aria-busy={refreshing} onClick={refreshResults}>
              <RefreshCw className={refreshing ? 'animate-spin' : ''} size={14} />{refreshing ? t('正在获取…', 'Refreshing…') : t('获取最新结果', 'Get latest results')}</button>
            {refreshMessage && <p role="status" className="ex-sidebar-hint">{refreshMessage === 'failed' ? t('获取失败，请重试。', 'Refresh failed. Please retry.') : refreshMessage === 'pending'
              ? t('已获取当前结果，后台仍在更新。', 'Current results loaded; the background update is pending.') : t('已获取最新结果。', 'Latest results loaded.')}</p>}
          </section>
          <StatisticsPoolList pools={pools} counts={source === 'local' ? poolPullCounts : { ...globalCounts, ...(stats && !group ? { [poolId]: stats.total } : {}) }}
            scope={scope} onSelect={selectScope} locale={locale} t={t} />
        </div>
      </aside>
      <div className="ex-workspace-content">
        <header className="ex-heading ex-report-heading"><div className="ex-heading-icon"><BarChart3 size={22} /></div><div><span className="ex-report-eyebrow">{t('寻访数据档案', 'RECRUITMENT ARCHIVE')}</span><h1>{t('分卡池详细统计', 'Banner detail statistics')}</h1></div><span className="ex-report-source">{source === 'global' ? <Cloud size={14} /> : <User size={14} />}{source === 'global' ? t('全服数据', 'Community') : t('我的数据', 'My records')}<StatisticsInfo label={t('统计范围说明', 'Statistics eligibility')}>{eligibilityNote}</StatisticsInfo></span></header>
        <nav className="ex-tabs" aria-label={t('统计内容', 'Statistics content')}>
          {mobile && overview && <button aria-pressed={tab === 'overview'} onClick={() => setTab('overview')}>{t('概览与图鉴', 'Overview & catalog')}</button>}
          <button aria-pressed={tab === 'observed'} onClick={() => setTab('observed')}>{mobile ? t('观测', 'Observed') : t('真实记录图表', 'Record statistics')}</button><button aria-pressed={tab === 'theory'} disabled={Boolean(group)} title={group ? t('请选择具体卡池查看理论预测', 'Select a banner for theoretical prediction') : undefined} onClick={() => setTab('theory')}>{t('理论预测', 'Theoretical prediction')}</button>
          {!mobile && overview && <button aria-pressed={tab === 'overview'} onClick={() => setTab('overview')}>{t('综合概览与图鉴', 'Overview and catalog')}</button>}
        </nav>
        {source === 'global' && pool && !group && onOpenPool && <button type="button" className="ex-refresh"
          onClick={() => onOpenPool(pool.id)}>{t('卡池详情', 'Banner details')}</button>}
        {!guest && <div className="ex-freshness" role="status">
          <span><Clock3 size={12} aria-hidden="true" />{tab === 'overview' && source === 'global' ? t('概览更新于', 'Overview updated') : t('更新于', 'Updated')} {date(freshness?.updatedAt)}</span>
          {tab === 'overview' && source === 'global' && <span>{t('图鉴更新于', 'Catalog updated')} {date(overviewCatalogMeta?.updatedAt)}</span>}
          <StatisticsInfo label={t('更新说明', 'About updates')}>{freshness?.source === 'local-snapshot' ? t('本地计算预览', 'Local snapshot preview') : t('结果变化时更新', 'Updates when results change')}</StatisticsInfo>
          {freshness?.stale && <span>{t('正在等待后台更新，当前展示上次结果', 'Awaiting background update; showing the previous result')}</span>}
        </div>}
        {tab === 'overview' ? <React.Fragment>{overview(source, privateData.data)}</React.Fragment> : tab === 'theory' ? canPredict ? <PoolTargetPrediction key={poolId} weapon={weapon} targetName={pool.up_character} t={t} /> : <p className="ex-state">{t('该卡池的目标预测规则尚未接入，真实记录图表仍可查看。', 'Target prediction is not available for this banner; recorded statistics remain available.')}</p> : guest ?
          <div className="ex-state"><p>{t('登录后读取你已保存的账号与抽卡记录。', 'Sign in to read your saved accounts and pull history.')}</p><button className="ex-primary" onClick={openAuthModal}>{t('登录', 'Sign in')}</button></div> : error ?
          <div className="ex-state" role="alert"><p>{t('统计读取失败，请稍后重试。', 'Statistics could not be loaded. Please retry.')}</p><button disabled={refreshing} onClick={refreshResults}>{t('重试', 'Retry')}</button></div> : !stats ?
          <p className="ex-state" role="status">{source === 'local' && privateData.data && accounts.length === 0 ? t('尚未导入记录。请先从个人卡池分析导入。', 'No saved records. Import history from personal banner analysis first.') : source === 'local' && personalScope && !availablePools.length ? t('此账号暂无有效抽取记录，直接赠送不计入抽取统计。', 'No valid pull records for this account. Direct gifts are excluded from pull statistics.') : freshness?.availability === 'building' ? t('此卡池正在等待后台首次计算，完成后自动显示。', 'This banner is queued for its first calculation. Results will appear automatically.') : t('正在读取统计结果…', 'Loading statistics…')}</p> : <>
            <section key={`summary:${scopeKey}:${selectedAccountKey}`} className="ex-banner-summary" aria-label={t('本期样本概览', 'Banner sample overview')}>
              <div className="ex-banner-title"><div><span className="ex-report-eyebrow">{group ? t('当前观测分组', 'SELECTED GROUP') : t('当前观测卡池', 'SELECTED BANNER')}</span><h2>{scopeName}</h2></div><span className="ex-period-tag"><ArrowUpRight size={14} aria-hidden="true" />{group ? t('各期分别计算后汇总', 'Calculated per banner, then combined') : t('本期卡池内首次', 'First copy in this banner')}</span></div>
              <div className="ex-meta ex-stat-metrics"><div className="ex-metric-primary"><span>{t('有效结果数', 'Valid results')}</span><b data-testid="observation-total">{stats.total.toLocaleString(locale)}</b><small>{t('普通 · 免费十连 · 情报书', 'Regular · Free batches · Intel tickets')}</small></div><div><span><Users size={14} aria-hidden="true" />{t('参与账号', 'Contributing accounts')}</span><b>{stats.participatingAccounts.toLocaleString(locale)}</b></div><div><span><Gift size={14} aria-hidden="true" />{t('免费十连结果', 'Free-batch results')}</span><b>{stats.free.toLocaleString(locale)}</b></div><div><span><BookOpen size={14} aria-hidden="true" />{t('情报书结果', 'Intel-ticket results')}</span><b>{stats.infoBook.toLocaleString(locale)}</b></div></div>
            </section>
            <div className="ex-data-context"><span className="ex-context-tools">{t('统计说明', 'About these statistics')}<StatisticsInfo label={t('统计口径与记录完整性', 'Methodology and record coverage')}>
            <p>{t('首次均指同一对象在本期卡池内首次获得。', 'First acquisition always means the first copy of an item within this banner period.')}</p>
            <p>{group ? t('分组按每个账号、每期卡池分别统计首次与后续获得后汇总，同名对象跨期重新计算首次。首次花费从该账号当期第一条已存记录起计算，缺失记录可能使结果偏低。', 'Group first/repeat acquisitions are calculated per account and banner period, then combined. The same item starts a new first acquisition in each period. First cost starts at the stored prefix; missing history may understate costs.') : t('按本期已导入记录统计首次与后续获得；首次花费从该账号本期第一条记录起计算，缺失记录可能使结果偏低。', 'First and repeat acquisitions use imported records in this banner. First cost starts at the account’s first imported result; missing history may understate costs.')}
              {weapon && t(' 武器十连内部顺序不等同于申领成本，理论预测另按整次申领计算。', ' Weapon order within a batch is not claim cost; predictions use whole claims.')}</p>
            <p>{t('记录范围', 'Record range')}：{date(stats.meta.firstRecordAt)} — {date(stats.meta.lastRecordAt)}</p>
            <p>{t('计算时间', 'Calculated')}：{date(updatedAt)}</p>
            {stats.meta.matchedByName > 0 && <p>{t('已按名称与星级精确匹配角色／武器目录并纳入统计', 'Included after exact name and rarity matching against the item catalog')}：{stats.meta.matchedByName}</p>}
            {stats.meta.unidentifiedRecords > 0 && <p data-testid="unidentified-records">{t('对象不明但星级已知', 'Item unknown, rarity known')}：{stats.meta.unidentifiedRecords}（{Object.entries(stats.meta.unidentifiedByRarity).filter(([, count]) => count > 0).map(([rarity, count]) => `${rarity}★ ${count}`).join(' / ')}）。{t('已计入总数、星级分布及抽取间隔，不归入具体对象；同星级对象的受影响间隔列为未知。', 'Included in totals, rarity distribution and result positions. No item is assigned; affected intervals of the same rarity remain unknown.')}</p>}
            {stats.meta.excludedRecords > 0 && <details className="ex-coverage-note"><summary>{t('无法用于统计的记录', 'Records unavailable for statistics')}：{stats.meta.excludedRecords}</summary>
              {Object.entries(stats.meta.exclusions).filter(([, count]) => count > 0).map(([reason, count]) => <p key={reason}>{({ missingIdentity: t('账号或记录标识缺失', 'Missing account or record identity'), invalidTime: t('时间无效', 'Invalid time'), invalidRarity: t('星级无效', 'Invalid rarity'), duplicate: t('重复记录', 'Duplicate records') })[reason]}：{count}</p>)}
            </details>}
            </StatisticsInfo></span></div>
            {stats.personalData?.hasCompleteOrder === false ? <p role="note" className="ex-coverage-note">
              {t('已包含补录中的已知结果。缺少完整抽取顺序，首次花费、出率与间隔图表暂不推算；可在个人卡池分析查看高星数量和时间线。',
                'Known supplemental results are included. Missing pull order prevents reliable first costs, rates and intervals. Personal banner analysis shows the known acquisition counts and timeline.')}
            </p> : <>
              {legacy && <ScopedLegacyStatisticsPanel section="metrics" legacy={legacy} weapon={weapon} locale={locale} t={t} mobile={mobile} />}
              <PoolObservationCharts key={`${scopeKey}:${selectedAccountKey}`} stats={stats} pool={group ? null : pool} english={isEnglish} weapon={weapon} t={t} />
            </>}
            {legacy && <ScopedLegacyStatisticsPanel section="resources" legacy={legacy} weapon={weapon} locale={locale} t={t} mobile={mobile} />}
            <section className="ex-scope-members" aria-label={t('范围与成员期数', 'Scope and member periods')}>
              <h2>{t('范围与成员期数', 'Scope and member periods')} · {members.length}</h2>
              <p>{t('记录起止', 'Record range')}：{date(stats.meta.firstRecordAt)} — {date(stats.meta.lastRecordAt)}</p>
              <details className="ex-record-details"><summary>{t('查看成员卡池', 'Show member banners')}</summary>
              <ul>{members.map((member) => {
                const definition = memberPools.find((item) => item.id === member.id);
                return <li key={member.id}><div><strong>{isEnglish ? member.nameEn || member.name || member.id : member.name || member.id}</strong>
                  <span>{t('开放范围', 'Banner dates')}：{date(definition?.start_time)} — {date(definition?.end_time)}</span></div>
                  <span>{Number.isFinite(member.total) ? member.total.toLocaleString(locale) : '—'} {t('条记录', 'records')}</span></li>;
              })}</ul>
              </details>
            </section>
          </>}
      </div>
    </div>
  </div>;
}
