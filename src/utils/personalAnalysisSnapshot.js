import {
  buildGameAccountServerTag,
  getHistoryRecordAccountKey,
  getHistoryRecordGameUid,
  getHistoryRecordTimestampMs,
  normalizeGameAccountRegion,
  normalizeGameAccountServerId,
} from './gameAccountMetadata.js';
import { annotateInfoBookPulls, getHistoryDrawMethod, isFreeHistoryPull, isGiftHistoryPull } from './historyInfoBook.js';
import { compareHistoryTimelineAsc } from './historyTimelineSort.js';
import {
  getPoolsForGroupType,
  GROUP_TYPE_LABELS,
  normalizeExtraPoolSubtype,
  POOL_GROUP_PREFIX,
} from './poolGroupUtils.js';
import { buildPoolStats } from './poolStats.js';
import { normalizeIsStandard } from './poolUtils.js';
import { buildSummaryStats } from './summaryStats.js';
import { buildCatalogIndex, buildRecordReferences } from './scopedLegacyStatistics.js';
import { resolvePoolCapabilities } from './poolCapabilities.js';
import {
  buildPaidTimelinePityMap,
  buildScopedPaidHistoryTimeline,
  classifyHistorySixStarTarget,
  isTargetSixStarHistoryRecord,
} from './poolScopedHistory.js';
import { buildCharacterStats } from './dashboardCharacterStats.js';
import { buildDashboardOverviewSplitStats } from './dashboardOverviewSplitStats.js';
import { buildDashboardResourceSummary } from './dashboardResourceSummary.js';
import { buildOverviewTimelineSections, buildSinglePoolTimelineSection } from './poolTimelineView.js';
import { buildOverviewPoolAnalysisPityMap, getPoolAnalysisPityState } from './poolAnalysisPity.js';
import { getOverviewPoolBucket } from './dashboardOverviewPoolFilters.js';
import { buildSimulatorInheritanceProjection } from '../features/simulator/inheritanceProjection.js';
import { packInheritanceProjection } from '../../shared/simulator/historyCodec.js';
import { getRecordPoolVersion } from '../../shared/poolVersion.js';
import { applyPersonalAnalysisCoverage, personalAnalysisCoverage, preparePersonalAnalysisData } from './personalAnalysisData.js';
import { buildMergedUpAverage } from './mergedUpAverage.js';

const LEGACY_ACCOUNT_KEY = 'legacy';
const GROUP_TYPES = ['all', 'extra', 'limited', 'standard', 'weapon_limited', 'weapon_standard', 'beginner'];
const ALL_OVERVIEW_FILTER_BUCKETS = ['limited', 'extra', 'weapon', 'standard'];

function buildGroupScopes(poolManifest) {
  const scopes = GROUP_TYPES.map((type) => ({ type, subtype: null }));
  const extraSubtypes = new Set(
    poolManifest
      .filter((pool) => pool?.type === 'extra')
      .map((pool) => normalizeExtraPoolSubtype(pool))
      .filter(Boolean)
  );
  extraSubtypes.forEach((subtype) => scopes.push({ type: 'extra', subtype }));
  return scopes;
}

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function normalizeText(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  return text || null;
}

function getPoolId(value) {
  return normalizeText(value?.id ?? value?.pool_id ?? value?.poolId);
}

function getHistoryPoolId(record) {
  return normalizeText(record?.poolId ?? record?.pool_id);
}

function getHistoryRecordKey(record) {
  const value = record?.id || record?.record_id || null;
  return value == null ? null : String(value);
}

function getRecordServerScope(record) {
  return normalizeText(record?.server_scope ?? record?.serverScope);
}

function getRecordAccountKey(record) {
  const gameUid = getHistoryRecordGameUid(record);
  if (!gameUid) {
    return LEGACY_ACCOUNT_KEY;
  }

  const serverScope = getRecordServerScope(record);
  const accountRecord =
    serverScope && serverScope !== LEGACY_ACCOUNT_KEY && !normalizeText(record?.server_id ?? record?.serverId)
      ? { ...record, server_id: serverScope }
      : record;

  return getHistoryRecordAccountKey(accountRecord) || gameUid;
}

function toIsoTimestamp(record) {
  const timestamp = getHistoryRecordTimestampMs(record);
  return timestamp ? new Date(timestamp).toISOString() : null;
}

function pickLatestText(records, getter) {
  for (let index = records.length - 1; index >= 0; index -= 1) {
    const value = normalizeText(getter(records[index]));
    if (value) return value;
  }
  return null;
}

