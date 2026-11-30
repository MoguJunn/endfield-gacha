import { useMemo } from 'react';
import JsonReviewEditor from '../ui/JsonReviewEditor.jsx';
import RecordReviewTimeline from '../ui/RecordReviewTimeline.jsx';
import { getHistoryDrawMethod } from '../../utils/historyInfoBook.js';
import { resolvePoolCapabilities } from '../../utils/poolCapabilities.js';
import { useI18n } from '../../i18n/index.js';

export default function FileRecordReview({ data, existingPools = [] }) {
  const { isEnglish } = useI18n();
  const events = useMemo(() => {
    const methods = isEnglish ? { normal: 'Pull', free: 'Free pull', gift: 'Gift', info_book: 'Dossier' }
      : { normal: '抽取', free: '免费抽取', gift: '赠礼', info_book: '情报书' };
    const pools = new Map([...existingPools, ...(data.pools || [])].map(row => [row.id ?? row.pool_id, row]));
    const describe = (row, scope = row) => {
      const uid = scope.gameUid ?? scope.game_uid;
      const server = scope.serverScope ?? scope.server_scope ?? scope.serverId ?? scope.server_id;
      const poolId = row.poolId ?? row.pool_id;
      const banner = pools.get(poolId);
      const capabilities = banner && resolvePoolCapabilities(banner);
      return { account: [uid && `UID ${uid}`, server].filter(Boolean).join(' · '), pool: banner?.name || poolId, poolId,
        poolType: capabilities?.basePoolType, targetPulls: capabilities?.rules.sixStarPity };
    };
    const supplement = isEnglish ? 'Supplement' : '补录';
    return [
      ...(data.history || []).map(row => ({ ...describe(row), title: row.name ?? row.item_name, rarity: row.rarity,
        itemId: row.characterId ?? row.character_id, time: row.timestamp, seq: row.seqId ?? row.seq_id, detail: methods[getHistoryDrawMethod(row)] })),
      ...(data.workbenchEntries || []).flatMap(row => {
        const { values } = row;
        const location = describe(row, row.scope || row);
        return [{ ...location, stageLabel: supplement, title: values.totalPulls == null ? supplement : `${supplement} · ${values.totalPulls} ${isEnglish ? 'pulls' : '抽'}`,
          time: values.timestamp ?? values.rangeStart }, ...(values.acquisitions || []).map(acquisition => ({
          ...location, title: acquisition.name ?? acquisition.entityName ?? acquisition.entityId, rarity: acquisition.rarity,
          itemId: acquisition.entityId, interval: acquisition.intervalPulls, pullIndex: acquisition.pullIndex,
          time: acquisition.timestamp, timeLabel: acquisition.timePrecision === 'day' ? acquisition.timestamp : undefined,
          detail: [supplement, methods[acquisition.drawMethod]].filter(Boolean).join(' · '),
        }))];
      }),
    ];
  }, [data, existingPools, isEnglish]);
  return <JsonReviewEditor value={data} timeline={<RecordReviewTimeline events={events} />} />;
}
