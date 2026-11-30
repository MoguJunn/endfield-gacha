import { useState, useCallback, useRef, useMemo } from 'react';
import { isGiftHistoryPull } from '../../utils/historyInfoBook.js';
import {
  deleteAdminUserData,
  loadAdminUserData,
} from '../../services/admin/userDataService.js';

const USER_HISTORY_SAMPLE_LIMIT = 500;

const EMPTY_HISTORY_META = {
  sampleLimit: USER_HISTORY_SAMPLE_LIMIT,
  totalCount: 0,
  loadedCount: 0,
  isTruncated: false
};

/**
 * 用户数据查看器 Hook
 * 负责：加载/清理用户的卡池和抽卡记录数据
 */
export function useUserDataViewer(showToast) {
  const [selectedUserId, setSelectedUserId] = useState(null);
  const [userPools, setUserPools] = useState([]);
  const [userHistory, setUserHistory] = useState([]);
  const [userHistoryMeta, setUserHistoryMeta] = useState(EMPTY_HISTORY_META);
  const [userDataLoading, setUserDataLoading] = useState(false);
  const [userDataError, setUserDataError] = useState(null);
  const [expandedPools, setExpandedPools] = useState(new Set());
  const [actionLoading, setActionLoading] = useState(null);
  const selection = useRef({ userId: null, request: 0 });
  const mutation = useRef(null);

  // 加载用户数据
  const loadUserData = useCallback(async (userId) => {
    if (!userId) return;

    const ticket = { userId, request: selection.current.request + 1 };
    selection.current = ticket;
    setUserDataLoading(true);
    setUserDataError(null);
    setSelectedUserId(userId);
    setExpandedPools(new Set());
    setUserPools([]);
    setUserHistory([]);
    setUserHistoryMeta(EMPTY_HISTORY_META);

    try {
      const result = await loadAdminUserData(userId);
      if (selection.current !== ticket) return;
      if (result.userId !== userId) throw new Error('用户详情回执与所选账号不一致');
      const nextPools = result.pools || [];
      const nextHistory = result.history || [];
      const nextMeta = result.historyMeta || {};
      const totalCount = typeof nextMeta.totalCount === 'number' ? nextMeta.totalCount : nextHistory.length;

      setUserPools(nextPools);
      setUserHistory(nextHistory);
      setUserHistoryMeta({
        sampleLimit: nextMeta.sampleLimit || USER_HISTORY_SAMPLE_LIMIT,
        totalCount,
        loadedCount: nextHistory.length,
        isTruncated: Boolean(nextMeta.isTruncated ?? (totalCount > nextHistory.length))
      });
    } catch (error) {
      if (selection.current === ticket) setUserDataError(error.message);
    } finally {
      if (selection.current === ticket) setUserDataLoading(false);
    }
  }, []);

  const recordsByPool = useMemo(() => {
    const groups = new Map();
    for (const record of userHistory) {
      const group = groups.get(record.pool_id);
      if (group) group.push(record);
      else groups.set(record.pool_id, [record]);
    }
    return groups;
  }, [userHistory]);

  const drawnHistory = useMemo(() => userHistory.filter(record => !isGiftHistoryPull(record)), [userHistory]);

  // 展开/收起卡池
  const togglePoolExpand = useCallback((poolId) => {
    setExpandedPools(prev => {
      const next = new Set(prev);
      if (next.has(poolId)) {
        next.delete(poolId);
      } else {
        next.add(poolId);
      }
      return next;
    });
  }, []);

  // 获取用户统计
  const getUserStats = useCallback(() => {
    const userPoolCount = userPools.length;
    const sixStarCount = drawnHistory.filter(h => h.rarity === 6).length;
    const fiveStarCount = drawnHistory.filter(h => h.rarity === 5).length;
    return {
      userPoolCount,
      totalRecordCount: userHistoryMeta.totalCount,
      loadedRecordCount: userHistoryMeta.loadedCount,
      sampleLimit: userHistoryMeta.sampleLimit,
      isSampleTruncated: userHistoryMeta.isTruncated,
      drawCount: drawnHistory.length,
      giftCount: userHistory.length - drawnHistory.length,
      sixStarCount,
      fiveStarCount,
      fourStarCount: drawnHistory.filter(h => h.rarity === 4).length,
      threeStarCount: drawnHistory.filter(h => h.rarity === 3).length,
    };
  }, [userPools, userHistory, drawnHistory, userHistoryMeta]);

  // 获取卡池统计
  const getPoolStats = useCallback((poolId) => {
    const records = (recordsByPool.get(poolId) || []).filter(record => !isGiftHistoryPull(record));
    const total = records.length;
    const sixStar = records.filter(r => r.rarity === 6).length;
    const fiveStar = records.filter(r => r.rarity === 5).length;
    const fourStar = records.filter(r => r.rarity === 4).length;
    const threeStar = records.filter(r => r.rarity === 3).length;
    return { total, sixStar, fiveStar, fourStar, threeStar };
  }, [recordsByPool]);

  // 获取卡池记录
  const getPoolRecords = useCallback((poolId) => {
    return recordsByPool.get(poolId) || [];
  }, [recordsByPool]);

  const purgeRecords = useCallback(async (poolId) => {
    const { userId } = selection.current;
    if (!userId || mutation.current || userDataLoading || userDataError) return;
    const scope = poolId ? '该用户在此卡池的' : '该用户的全部';
    if (!window.confirm(`确定清空${scope}抽卡记录吗？此操作不可恢复。`)) return;

    const action = poolId ? 'purgePoolRecords' : 'purgeUserData';
    mutation.current = { userId, poolId };
    setActionLoading(mutation.current);
    try {
      const result = await deleteAdminUserData({ action, userId, poolId });
      if (result.userId !== userId || result.action !== action || (result.poolId || undefined) !== poolId) {
        throw new Error('清理回执与提交范围不一致');
      }
      if (selection.current.userId === userId) {
        await loadUserData(userId);
        if (selection.current.userId === userId) showToast(`已清空${scope}抽卡记录`, 'success');
      }
    } catch (error) {
      if (selection.current.userId === userId) showToast('清理记录失败: ' + error.message, 'error');
    } finally {
      mutation.current = null;
      setActionLoading(null);
    }
  }, [loadUserData, showToast, userDataError, userDataLoading]);

  const handleDeleteUserData = useCallback(() => purgeRecords(undefined), [purgeRecords]);

  return {
    selectedUserId,
    userPools,
    userHistory,
    userHistoryMeta,
    userDataLoading,
    userDataError,
    expandedPools,
    actionLoading,
    loadUserData,
    togglePoolExpand,
    getUserStats,
    getPoolStats,
    getPoolRecords,
    handleDeleteUserData,
    handleDeletePoolRecords: purgeRecords,
  };
}

export default useUserDataViewer;