function buildAccount(accountKey, records) {
  const sortedRecords = records.slice().sort(compareHistoryTimelineAsc);
  const gameUid = getHistoryRecordGameUid(sortedRecords[0]) || LEGACY_ACCOUNT_KEY;
  const serverScope = pickLatestText(sortedRecords, (record) => record?.server_scope ?? record?.serverScope);
  const rawServerId = pickLatestText(sortedRecords, (record) => record?.server_id ?? record?.serverId);
  const rawRegion = pickLatestText(sortedRecords, (record) => record?.region ?? record?.serverRegion);
  const metadata = {
    gameUid,
    serverId: rawServerId || (serverScope && serverScope !== LEGACY_ACCOUNT_KEY ? serverScope : null),
    serverScope,
    region: rawRegion,
    channelMasterId: pickLatestText(sortedRecords, (record) => record?.channel_master_id ?? record?.channelMasterId),
    channelName: pickLatestText(sortedRecords, (record) => record?.channel_name ?? record?.channelName),
    isOfficial: sortedRecords.reduce((value, record) => record?.is_official ?? record?.isOfficial ?? value, null),
  };
  const serverId = gameUid === LEGACY_ACCOUNT_KEY ? rawServerId : normalizeGameAccountServerId(metadata);
  const region = gameUid === LEGACY_ACCOUNT_KEY ? rawRegion : normalizeGameAccountRegion({ ...metadata, serverId });
  const latestRecordAt = sortedRecords.length > 0 ? toIsoTimestamp(sortedRecords[sortedRecords.length - 1]) : null;
  const explicitServerTag = pickLatestText(sortedRecords, (record) => record?.server_tag ?? record?.serverTag);

  return {
    accountKey,
    gameUid,
    nickName: pickLatestText(sortedRecords, (record) => record?.nick_name ?? record?.nickName) || gameUid,
    serverId: serverId || null,
    serverScope: serverScope || serverId || region || LEGACY_ACCOUNT_KEY,
    region: region || null,
    serverTag:
      explicitServerTag ||
      (gameUid === LEGACY_ACCOUNT_KEY
        ? null
        : buildGameAccountServerTag({ ...metadata, serverId, serverScope, region })),
    recordCount: sortedRecords.length,
    latestRecordAt,
    records: sortedRecords,
  };
}

function buildAccountGroups(history) {
  const recordsByAccount = new Map();
  const firstSeenByAccount = new Map();

  history.forEach((record, index) => {
    const accountKey = getRecordAccountKey(record);
    if (!recordsByAccount.has(accountKey)) {
      recordsByAccount.set(accountKey, []);
      firstSeenByAccount.set(accountKey, index);
    }
    recordsByAccount.get(accountKey).push(record);
  });

  return Array.from(recordsByAccount.entries())
    .map(([accountKey, records]) => ({
      ...buildAccount(accountKey, records),
      firstSeenIndex: firstSeenByAccount.get(accountKey),
    }))
    .sort(
      (left, right) =>
        right.recordCount - left.recordCount ||
        left.firstSeenIndex - right.firstSeenIndex ||
        left.accountKey.localeCompare(right.accountKey)
    );
}

function toPublicAccount(account) {
  return {
    accountKey: account.accountKey,
    gameUid: account.gameUid,
    nickName: account.nickName,
    serverId: account.serverId,
    serverScope: account.serverScope,
    region: account.region,
    serverTag: account.serverTag,
    recordCount: account.recordCount,
    latestRecordAt: account.latestRecordAt,
  };
}

function inferPoolType(poolId) {
  const normalizedId = String(poolId || '')
    .trim()
    .toLowerCase();

  if (/^(weapon_standard|standard_weapon)/.test(normalizedId)) return 'weapon';
  if (/^(weponbox|weaponbox|weapon|limited_weapon)/.test(normalizedId)) return 'weapon';
  if (/^(joint|extra)/.test(normalizedId)) return 'extra';
  if (/^(special|limited|limited_character)/.test(normalizedId)) return 'limited';
  if (/^(beginner|starter|start)/.test(normalizedId)) return 'beginner';
  if (/^(standard|permanent|normal)/.test(normalizedId)) return 'standard';

  return 'unknown';
}

function cloneJsonData(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return String(value);
  if (typeof value !== 'object') {
    return typeof value === 'function' || typeof value === 'symbol' ? undefined : value;
  }
  if (value instanceof Date) return value.toISOString();
  if (seen.has(value)) return null;

  seen.add(value);
  if (Array.isArray(value)) {
    const result = value.map((item) => cloneJsonData(item, seen));
    seen.delete(value);
    return result;
  }
  if (value instanceof Map) {
    const result = {};
    value.forEach((item, key) => {
      const cloned = cloneJsonData(item, seen);
      if (cloned !== undefined) result[String(key)] = cloned;
    });
    seen.delete(value);
    return result;
  }
  if (value instanceof Set) {
    const result = Array.from(value, (item) => cloneJsonData(item, seen));
    seen.delete(value);
    return result;
  }

  const result = {};
  Object.entries(value).forEach(([key, item]) => {
    const cloned = cloneJsonData(item, seen);
    if (cloned !== undefined) result[key] = cloned;
  });
  seen.delete(value);
  return result;
}

