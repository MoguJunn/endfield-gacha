import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useI18n } from '../../i18n/index.js';
import { loadPublicStatistics } from '../../services/scheduledStatisticsService.js';
import { fetchPublicApiJson } from '../../services/publicResourceClient.js';
import { resolvePoolCapabilities, POOL_RULE_KEYS } from '../../utils/poolCapabilities.js';
import { getPoolFeaturedNames } from '../../utils/poolFeaturedResolver.js';
import { localizeEntityName, localizePoolName } from '../../utils/gameDataI18n.js';
import { isContributorDemoModeEnabled } from '../../dev/contributorDemoMode.js';

const validPoolId = /^[\w-]{1,160}$/u;

function readRoster(result, poolId) {
  const rows = result.data?.poolRosters?.[poolId];
  if (!Array.isArray(rows) || result.data?.rosterCounts?.[poolId] !== rows.length) throw new Error('Invalid roster count');
  const seen = new Set();
  for (const row of rows) {
    if (row.pool_id !== poolId || !row.character_id || row.characters?.id !== row.character_id || seen.has(row.character_id)) {
      throw new Error('Invalid roster identity');
    }
    seen.add(row.character_id);
  }
  return { rows, partial: Boolean(result.partial || result.stale || result.meta?.stale) };
}

export default function MobileBannerDetail({ poolId, onClose }) {
  const { isEnglish, locale } = useI18n();
  const t = (cn, en) => isEnglish ? en : cn;
  const dialog = useRef(null);
  const [catalog, setCatalog] = useState(() => validPoolId.test(poolId) ? { loading: true } : { missing: true });
  const [roster, setRoster] = useState({ loading: true });
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    element.showModal();
    return () => {
      element.close();
      if (trigger instanceof HTMLElement && trigger.isConnected) trigger.focus({ preventScroll: true });
    };
  }, []);

  useEffect(() => {
    if (!validPoolId.test(poolId)) return undefined;
    const controller = new AbortController();
    const { signal } = controller;
    const forceRefresh = revision > 0;
    loadPublicStatistics('pool_catalog', signal, null, { forceRefresh }).then((result) => {
      if (signal.aborted) return;
      const pools = result.data?.pools;
      if (!Array.isArray(pools)) throw new Error('Invalid catalog');
      const pool = pools.find((row) => (row.pool_id || row.id) === poolId);
      setCatalog({ pool, missing: !pool && !result.partial, partial: Boolean(result.partial) });
    }).catch(() => {
      if (!signal.aborted) setCatalog((old) => ({ ...old, loading: false, error: true }));
    });
    const rosterRead = import.meta.env.DEV && isContributorDemoModeEnabled()
      ? import('../../dev/contributorDemoSandboxStore.js').then(({ getContributorDemoSandboxSnapshot }) => {
        const rows = getContributorDemoSandboxSnapshot().poolCharacters[poolId];
        return { rows: rows || [], partial: !Array.isArray(rows) };
      })
      : fetchPublicApiJson('/api/pool-rosters', { params: { poolId }, signal, forceRefresh, usePublicApiInDev: true })
        .then((result) => readRoster(result, poolId));
    rosterRead.then((next) => {
        if (!signal.aborted) setRoster(next);
      }).catch(() => {
        if (!signal.aborted) setRoster((old) => ({ ...old, loading: false, error: true }));
      });
    return () => controller.abort();
  }, [poolId, revision]);

  function retry() {
    setCatalog((old) => ({ ...old, loading: true, error: false }));
    setRoster((old) => ({ ...old, loading: true, error: false }));
    setRevision((old) => old + 1);
  }

  const date = (value) => value && Number.isFinite(new Date(value).getTime())
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(value))
    : t('待公布', 'TBA');
  const pool = catalog.pool;
  const capabilities = pool && resolvePoolCapabilities(pool);
  const featured = pool ? getPoolFeaturedNames(pool) : [];
  const localize = (name, type) => localizeEntityName(name, { locale, type }) || name;
  const rules = capabilities?.isResolved && ({
    [POOL_RULE_KEYS.LIMITED]: t('最多 80 抽获得六星。限定目标保障和保底继承按该池适用规则计算。', 'A six-star is guaranteed within 80 pulls. Featured guarantees and carry-over follow the applicable banner rules.'),
    [POOL_RULE_KEYS.WEAPON]: t('每次申领获得 10 件武器，最多 4 次申领获得六星。', 'Each claim contains ten weapons, with a six-star guaranteed within four claims.'),
    [POOL_RULE_KEYS.STANDARD]: t('最多 80 抽获得六星，保底独立计算。', 'A six-star is guaranteed within 80 pulls with independent pity.'),
    [POOL_RULE_KEYS.EXTRA]: t('四名六星等概率，保底独立计算。', 'Four six-stars with equal chances and independent pity.'),
  })[capabilities.rulesKey];
  const entities = roster.rows?.length || (roster.rows && !roster.partial) ? roster.rows.map((row) => ({ ...row.characters, is_up: row.is_up })) : pool?.six_star_entities || [];
  const ordered = [...entities].sort((a, b) => Number(Boolean(b.is_up)) - Number(Boolean(a.is_up)) || (b.rarity || 0) - (a.rarity || 0));

  return <dialog ref={dialog} aria-labelledby="mobile-banner-heading" onCancel={(event) => { event.preventDefault(); onClose(); }}
    className="fixed inset-0 m-auto max-h-[calc(100dvh-24px)] w-[calc(100%-24px)] max-w-xl overflow-y-auto border border-zinc-300 bg-white p-0 text-slate-900 backdrop:bg-black/55 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100">
    <header className="sticky top-0 z-10 flex items-center gap-3 border-b border-zinc-300 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-900">
      <button type="button" onClick={onClose} className="min-h-11 border border-zinc-300 px-3 text-sm dark:border-zinc-700">{t('返回', 'Back')}</button>
      <h1 id="mobile-banner-heading" className="text-lg font-black">{t('卡池详情', 'Banner details')}</h1>
    </header>
    <div className="grid gap-4 p-4 text-sm">
      {catalog.loading && <p role="status">{t('正在读取卡池…', 'Loading banner…')}</p>}
      {catalog.missing && <p>{t('未找到该卡池。', 'Banner not found.')}</p>}
      {catalog.partial && <p role="status">{t('公开目录暂未完整更新。', 'The public catalog is temporarily incomplete.')}</p>}
      {catalog.error && <p role="alert">{t('卡池读取失败。', 'Banner details could not be loaded.')}</p>}
      {(catalog.error || catalog.partial || (pool && (roster.error || roster.partial))) && <button type="button" disabled={catalog.loading || roster.loading} onClick={retry} className="min-h-11 justify-self-start border border-zinc-300 px-3 dark:border-zinc-700">{t('重试', 'Retry')}</button>}
      {pool && <>
        <section className="grid gap-2 border-l-4 border-endfield-yellow px-3">
          <h2 className="text-2xl font-black">{localizePoolName(pool, { locale }) || pool.name}</h2>
          <p>{t('开放', 'Starts')} · {date(pool.start_time)}</p>
          <p>{t('结束', 'Ends')} · {date(pool.end_time)}</p>
          {featured.length > 0 && <p>UP · {featured.map((name) => localize(name, capabilities.entityType)).join(' / ')}</p>}
          <Link to={{ pathname: '/m/stats', search: new URLSearchParams({ poolId }).toString() }}
            className="my-1 inline-flex min-h-11 items-center justify-self-start bg-endfield-yellow px-3 font-bold text-zinc-950">{t('查看该池全服统计', 'View banner statistics')}</Link>
        </section>
        <section className="grid gap-2 border-y border-zinc-300 py-3 dark:border-zinc-700">
          <h2 className="font-bold">{t('适用机制', 'Banner rules')}</h2>
          <p>{rules || t('此卡池的独立机制说明暂未收录。', 'Detailed rules for this banner are unavailable.')}</p>
        </section>
        <section className="grid gap-2">
          <h2 className="font-bold">{t('卡池名单', 'Banner roster')}</h2>
          {roster.loading && <p role="status">{t('正在读取名单…', 'Loading roster…')}</p>}
          {roster.error && <p role="alert">{t('名单读取失败。', 'The roster could not be loaded.')}</p>}
          {roster.partial && <p role="status">{t('正在显示部分或旧名单。', 'Displaying a partial or stale roster.')}</p>}
          {!roster.loading && !roster.partial && !roster.error && roster.rows?.length === 0 && <p>{t('公开目录确认未配置名单。', 'The public catalog confirms no configured members.')}</p>}
          {!roster.rows && ordered.length > 0 && <p>{t('目录六星名单', 'Catalog six-star roster')}</p>}
          {ordered.length > 0 && <ul className="divide-y divide-zinc-200 border border-zinc-200 dark:divide-zinc-700 dark:border-zinc-700">
            {ordered.map((item) => <li key={item.id} className="flex items-center justify-between gap-4 p-3">
              <span>{localize(item.name, item.type)}</span><span>{item.rarity ? `${item.rarity}★` : ''}{item.is_up ? ' · UP' : ''}</span>
            </li>)}
          </ul>}
        </section>
      </>}
    </div>
  </dialog>;
}
