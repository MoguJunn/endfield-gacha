import React, { useMemo } from 'react';
import { ArrowRight, ChevronRight, Layers, Star } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import useAuthStore from '../../stores/useAuthStore';
import usePoolStore from '../../stores/usePoolStore';
import useHistoryStore from '../../stores/useHistoryStore';
import usePersonalAnalysisStore from '../../stores/usePersonalAnalysisStore.js';
import { usePersonalGameAccounts } from '../../hooks/app/usePersonalGameAccounts.js';
import { useSummaryViewState } from '../../hooks/summary';
import { formatFreshnessAbsolute, formatFreshnessRelative, getFreshnessTone } from '../../utils/dataFreshness.js';
import { getAccountLastImportTimestamp } from '../../utils/accountFreshness.js';
import { getMobilePathForTab } from '../../constants/appRoutes.js';
import { useI18n } from '../../i18n/index.js';
import MobileAuthRequiredView from '../components/MobileAuthRequiredView.jsx';
import { localizeHistoryItemName, localizePoolName } from '../../utils/gameDataI18n.js';
import { isGameAccountSelectionMatch, localizeGameAccountServerTag } from '../../utils/gameAccountMetadata.js';
import { filterHistoryForEffectiveGameUid, resolveEffectiveGameUid } from '../../utils/accountScopeUtils.js';
import { useHorizontalWheelScroll } from '../../hooks/useHorizontalWheelScroll.js';
import { resolvePoolCapabilities } from '../../utils/poolCapabilities.js';
import { characterCache } from '../../utils/characterUtils.js';
import { annotateInfoBookPulls, getHistoryDrawMethod } from '../../utils/historyInfoBook.js';
import { compareHistoryTimelineAsc } from '../../utils/historyTimelineSort.js';
import { buildPaidTimelinePityMap, buildScopedPaidHistoryTimeline, classifyHistorySixStarTarget, getHistoryPoolId } from '../../utils/poolScopedHistory.js';
import { buildCatalogIndex, buildRecordReferences } from '../../utils/scopedLegacyStatistics.js';
import { buildSinglePoolTimelineSection } from '../../utils/poolTimelineView.js';
import PersonalLuckOverview from '../../components/dashboard/PersonalLuckOverview.jsx';

function getFreshnessToneClasses(tone) {
  switch (tone) {
    case 'fresh':
      return 'border-emerald-400/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300';
    case 'notice':
      return 'border-amber-400/30 bg-amber-500/10 text-amber-700 dark:text-amber-300';
    case 'stale':
      return 'border-rose-400/30 bg-rose-500/10 text-rose-700 dark:text-rose-300';
    default:
      return 'border-zinc-200 bg-zinc-50 text-slate-500 dark:border-white/8 dark:bg-white/6 dark:text-zinc-400';
  }
}

function buildRecentSixStars({ history, pools, poolById, locale, t }) {
  const annotated = annotateInfoBookPulls(history, pools);
  const recent = annotated.filter(item => Number(item.rarity) === 6).sort(compareHistoryTimelineAsc).slice(-6).reverse();
  if (!recent.length) return [];
  const catalog = buildCatalogIndex(characterCache.getAll());
  const acquisitions = new Map();
  for (const poolId of new Set(recent.map(getHistoryPoolId))) {
    const pool = poolById.get(poolId);
    if (!pool) continue;
    const paid = buildScopedPaidHistoryTimeline({ history: annotated, pools, pool });
    const section = buildSinglePoolTimelineSection({
      pool, locale,
      history: annotated.filter(row => getHistoryPoolId(row) === poolId),
      crossPoolPityMap: buildPaidTimelinePityMap(paid),
    });
    acquisitions.set(poolId, new Map(section?.acquisitions.map(item => [String(item.id), item])));
  }
  return recent.map(item => {
    const poolId = getHistoryPoolId(item);
    const pool = poolById.get(poolId);
    const capabilities = resolvePoolCapabilities(pool);
    const id = item.id ?? item.record_id;
    const acquisition = acquisitions.get(poolId)?.get(String(id));
    return {
      id,
      name: localizeHistoryItemName(item, { locale, fallback: t('common.unknown') }),
      targetStatus: classifyHistorySixStarTarget(item, pool, buildRecordReferences(item, capabilities, catalog), capabilities),
      drawMethod: acquisition?.drawMethod ?? getHistoryDrawMethod(item),
      pulls: acquisition?.intervalPulls ?? '—',
      date: item.timestamp || item.created_at,
      pool: pool ? localizePoolName(pool, { locale }) : t('common.unknown'),
    };
  });
}