function createPoolPlaceholder(poolId) {
  const type = inferPoolType(poolId);
  const isStandardWeapon = /^(weapon_standard|standard_weapon)/i.test(poolId);

  return {
    id: poolId,
    pool_id: poolId,
    name: poolId,
    type,
    up_character: null,
    isLimitedWeapon: type === 'weapon' ? !isStandardWeapon : undefined,
    isPlaceholder: true,
    locked: true,
  };
}

function buildPoolManifest(history, pools, ownerId) {
  const poolLookup = new Map();
  pools.forEach((pool) => {
    [pool?.id, pool?.pool_id].forEach((value) => {
      const poolId = normalizeText(value);
      if (poolId && !poolLookup.has(poolId)) poolLookup.set(poolId, pool);
    });
  });

  const referencedPoolIds = [];
  const referencedPoolIdSet = new Set();
  history.forEach((record) => {
    const poolId = getHistoryPoolId(record);
    if (poolId && !referencedPoolIdSet.has(poolId)) {
      referencedPoolIdSet.add(poolId);
      referencedPoolIds.push(poolId);
    }
  });
  pools.forEach((pool) => {
    const poolId = getPoolId(pool);
    if (ownerId && pool.user_id === ownerId && poolId && !referencedPoolIdSet.has(poolId)) {
      referencedPoolIdSet.add(poolId);
      referencedPoolIds.push(poolId);
    }
  });

  return referencedPoolIds.map((poolId) => {
    const sourcePool = poolLookup.get(poolId);
    if (!sourcePool) return createPoolPlaceholder(poolId);

    const pool = cloneJsonData(sourcePool);
    return {
      ...pool,
      id: poolId,
      pool_id: pool?.pool_id || poolId,
      type: pool?.type || inferPoolType(poolId),
      isLimitedWeapon: pool?.isLimitedWeapon ?? pool?.is_limited_weapon,
    };
  });
}

function buildPoolLookup(poolManifest) {
  const lookup = new Map();
  poolManifest.forEach((pool) => {
    [pool?.id, pool?.pool_id].forEach((value) => {
      const poolId = normalizeText(value);
      if (poolId) lookup.set(poolId, pool);
    });
  });
  return lookup;
}

function buildInfoBookPoolList(pools, poolManifest) {
  const result = [];
  const includedPoolIds = new Set();

  pools.forEach((pool) => {
    const poolId = getPoolId(pool);
    if (!poolId || includedPoolIds.has(poolId)) return;
    includedPoolIds.add(poolId);
    result.push(pool?.id ? pool : { ...pool, id: poolId });
  });
  poolManifest.forEach((pool) => {
    const poolId = getPoolId(pool);
    if (!poolId || includedPoolIds.has(poolId)) return;
    includedPoolIds.add(poolId);
    result.push(pool);
  });

  return result;
}

function normalizeForPoolStats(history, poolLookup, fallbackPool = null) {
  return history.map((record) => {
    const pool = poolLookup.get(getHistoryPoolId(record)) || fallbackPool;
    const capabilities = resolvePoolCapabilities(pool);
    const targetStatusExplicit = record.targetStatusExplicit ?? record.target_status_explicit;
    let isStandard = record?.isStandard ?? record?.is_standard ?? false;
    if (Number(record?.rarity) === 6) {
      if (record.analysisTargetStatus === 'offTarget' || record.analysisTargetStatus === 'target') {
        isStandard = record.analysisTargetStatus === 'offTarget';
      } else if (capabilities.targetMode === 'four-target-equal') {
        isStandard = false;
      } else if (!capabilities.isResolved || capabilities.targetMode === 'none') {
        isStandard = true;
      } else {
        isStandard = normalizeIsStandard(record, capabilities.basePoolType, pool?.up_character || pool?.upCharacter);
      }
    }
    return {
      ...record,
      isStandard,
      ...(targetStatusExplicit === undefined && typeof (record.isStandard ?? record.is_standard) !== 'boolean'
        ? { targetStatusExplicit: false } : {}),
    };
  });
}

function normalizeCharacterMatchValue(value) {
  return String(value ?? '')
    .trim()
    .toLocaleLowerCase('zh-CN')
    .replace(/[\s_\-·・.]+/g, '');
}

/**
 * 复制 Dashboard 跨限定池保底标注语义。Map 仅用于快照构建过程，不会写入输出。
 */
