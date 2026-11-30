import { useId, useMemo, useState } from 'react';
import { TimelineSectionCard, TimelineStageCard } from '../dashboard/PoolTimelinePanel.jsx';
import { useI18n } from '../../i18n/index.js';
import { normalizeCapabilityPoolType } from '../../utils/poolCapabilities.js';
import { characterCache } from '../../utils/characterUtils.js';
import './json-review.css';

const PAGE_SIZE = 30;

export default function RecordReviewTimeline({ events }) {
  const { isEnglish, formatDateTime, locale, t } = useI18n();
  const tt = (zh, en) => isEnglish ? en : zh;
  const timelineId = useId();
  const [account, setAccount] = useState('');
  const [pool, setPool] = useState('');
  const [page, setPage] = useState(0);
  const [order, setOrder] = useState('desc');
  const { accounts, pools, ordered } = useMemo(() => {
    const accounts = new Set();
    const pools = new Set();
    const timed = events.map((event, index) => {
      if (event.account) accounts.add(event.account);
      if (event.pool) pools.add(event.pool);
      const parsed = typeof event.time === 'number' ? event.time : Date.parse(event.time);
      return { ...event, index, ms: Number.isFinite(new Date(parsed).getTime()) ? parsed : null };
    });
    return { accounts, pools, ordered: timed.sort((left, right) => {
      if (left.ms === null || right.ms === null) return Number(left.ms === null) - Number(right.ms === null) || left.index - right.index;
      return (order === 'desc' ? right.ms - left.ms : left.ms - right.ms) || left.index - right.index;
    }) };
  }, [events, order]);
  const matching = ordered.filter(event => (!accounts.has(account) || event.account === account) && (!pools.has(pool) || event.pool === pool));
  const pages = Math.max(1, Math.ceil(matching.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages - 1);
  const sections = new Map();
  const dateFormatter = new Intl.DateTimeFormat(locale, { month: '2-digit', day: '2-digit' });
  for (const event of matching.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)) {
    const key = JSON.stringify([event.account, event.poolId ?? event.pool]);
    if (!sections.has(key)) sections.set(key, { id: `${timelineId}-${sections.size}`, type: event.poolType ? normalizeCapabilityPoolType(event.poolType) : null,
      title: event.pool || tt('卡池未知', 'Unknown banner'), entries: [] });
    const title = event.title || tt('未知获得物', 'Unknown item');
    const avatarUrl = event.avatarUrl || (event.itemId && characterCache.getById(event.itemId)?.avatar_url)
      || (event.rarity && event.title && characterCache.searchByName(event.title, false)?.avatar_url);
    const dateLabel = event.timeLabel ? event.timeLabel.slice(5) : event.ms === null ? '—' : dateFormatter.format(event.ms);
    const time = event.timeLabel || (event.ms === null ? tt('时间未知', 'Time unknown') : formatDateTime(event.ms));
    const knownInterval = Number.isInteger(event.interval) && event.interval > 0;
    const position = Number.isInteger(event.pullIndex) && event.pullIndex > 0 ? tt(`池内第 ${event.pullIndex} 抽`, `Pull ${event.pullIndex} in banner`) : '';
    const stageLabel = event.stageLabel || (knownInterval ? tt('出货间隔', 'Pull interval') : tt('记录', 'Record'));
    sections.get(key).entries.push({ id: String(event.index), dateLabel, resultSummary: title, stageLabel,
      leadBadge: { label: title, rarity: event.rarity, avatarUrl }, dropBadges: [], pulls: knownInterval ? event.interval : 0,
      barWidth: knownInterval && event.targetPulls > 0 ? Math.min(100, 100 * event.interval / event.targetPulls) : 0,
      knownInterval, metadata: [time, event.detail, event.account, position, event.seq && `#${event.seq}`].filter(Boolean).join(' · ') });
  }
  return <div className="jr-timeline">
    <div className="jr-filters">
      {accounts.size > 1 && <label>{tt('账号', 'Account')} <select value={accounts.has(account) ? account : ''} onChange={e => { setAccount(e.target.value); setPage(0); }}>
        <option value="">{tt('全部账号', 'All accounts')}</option>{[...accounts].map(key => <option key={key}>{key}</option>)}
      </select></label>}
      {pools.size > 1 && <label>{tt('卡池', 'Banner')} <select value={pools.has(pool) ? pool : ''} onChange={e => { setPool(e.target.value); setPage(0); }}>
        <option value="">{tt('全部卡池', 'All banners')}</option>{[...pools].map(key => <option key={key}>{key}</option>)}
      </select></label>}
      <label>{tt('排序', 'Order')} <select value={order} onChange={event => { setOrder(event.target.value); setPage(0); }}>
        <option value="desc">{tt('最新在前', 'Newest first')}</option><option value="asc">{tt('最早在前', 'Oldest first')}</option>
      </select></label>
      <span className="jr-status">{matching.length} {tt('条记录', 'records')}</span>
    </div>
    {matching.length ? <div className="grid gap-3" role="list" aria-label={tt('记录时间线', 'Record timeline')}>
      {[...sections].map(([key, section]) => <TimelineSectionCard key={key} section={section} t={t} locale={locale} embedded dense
        metrics={[]} showMetadata={false} renderEntry={entry => (
          <TimelineStageCard key={entry.id} role="listitem" entry={entry} sectionId={section.id} sectionType={section.type} t={t} dense
            showPullBar={entry.knownInterval} barWidthPercent={entry.barWidth}>
            <p className="jr-status jr-stage-meta">{entry.metadata}</p>
          </TimelineStageCard>
        )} />)}
    </div> : <p className="jr-status">{tt('此范围内没有记录。', 'There are no records in this scope.')}</p>}
    {pages > 1 && <div className="jr-pages">
      <button type="button" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>{tt('上一页', 'Previous')}</button>
      <span>{currentPage + 1} / {pages}</span>
      <button type="button" disabled={currentPage + 1 >= pages} onClick={() => setPage(currentPage + 1)}>{tt('下一页', 'Next')}</button>
    </div>}
  </div>;
}