export default function MobileOverviewView() {
  const navigate = useNavigate();
  const recentSixStarsRef = useHorizontalWheelScroll();
  const user = useAuthStore((state) => state.user);
  const pools = usePoolStore((state) => state.pools);
  const currentGameUid = usePoolStore((state) => state.currentGameUid);
  const history = useHistoryStore((state) => state.history);
  const analysisAvailability = usePersonalAnalysisStore((state) => state.availability);
  const analysisScope = usePersonalAnalysisStore((state) => state.scope);
  const hasAnalysisSnapshot = ['ready', 'stale', 'empty'].includes(analysisAvailability);
  const { t, locale, formatDateTime } = useI18n();
  const userId = user?.id || null;
  const historyArray = useMemo(() => (Array.isArray(history) ? history : []), [history]);
  const accounts = usePersonalGameAccounts();
  const effectiveGameUid = useMemo(
    () =>
      resolveEffectiveGameUid({
        currentGameUid,
        gameAccounts: accounts,
        historyRecords: historyArray,
      }),
    [accounts, currentGameUid, historyArray]
  );
  const filteredHistory = useMemo(() => {
    const ownedHistory = historyArray.filter((item) => !userId || item.user_id === userId);
    return filterHistoryForEffectiveGameUid(ownedHistory, effectiveGameUid);
  }, [effectiveGameUid, historyArray, userId]);
  const { currentStats: legacyCurrentStats } = useSummaryViewState({
    history: filteredHistory,
    pools,
    user,
    globalStats: null,
    fetchGlobalStats: null,
    variant: 'mobile',
    initialDataSource: 'local',
    lockedDataSource: 'local',
    initialPoolTypeFilter: 'all',
  });
  const isAnalysisScopeCurrent = analysisScope?.account?.accountKey === effectiveGameUid;
  const scopeOverviewStats = analysisScope?.dashboard?.views?.__group_all?.excludeFree?.stats || null;
  const scopeOverview = analysisScope?.overview || (scopeOverviewStats ? {
    total: scopeOverviewStats.total,
    sixStar: scopeOverviewStats.totalSixStar,
    totalKnown: scopeOverviewStats.personalData?.totalKnown !== false,
  } : null);
  const currentStats =
    hasAnalysisSnapshot && isAnalysisScopeCurrent && scopeOverview
      ? scopeOverview
      : hasAnalysisSnapshot || analysisAvailability === 'building'
        ? null
        : legacyCurrentStats;
  const currentAccount = useMemo(
    () => accounts.find((account) => isGameAccountSelectionMatch(account, effectiveGameUid)) || accounts[0] || null,
    [accounts, effectiveGameUid]
  );
  const poolById = useMemo(() => new Map((pools || []).map(pool => [pool.id ?? pool.pool_id, pool])), [pools]);
  const recentSixStars = useMemo(() => {
    if (hasAnalysisSnapshot && isAnalysisScopeCurrent && Array.isArray(analysisScope?.recentSixStars)) {
      return analysisScope.recentSixStars.map((item) => ({
        id: item.id,
        name: item.name || t('common.unknown'),
        targetStatus: item.targetStatus === undefined
          ? (resolvePoolCapabilities(poolById.get(item.poolId)).targetMode === 'none' ? null : 'unknown')
          : item.targetStatus,
        drawMethod: item.drawMethod,
        pulls: item.drawMethod ? item.pity ?? '—' : '—',
        date: item.timestamp,
        pool: poolById.has(item.poolId) ? localizePoolName(poolById.get(item.poolId), { locale }) : t('common.unknown'),
      }));
    }
    if (!userId || hasAnalysisSnapshot || analysisAvailability === 'building') {
      return [];
    }
    return buildRecentSixStars({
      history: filteredHistory,
      pools,
      poolById,
      locale,
      t,
    });
  }, [
    analysisScope,
    filteredHistory,
    hasAnalysisSnapshot,
    isAnalysisScopeCurrent,
    locale,
    pools,
    poolById,
    userId,
    analysisAvailability,
    t,
  ]);
  const currentAccountLastImportAt = getAccountLastImportTimestamp(currentAccount);
  const accountTone = getFreshnessTone(currentAccountLastImportAt || currentAccount?.latestRecordAt);
  const totalSixStars = currentStats == null ? '—' : currentStats.sixStar ??
    (Number(currentStats.counts?.['6'] || 0) + Number(currentStats.counts?.['6_std'] || 0) + Number(currentStats.counts?.['6_unknown'] || 0));
  const totalPulls = currentStats?.total == null ? '—' :
    `${currentStats.totalKnown === false || currentStats.personalData?.totalKnown === false ? '≥ ' : ''}${currentStats.total}`;

  if (!user) {
    return (
      <MobileAuthRequiredView
        animation="up"
        eyebrow={t('nav.overview')}
        title={t('nav.overview')}
        description={
          locale === 'en-US'
            ? 'Sign in to view your account snapshot and recent 6-star drops.'
            : '登录后查看账号快照和近期六星记录。'
        }
      />
    );
  }

  return (
    <div className="h-full flex-1 overflow-y-auto overflow-x-hidden px-4 pb-24 slide-up-enter">
      <header className="sticky top-0 z-20 -mx-4 mb-4 flex items-center justify-between border-b border-zinc-200 bg-white/90 px-4 py-4 backdrop-blur-md dark:border-zinc-800/50 dark:bg-ef-dark/90">
        <div>
          <p className="text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400 dark:text-zinc-500">
            {t('pool.selector.accountStatus')}
          </p>
          <h1 className="text-xl font-black tracking-wider text-slate-900 dark:text-white">{t('nav.overview')}</h1>
        </div>
        <button
          type="button"
          onClick={() => navigate(getMobilePathForTab('details'))}
          className="inline-flex min-h-11 items-center gap-2 border border-zinc-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-200"
        >
          {locale === 'en-US' ? 'Analyze banner' : '查看卡池分析'}
          <ArrowRight size={14} aria-hidden="true" />
        </button>
      </header>

      <section className="mobile-ux-card mb-4 px-4 py-3" aria-label={t('pool.selector.accountStatus')}>
        <div className="flex min-w-0 items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-sm font-black text-slate-900 dark:text-white">
              {currentAccount?.nickName || t('common.unknown')}
              <span className="ml-2 font-mono text-[10px] font-normal text-slate-500 dark:text-zinc-500">
                {currentAccount?.gameUid || '---'}
              </span>
            </div>
            <div className="mt-1 text-[10px] text-slate-500 dark:text-zinc-500">
              {currentAccount?.serverTag
                ? localizeGameAccountServerTag(currentAccount.serverTag, locale)
                : t('common.unknown')}
              {' · '}
              {formatFreshnessAbsolute(currentAccountLastImportAt, t('common.unknown'), locale, { includeYear: false })}
            </div>
          </div>
          <span className={`shrink-0 border px-2 py-1 text-[10px] font-bold ${getFreshnessToneClasses(accountTone)}`}>
            {formatFreshnessRelative(
              currentAccountLastImportAt || currentAccount?.latestRecordAt,
              t('common.unknown'),
              locale
            )}
          </span>
        </div>
      </section>

      <section className="mb-4 grid grid-cols-2 gap-x-3 gap-y-1.5" aria-label={t('nav.overview')}>
        <div className="mobile-ux-card relative overflow-hidden p-4">
          <Layers
            className="absolute -bottom-4 -right-4 h-20 w-20 text-slate-200/50 dark:text-zinc-800/50"
            aria-hidden="true"
          />
          <div className="relative">
            <div className="text-[10px] font-bold tracking-widest text-slate-500 dark:text-zinc-400">
              {t('summary.metric.totalPulls')}
            </div>
            <div className="mt-1 font-mono text-3xl font-black text-slate-900 dark:text-white">
              {totalPulls}
            </div>
          </div>
        </div>
        <div className="mobile-ux-soft-card relative overflow-hidden border-amber-500/20 bg-amber-500/5 p-4 dark:border-ef-yellow/20 dark:bg-ef-yellow/5">
          <Star className="absolute -bottom-4 -right-4 h-20 w-20 text-amber-500/10" aria-hidden="true" />
          <div className="relative">
            <div className="text-[10px] font-bold tracking-widest text-amber-600/80 dark:text-ef-yellow/80">
              {t('summary.metric.totalSixStars')}
            </div>
            <div className="mt-1 font-mono text-3xl font-black text-amber-600 dark:text-ef-yellow">{totalSixStars}</div>
          </div>
        </div>
        <p className="col-span-2 text-xs leading-5 text-slate-500 dark:text-zinc-400">
          {locale === 'en-US'
            ? 'Both totals exclude free 10-pulls. The banner list and import workspace include them.'
            : '总抽数和六星数均不含免费十连。选池列表和补录工作台包含免费十连。'}
        </p>
      </section>

      <section className="mb-6" aria-label={locale === 'en-US' ? 'Personal luck and highlights' : '个人手气与高光'}>
        <PersonalLuckOverview />
      </section>

      <section className="mobile-ux-card mb-6 p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-black text-slate-900 dark:text-white">
              {locale === 'en-US' ? 'Next: review the selected banner' : '下一步：查看当前卡池'}
            </h2>
            <p className="mt-1 text-xs leading-5 text-slate-500 dark:text-zinc-400">
              {locale === 'en-US'
                ? 'Pity, mechanics and detailed results are kept in Banner Details.'
                : '保底、机制和详细结果集中在“详情”，总览不再重复完整统计。'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => navigate(getMobilePathForTab('details'))}
            className="inline-flex min-h-11 shrink-0 items-center justify-center border border-amber-500 px-3 text-amber-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:text-endfield-yellow"
            aria-label={locale === 'en-US' ? 'Open banner details' : '打开卡池详情'}
          >
            <ChevronRight size={18} aria-hidden="true" />
          </button>
        </div>
      </section>

      <section className="-mx-4 mb-4">
        <div className="mb-3 flex items-center justify-between px-4">
          <h2 className="text-sm font-bold tracking-widest text-slate-900 dark:text-white">
            {t('summary.recentSixStar.title')}
          </h2>
          <button
            type="button"
            onClick={() => navigate(getMobilePathForTab('details'))}
            className="inline-flex min-h-11 items-center gap-1 px-2 text-[10px] font-bold text-amber-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-500 dark:text-ef-yellow"
          >
            {t('overview.action.viewAll')} <ChevronRight size={12} aria-hidden="true" />
          </button>
        </div>
        <div ref={recentSixStarsRef} className="flex snap-x gap-3 overflow-x-auto px-4 pb-4 scrollbar-hide">
          {recentSixStars.length > 0 ? (
            recentSixStars.map((item) => (
              <article
                key={item.id}
                className="mobile-ux-card relative w-[140px] shrink-0 snap-start overflow-hidden border-l-4 border-l-orange-500 bg-orange-50/85 p-3 dark:bg-zinc-900/70"
              >
                <div
                  className="absolute -bottom-4 -right-4 text-6xl font-black italic text-orange-500/10"
                  aria-hidden="true"
                >
                  {item.pulls}
                </div>
                <div className="relative mb-2 flex items-start justify-between gap-1">
                  <span
                    className={`px-1.5 py-0.5 text-[9px] font-bold ${item.targetStatus === 'target' ? 'bg-orange-500 text-white' : 'bg-zinc-200 text-slate-600 dark:bg-zinc-800 dark:text-zinc-400'}`}
                  >
                    {item.targetStatus === 'target' ? t('dashboard.timeline.badge.up')
                      : item.targetStatus === 'offTarget' ? t('dashboard.timeline.badge.off')
                        : item.targetStatus === 'unknown' ? t('common.unknown') : '6★'}
                  </span>
                  <span className="max-w-[70px] truncate bg-white/50 px-1 font-mono text-[9px] text-slate-500 dark:bg-black/50 dark:text-zinc-500">
                    {item.pool}
                  </span>
                </div>
                <div className="relative mb-1 truncate text-sm font-bold text-slate-900 dark:text-white">
                  {item.name}
                </div>
                <div className="relative flex items-baseline gap-1">
                  <span className="font-mono text-2xl font-black text-orange-600 dark:text-orange-400">
                    {item.pulls}
                  </span>
                  <span className="text-[9px] text-slate-500 dark:text-zinc-500">{
                    item.drawMethod === 'gift' ? t('dashboard.timeline.badge.gift', {}, '赠送')
                      : item.drawMethod === 'free' ? t('dashboard.timeline.badge.free')
                        : item.drawMethod === 'info_book' ? t('dashboard.timeline.badge.infoBook', {}, '情报书') : t('dashboard.unit.pull')
                  }</span>
                </div>
                <div className="relative mt-1 text-[9px] text-slate-400 dark:text-zinc-600">
                  {formatDateTime(
                    item.date,
                    { includeYear: false, month: 'numeric', day: 'numeric' },
                    t('common.unknown')
                  )}
                </div>
              </article>
            ))
          ) : (
            <div className="w-full p-4 text-center text-xs italic text-slate-400 dark:text-zinc-500">
              {t('pool.selector.noRecords')}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