export function buildCrossPoolPityMap(allLimitedHistory = []) {
  if (!Array.isArray(allLimitedHistory) || allLimitedHistory.length === 0) {
    return null;
  }

  const map = new Map();
  let sixPity = 0;
  let fivePity = 0;

  allLimitedHistory
    .slice()
    .sort(compareHistoryTimelineAsc)
    .filter((item) => !isGiftHistoryPull(item))
    .forEach((item) => {
      const isFree = isFreeHistoryPull(item);
      const recordKey = getHistoryRecordKey(item);

      if (!isFree) {
        sixPity += 1;
        fivePity += 1;
      }

      if (item?.rarity >= 5 && recordKey) {
        map.set(recordKey, {
          sixStarPity: isFree ? 'free' : item.rarity === 6 ? sixPity : null,
          fiveStarPity: isFree ? 'free' : fivePity,
        });
      }

      if (!isFree) {
        if (item?.rarity === 6) {
          sixPity = 0;
        }
        if (item?.rarity >= 5) {
          fivePity = 0;
        }
      }
    });

  return map;
}

function buildCapabilityCrossPoolPityMap(history, pools, selectedPools) {
  const map = new Map();
  const inheritedPools = selectedPools.filter((pool) => {
    const capabilities = resolvePoolCapabilities(pool);
    return capabilities.pityScope === 'shared' || capabilities.pityScope === 'series';
  });

  inheritedPools.forEach((pool) => {
    const timeline = buildScopedPaidHistoryTimeline({
      history,
      pools,
      pool,
      scopeType: 'pity',
    });
    buildPaidTimelinePityMap(timeline).forEach((value, key) => map.set(key, value));
  });

  const inheritedPoolIds = new Set(inheritedPools.map(getPoolId).filter(Boolean));
  history.forEach((record) => {
    const recordKey = getHistoryRecordKey(record);
    if (
      recordKey &&
      inheritedPoolIds.has(getHistoryPoolId(record)) &&
      Number(record?.rarity) >= 5 &&
      isFreeHistoryPull(record)
    ) {
      map.set(recordKey, { sixStarPity: 'free', fiveStarPity: 'free' });
    }
  });

  return map.size > 0 ? map : null;
}

export function createSnapshotCharacterResolver(characters = []) {
  const entries = asArray(characters).map((character) => {
    const aliases = Array.isArray(character?.aliases)
      ? character.aliases
      : normalizeText(character?.aliases)
        ? [character.aliases]
        : [];
    const values = [character?.id, character?.character_id, character?.characterId, character?.name, ...aliases]
      .map(normalizeCharacterMatchValue)
      .filter(Boolean);

    return { character, values: [...new Set(values)] };
  });
  const exactLookup = new Map();
  entries.forEach(({ character, values }) => {
    values.forEach((value) => {
      if (!exactLookup.has(value)) exactLookup.set(value, character);
    });
  });

  return (value, options = {}) => {
    const normalizedValue = normalizeCharacterMatchValue(value);
    if (!normalizedValue) return null;

    const exact = exactLookup.get(normalizedValue);
    if (exact || options?.fuzzy !== true) return exact || null;

    let bestMatch = null;
    let bestLength = -1;
    entries.forEach((entry) => {
      entry.values.forEach((candidate) => {
        if (
          (candidate.includes(normalizedValue) || normalizedValue.includes(candidate)) &&
          Math.min(candidate.length, normalizedValue.length) > bestLength
        ) {
          bestMatch = entry.character;
          bestLength = Math.min(candidate.length, normalizedValue.length);
        }
      });
    });
    return bestMatch;
  };
}

function buildSelector(history) {
  const poolPullCounts = {};
  const poolLatestRecordAt = {};
  let totalPulls = 0;
  let latestRecordAt = null;

  history.forEach((record) => {
    const poolId = getHistoryPoolId(record);
    const recordAt = toIsoTimestamp(record);
    if (poolId) {
      if (!isGiftHistoryPull(record)) {
        totalPulls += 1;
        poolPullCounts[poolId] = (poolPullCounts[poolId] || 0) + 1;
      }
      if (recordAt && (!poolLatestRecordAt[poolId] || recordAt > poolLatestRecordAt[poolId])) {
        poolLatestRecordAt[poolId] = recordAt;
      }
    }
    if (recordAt && (!latestRecordAt || recordAt > latestRecordAt)) {
      latestRecordAt = recordAt;
    }
  });

  return {
    totalPulls,
    latestRecordAt,
    poolPullCounts,
    poolLatestRecordAt,
  };
}

function buildGroupPool(groupType, groupSubtype = null, selectedPools = []) {
  const baseType = groupType === 'weapon_limited' || groupType === 'weapon_standard' ? 'weapon' : groupType;
  const profiles = new Set(selectedPools.map((pool) => resolvePoolCapabilities(pool).ruleProfile).filter(Boolean));
  const seriesKeys = new Set(selectedPools.map((pool) => resolvePoolCapabilities(pool).seriesKey).filter(Boolean));
  const scopeLabel = groupSubtype ? `${groupType}:${groupSubtype}` : groupType;

  return {
    id: `${POOL_GROUP_PREFIX}${scopeLabel}`,
    name: GROUP_TYPE_LABELS[scopeLabel] || GROUP_TYPE_LABELS[groupType] || scopeLabel,
    type: baseType,
    subtype: groupSubtype,
    extra_rule_profile: profiles.size === 1 ? Array.from(profiles)[0] : null,
    extra_series_key: seriesKeys.size === 1 ? Array.from(seriesKeys)[0] : null,
    isGroupMode: true,
    isAllPoolsOverview: groupType === 'all',
    up_character: null,
    locked: true,
  };
}

function isLimitedPoolType(type) {
  return type === 'limited' || type === 'limited_character';
}

function buildCheckLimitedInFirstN({ history, accountHistory, poolCatalog, currentPool }) {
  const poolLookup = buildPoolLookup(poolCatalog);
  const targetTimeline = currentPool?.isGroupMode
    ? history.filter((item) => !isGiftHistoryPull(item) && !isFreeHistoryPull(item))
    : buildScopedPaidHistoryTimeline({
        history: accountHistory,
        pools: poolCatalog,
        pool: currentPool,
        scopeType: 'target',
      });
  let firstTargetIndex = 0;

  for (let index = 0; index < targetTimeline.length; index += 1) {
    const item = targetTimeline[index];
    const sourcePool = poolLookup.get(getHistoryPoolId(item)) || currentPool;
    if (isTargetSixStarHistoryRecord(item, sourcePool)) {
      firstTargetIndex = index + 1;
      break;
    }
  }

  return {
    firstTargetIndex,
    firstLimitedIndex120: firstTargetIndex > 0 && firstTargetIndex <= 120 ? firstTargetIndex : 0,
    firstLimitedIndex80: firstTargetIndex > 0 && firstTargetIndex <= 80 ? firstTargetIndex : 0,
    validPullCount: targetTimeline.length,
  };
}

function buildAllOverviewCharacterStats({ history, selectedPools, crossPoolPityMap, includeFreePullsInStats }) {
  return Object.fromEntries(
    ALL_OVERVIEW_FILTER_BUCKETS.map((bucket) => {
      const bucketPools = selectedPools.filter((pool) => getOverviewPoolBucket(pool) === bucket);
      const bucketPoolIds = new Set(bucketPools.map(getPoolId).filter(Boolean));
      const bucketHistory = history.filter((record) => bucketPoolIds.has(getHistoryPoolId(record)));
      const limitedPoolIds = new Set(
        bucketPools
          .filter((pool) => {
            const capabilities = resolvePoolCapabilities(pool);
            return capabilities.basePoolType === 'limited' && capabilities.entityType === 'character';
          })
          .map(getPoolId)
          .filter(Boolean)
      );

      return [
        bucket,
        buildCharacterStats({
          history: bucketHistory,
          isLimitedPool: false,
          crossPoolPityMap,
          limitedPoolIds,
          includeFreePullsInStats,
        }),
      ];
    })
  );
}

function buildStatsVariant({
  history,
  rawHistory,
  accountHistory,
  poolCatalog,
  currentPool,
  selectedPools,
  allLimitedHistory,
  crossPoolPityMap,
  resolveCharacter,
  includeFreePullsInStats,
}) {
  const base = buildPoolStats({
    normalizedCurrentPoolHistory: history,
    currentPool,
    allLimitedHistory,
    accountHistory,
    poolCatalog,
    currentPoolId: currentPool.id,
    selectedPools,
    resolveCharacter,
    includeFreePullsInStats,
    audience: 'personal',
  });
  const limitedPoolIds = currentPool.isGroupMode
    ? new Set(
        selectedPools
          .filter((pool) => isLimitedPoolType(pool?.type))
          .map(getPoolId)
          .filter(Boolean)
      )
    : null;

  return {
    ...base,
    characterStats: buildCharacterStats({
      history,
      isLimitedPool: isLimitedPoolType(currentPool?.type),
      crossPoolPityMap,
      limitedPoolIds,
      includeFreePullsInStats,
    }),
    checkLimitedInFirstN: buildCheckLimitedInFirstN({
      history,
      accountHistory,
      poolCatalog,
      currentPool,
    }),
    hasReceivedFreeTen: (base.stats.rewardFreePullCount ?? base.stats.freePullCount) > 0,
    overviewCharacterStats: currentPool.isAllPoolsOverview
      ? buildAllOverviewCharacterStats({
          history,
          selectedPools,
          crossPoolPityMap,
          includeFreePullsInStats,
        })
      : null,
    splitOverviewStats: currentPool.isAllPoolsOverview
      ? buildDashboardOverviewSplitStats({
          history,
          selectedPools,
          includeFreePullsInStats,
          resolveCharacter,
        })
      : null,
    dashboardResourceSummary: buildDashboardResourceSummary({
      isAllPoolsOverview: currentPool.isAllPoolsOverview,
      pools: selectedPools,
      history: rawHistory,
      includeFreePullsInStats,
      stats: base.stats,
    }),
  };
}

function buildStatsView({
  history,
  rawHistory,
  accountHistory,
  poolCatalog,
  currentPool,
  selectedPools,
  allLimitedHistory,
  crossPoolPityMap,
  resolveCharacter,
}) {
  const options = {
    history,
    rawHistory,
    accountHistory,
    poolCatalog,
    currentPool,
    allLimitedHistory,
    selectedPools,
    crossPoolPityMap,
    resolveCharacter,
  };

  return {
    excludeFree: buildStatsVariant({ ...options, includeFreePullsInStats: false }),
    includeFree: buildStatsVariant({ ...options, includeFreePullsInStats: true }),
  };
}

function sanitizeTimelineSections(sections = []) {
  return (Array.isArray(sections) ? sections : []).map((section) => ({
    ...section,
    entries: (Array.isArray(section?.entries) ? section.entries : []).map((entry) => {
      const { sourceRecordKeys: _sourceRecordKeys, sourceBatchKeys: _sourceBatchKeys, ...safeEntry } = entry;
      return safeEntry;
    }),
  }));
}

function buildDashboard(history, pools, poolManifest, resolveCharacter, { originalHistory = history, entries = [], characters = [] } = {}) {
  const poolLookup = buildPoolLookup(poolManifest);
  const annotatedHistory = annotateInfoBookPulls(history, buildInfoBookPoolList(pools, poolManifest))
    .slice()
    .sort(compareHistoryTimelineAsc);
  const allLimitedHistory = annotatedHistory.filter((record) => {
    const capabilities = resolvePoolCapabilities(poolLookup.get(getHistoryPoolId(record)));
    return capabilities.entityType === 'character' && capabilities.basePoolType === 'limited';
  });
  const normalizedAnnotatedHistory = normalizeForPoolStats(annotatedHistory, poolLookup);
  const groupScopes = buildGroupScopes(poolManifest);
  const historyByPoolId = new Map();

  annotatedHistory.forEach((record) => {
    const poolId = getHistoryPoolId(record);
    if (!poolId) return;
    if (!historyByPoolId.has(poolId)) historyByPoolId.set(poolId, []);
    historyByPoolId.get(poolId).push(record);
  });

  const views = {};
  poolManifest.forEach((pool) => {
    const poolId = getPoolId(pool);
    const poolHistory = historyByPoolId.get(poolId) || [];
    const crossPoolPityMap = buildCapabilityCrossPoolPityMap(annotatedHistory, poolManifest, [pool]);
    views[poolId] = buildStatsView({
      history: normalizeForPoolStats(poolHistory, poolLookup, pool),
      rawHistory: poolHistory,
      accountHistory: annotatedHistory,
      poolCatalog: poolManifest,
      currentPool: pool,
      selectedPools: [pool],
      allLimitedHistory,
      crossPoolPityMap,
      resolveCharacter,
    });
  });

  groupScopes.forEach(({ type: groupType, subtype: groupSubtype }) => {
    const selectedPools = getPoolsForGroupType(poolManifest, groupType, groupSubtype);
    const selectedPoolIds = new Set(selectedPools.map(getPoolId).filter(Boolean));
    const groupHistory = annotatedHistory.filter((record) => selectedPoolIds.has(getHistoryPoolId(record)));
    const currentPool = buildGroupPool(groupType, groupSubtype, selectedPools);
    const crossPoolPityMap = buildCapabilityCrossPoolPityMap(annotatedHistory, poolManifest, selectedPools);
    views[currentPool.id] = buildStatsView({
      history: normalizeForPoolStats(groupHistory, poolLookup),
      rawHistory: groupHistory,
      accountHistory: annotatedHistory,
      poolCatalog: poolManifest,
      currentPool,
      selectedPools,
      allLimitedHistory,
      crossPoolPityMap,
      resolveCharacter,
    });
  });

  const withCoverage = (viewId, selectedPools) => {
    const ids = new Set(selectedPools.map(getPoolId));
    const source = originalHistory.filter(row => ids.has(getHistoryPoolId(row)));
    const selectedEntries = entries.filter(row => ids.has(getHistoryPoolId(row)));
    for (const [key, includeFree] of [['excludeFree', false], ['includeFree', true]]) {
      const view = views[viewId][key];
      const coverage = personalAnalysisCoverage({ history: source, entries: selectedEntries, pools: selectedPools, characters, includeFree });
      views[viewId][key] = applyPersonalAnalysisCoverage(view, coverage);
      if (view.splitOverviewStats) {
        const split = {};
        for (const type of ['character', 'weapon']) {
          const typePools = selectedPools.filter(pool => resolvePoolCapabilities(pool).entityType === type);
          const typeIds = new Set(typePools.map(getPoolId));
          split[type] = applyPersonalAnalysisCoverage({ stats: view.splitOverviewStats[type] }, personalAnalysisCoverage({
            history: source.filter(row => typeIds.has(getHistoryPoolId(row))),
            entries: selectedEntries.filter(row => typeIds.has(getHistoryPoolId(row))), pools: typePools, characters, includeFree,
          })).stats;
        }
        views[viewId][key].splitOverviewStats = split;
      }
    }
  };
  poolManifest.forEach(pool => withCoverage(getPoolId(pool), [pool]));
  groupScopes.forEach(({ type, subtype }) => {
    const selected = getPoolsForGroupType(poolManifest, type, subtype);
    withCoverage(buildGroupPool(type, subtype, selected).id, selected);
  });

  const timelineViews = Object.fromEntries(
    ['zh-CN', 'en-US'].map((locale) => {
      const localizedViews = {};

      poolManifest.forEach((pool) => {
        const poolId = getPoolId(pool);
        const poolHistory = normalizeForPoolStats(historyByPoolId.get(poolId) || [], poolLookup, pool);
        const crossPoolPityMap = buildCapabilityCrossPoolPityMap(annotatedHistory, poolManifest, [pool]);
        const variant = views[poolId]?.excludeFree;
        const analysisPity = getPoolAnalysisPityState(pool, variant?.stats, variant?.effectivePity);
        const section = buildSinglePoolTimelineSection({
          pool,
          history: poolHistory,
          currentPityOverride: analysisPity.displayPity6,
          currentPity5Override: analysisPity.displayPity5,
          currentTargetPullsOverride: analysisPity.maxPity6,
          crossPoolPityMap,
          locale,
          resolveCharacter,
        });
        localizedViews[poolId] = sanitizeTimelineSections(section ? [section] : []);
      });

      groupScopes.forEach(({ type: groupType, subtype: groupSubtype }) => {
        const selectedPools = getPoolsForGroupType(poolManifest, groupType, groupSubtype);
        const groupPool = buildGroupPool(groupType, groupSubtype, selectedPools);
        const crossPoolPityMap = buildCapabilityCrossPoolPityMap(annotatedHistory, poolManifest, selectedPools);
        localizedViews[groupPool.id] = sanitizeTimelineSections(
          buildOverviewTimelineSections({
            pools: selectedPools,
            history: normalizedAnnotatedHistory,
            analysisPityByPoolId: buildOverviewPoolAnalysisPityMap({
              pools: selectedPools,
              history: normalizedAnnotatedHistory,
              allLimitedHistory,
            }),
            crossPoolPityMap,
            locale,
            resolveCharacter,
          })
        );
      });

      return [locale, localizedViews];
    })
  );

  for (const localizedViews of Object.values(timelineViews)) {
    for (const sections of Object.values(localizedViews)) {
      for (const section of sections) {
        const stats = views[section.id]?.excludeFree?.stats;
        if (!stats?.personalData?.hasSupplements) continue;
        section.personalData = stats.personalData;
        section.totalPulls = stats.total;
        section.currentPity = stats.currentPity;
        section.currentPity5 = stats.currentPity5;
      }
    }
  }
  return { views, timelineViews,
    mergedUpAverage: buildMergedUpAverage({ history, pools: poolManifest, characters, entries }),
  };
}

function buildRecentSixStars(history, poolManifest, resolveCharacter, timelineViews) {
  const poolLookup = buildPoolLookup(poolManifest);
  const views = Object.values(timelineViews || {})[0] || {};

  return history
    .slice()
    .sort(compareHistoryTimelineAsc)
    .filter((record) => Number(record?.rarity) === 6)
    .slice(-6)
    .reverse()
    .map((record) => {
      const poolId = getHistoryPoolId(record);
      const pool = poolLookup.get(poolId);
      const capabilities = resolvePoolCapabilities(pool);
      const characterId = record?.character_id ?? record?.characterId ?? null;
      const resolvedCharacter = resolveCharacter(
        characterId ?? record?.character_name ?? record?.item_name ?? record?.name,
        { fuzzy: true }
      );
      const id = record?.id ?? record?.record_id ?? null;
      const acquisition = views[poolId]?.[0]?.acquisitions?.find(item => String(item.id) === String(id));

      return {
        id,
        poolId,
        poolVersion: getRecordPoolVersion(record),
        timestamp: cloneJsonData(record?.timestamp ?? record?.gacha_time ?? record?.created_at ?? null),
        rarity: Number(record.rarity),
        isStandard:
          capabilities.targetMode === 'four-target-equal'
            ? false
            : !capabilities.isResolved || capabilities.targetMode === 'none'
              ? true
              : normalizeIsStandard(record, capabilities.basePoolType, pool?.up_character || pool?.upCharacter),
        targetStatus: record.analysisTargetStatus,
        pity: acquisition?.intervalPulls ?? null,
        drawMethod: acquisition?.drawMethod ?? getHistoryDrawMethod(record),
        name: normalizeText(record?.character_name ?? record?.item_name ?? record?.name ?? resolvedCharacter?.name),
        character_id: characterId ?? resolvedCharacter?.id ?? null,
      };
    });
}

/**
 * 从已加载的数据构建可直接持久化的个人分析快照，不执行任何外部读取。
 */
export function buildPersonalAnalysisSnapshots({ history = [], pools = [], characters = [], userId, workbenchEntries = [] } = {}) {
  const historyArray = asArray(history);
  const poolsArray = asArray(pools);
  const charactersArray = asArray(characters);
  const ownedHistory = historyArray.filter((record) => record?.user_id === userId);
  const ownedEntries = asArray(workbenchEntries).filter(entry => entry.user_id === userId && !entry.deleted_at && !entry.deletedAt);
  const personal = preparePersonalAnalysisData({ history: ownedHistory, entries: ownedEntries, pools: poolsArray, characters: charactersArray });
  const personalAccounts = Map.groupBy(personal.history, getRecordAccountKey);
  const accountGroups = buildAccountGroups(ownedHistory);
  ownedEntries.forEach(entry => {
    const key = getRecordAccountKey(entry);
    if (accountGroups.some(group => group.accountKey === key)) return;
    const metadata = buildAccount(key, [entry]);
    accountGroups.push({ ...metadata, records: [], recordCount: 0, latestRecordAt: null });
  });
  const resolveCharacter = createSnapshotCharacterResolver(charactersArray);
  const catalogIndex = buildCatalogIndex(charactersArray);

  const accounts = accountGroups.map(toPublicAccount);
  const owner = {
    accounts,
    defaultAccountKey: accounts[0]?.accountKey || null,
    summary: buildSummaryStats({
      history: personal.history,
      pools: poolsArray,
      user: { id: userId },
      characters: charactersArray,
      audience: 'personal',
    }),
  };
  const scopes = accountGroups.map((accountGroup) => {
    const account = toPublicAccount(accountGroup);
    const entries = personal.entries.filter(entry => getRecordAccountKey(entry) === account.accountKey);
    const poolManifest = buildPoolManifest([...accountGroup.records, ...entries.map(entry => ({ poolId: entry.poolId ?? entry.pool_id }))], poolsArray, userId);
    const poolLookup = buildPoolLookup(poolManifest);
    const personalHistory = (personalAccounts.get(account.accountKey) || []).map(record => {
      if (Number(record.rarity) !== 6) return record;
      const pool = poolLookup.get(getHistoryPoolId(record));
      const capabilities = resolvePoolCapabilities(pool);
      const references = buildRecordReferences(record, capabilities, catalogIndex);
      return { ...record, analysisTargetStatus: classifyHistorySixStarTarget(record, pool, references || undefined, capabilities) };
    });
    const selector = buildSelector(personalHistory);
    poolManifest.forEach(pool => {
      const id = getPoolId(pool);
      const coverage = personalAnalysisCoverage({ history: accountGroup.records.filter(row => getHistoryPoolId(row) === id),
        entries: entries.filter(entry => getHistoryPoolId(entry) === id), pools: [pool], characters: charactersArray, includeFree: true });
      if (coverage.hasSupplements) selector.poolPullCounts[id] = coverage.metrics.combined.totalPulls;
    });
    selector.totalPulls = Object.values(selector.poolPullCounts).reduce((sum, count) => sum + count, 0);
    const dashboard = buildDashboard(personalHistory, poolsArray, poolManifest, resolveCharacter,
      { originalHistory: accountGroup.records, entries, characters: charactersArray });
    return {
      scopeKey: account.accountKey,
      sourceGameUid: account.gameUid,
      sourceServerScope: account.serverScope,
      payload: {
        account,
        poolManifest,
        selector,
        dashboard,
        simulatorInheritance: packInheritanceProjection(
          buildSimulatorInheritanceProjection({
            history: accountGroup.records,
            pools: buildInfoBookPoolList(poolsArray, poolManifest),
            currentUserId: userId,
            accountKey: account.accountKey,
          })
        ),
        recentSixStars: buildRecentSixStars(personalHistory, poolManifest, resolveCharacter, dashboard.timelineViews),
      },
    };
  });

  const allViews = scopes.map(scope => scope.payload.dashboard.views[`${POOL_GROUP_PREFIX}all`].excludeFree.stats);
  if (allViews.some(stats => stats.personalData?.hasSupplements)) {
    owner.summary.total = allViews.reduce((sum, stats) => sum + stats.total, 0);
    owner.summary.sixStar = allViews.reduce((sum, stats) => sum + stats.totalSixStar, 0);
    owner.summary.fiveStar = allViews.reduce((sum, stats) => sum + stats.counts[5], 0);
    owner.summary.counts = Object.fromEntries([6, '6_std', '6_unknown', 5, 4].map(key => [key,
      allViews.reduce((sum, stats) => sum + stats.counts[key], 0)]));
    owner.summary.personalData = { hasSupplements: true, totalKnown: allViews.every(stats => stats.personalData?.totalKnown !== false) };
  }
  return { owner, scopes };
}

export default buildPersonalAnalysisSnapshots;
