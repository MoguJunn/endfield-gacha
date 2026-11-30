// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCloudSync } from '../useCloudSync.js';
import {
  loadAccountGachaAnalysis,
  loadAccountGachaData,
} from '../../../services/accountGachaDataService.js';
import {
  loadAllPoolsForCatalog,
  loadVisiblePools,
} from '../../../services/poolReadService.js';
import {
  usePersonalDataStore,
  usePersonalAnalysisStore,
  useAuthStore,
  usePoolStore,
} from '../../../stores/index.js';
import { createPersonalDataInitialState } from '../../../stores/usePersonalDataStore.js';
import { createPersonalAnalysisInitialState } from '../../../stores/usePersonalAnalysisStore.js';
import * as snapshotChanges from '../../../services/snapshotChangeService.js';
import { getAppLocale } from '../../../i18n/index.js';

vi.mock('../../../services/bootstrapService.js', () => ({
  getBootstrapVisiblePools: vi.fn().mockResolvedValue([]),
}));

vi.mock('../../../services/poolReadService.js', async (importOriginal) => ({
  ...await importOriginal(),
  loadAllPoolsForCatalog: vi.fn(),
  loadVisiblePools: vi.fn(),
}));

vi.mock('../../../services/accountGachaDataService.js', () => ({
  deleteAccountGachaPool: vi.fn(),
  deleteAccountGachaPoolHistory: vi.fn(),
  deleteAccountGachaRecords: vi.fn(),
  deleteAllAccountGachaData: vi.fn(),
  loadAccountGachaAnalysis: vi.fn(),
  loadAccountGachaData: vi.fn(),
  saveAccountGachaData: vi.fn(),
}));

describe('useCloudSync.loadCloudData', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAuthStore.setState({ user: null, authResolved: true });
    usePersonalDataStore.setState(createPersonalDataInitialState());
    usePersonalAnalysisStore.setState(createPersonalAnalysisInitialState());
    usePoolStore.setState({
      pools: [],
      currentPoolId: null,
      currentGameUid: 'account-current',
    });
    loadVisiblePools.mockResolvedValue([{ id: 'visible-pool', name: 'Visible' }]);
    loadAllPoolsForCatalog.mockResolvedValue([{ id: 'catalog-pool', name: 'Catalog' }]);
    loadAccountGachaAnalysis.mockResolvedValue({
      availability: 'ready',
      schemaVersion: 1,
      owner: { defaultAccountKey: 'account-current' },
      scope: {
        account: { accountKey: 'account-current' },
        poolManifest: [{ id: 'snapshot-pool', name: 'Snapshot' }],
        selector: { poolPullCounts: { 'snapshot-pool': 1 } },
      },
      source: 'site-session',
      meta: { ownerId: 'user-1', accountKey: 'account-current' },
      warnings: [],
    });
  });

  it('同版本同账号同视图的检查不下载分析，也不替换当前页面快照', async () => {
    useAuthStore.setState({ user: { id: 'user-1' } });
    usePersonalDataStore.setState({ ...createPersonalDataInitialState(), ownerId: 'user-1', phase: 'ready', hasSnapshot: true });
    usePoolStore.setState({ currentPoolId: 'p', currentGameUid: 'account-current' });
    usePersonalAnalysisStore.setState({ ...createPersonalAnalysisInitialState(), ownerId: 'user-1', availability: 'ready',
      scope: { dashboard: { views: { p: {} } } },
      meta: { clientSnapshotVersion: 'a1', ownerId: 'user-1', accountKey: 'account-current', viewKey: 'p', locale: getAppLocale() } });
    const check = vi.spyOn(snapshotChanges, 'checkSnapshotVersions').mockResolvedValue({ personal: { analysis: 'a1' } });
    const scope = usePersonalAnalysisStore.getState().scope;
    const { result, unmount } = renderHook(() => useCloudSync({ showToast: vi.fn() }));
    let response;
    await act(async () => { response = await result.current.refreshPersonalData({ id: 'user-1' }, { kind: 'explicit' }); });
    expect(response).toMatchObject({ ok: true, unchanged: true, applied: false });
    expect(loadAccountGachaAnalysis).not.toHaveBeenCalled();
    expect(usePersonalAnalysisStore.getState().scope).toBe(scope);
    expect(usePersonalDataStore.getState().refreshing).toBe(false);
    unmount(); check.mockRestore();
  });

  it('初始化读取 analysis 并合并 poolManifest，不调用旧 records 读取', async () => {
    const { result } = renderHook(() => useCloudSync({ showToast: vi.fn() }));

    let snapshot;
    await act(async () => {
      snapshot = (await result.current.refreshPersonalData({ id: 'user-1' }, { preferredGameUid: 'account-current' })).data;
    });

    expect(loadAccountGachaAnalysis).toHaveBeenCalledWith(expect.objectContaining({
      accountKey: 'account-current',
      viewKey: '__group_all',
    }));
    expect(loadAccountGachaData).not.toHaveBeenCalled();
    expect(snapshot).toMatchObject({
      kind: 'analysis',
      ownerId: 'user-1',
      analysis: { availability: 'ready' },
    });
    expect(snapshot).not.toHaveProperty('history');
    expect(usePoolStore.getState().pools.map((pool) => pool.id)).toEqual([
      'snapshot-pool',
      'visible-pool',
    ]);
    expect(loadAllPoolsForCatalog).not.toHaveBeenCalled();
  });

  it('个人读取尚未返回即可看到公共目录，换号后迟到的失败不会清掉目录或新账号快照', async () => {
    const pending = Promise.withResolvers();
    loadAccountGachaAnalysis.mockReturnValueOnce(pending.promise);
    useAuthStore.setState({ user: { id: 'first' }, authResolved: true });
    const { result } = renderHook(() => useCloudSync({ showToast: vi.fn() }));
    let first;
    act(() => { first = result.current.refreshPersonalData({ id: 'first' }); });
    await waitFor(() => expect(usePoolStore.getState().pools.map(p => p.id)).toContain('visible-pool'));
    expect(usePersonalAnalysisStore.getState().scope).toBeNull();
    act(() => useAuthStore.setState({ user: { id: 'user-1' } }));
    await act(async () => { await result.current.refreshPersonalData({ id: 'user-1' }); });
    await act(async () => { pending.reject(new Error('合成个人服务 503')); await first; });
    expect(usePersonalAnalysisStore.getState().ownerId).toBe('user-1');
    expect(usePoolStore.getState().pools.map(p => p.id)).toContain('visible-pool');
  });

  it('旧本地账号不存在时不带 accountKey 重试一次并恢复默认分析', async () => {
    const notFoundError = Object.assign(new Error('account not found'), {
      code: 'personal_analysis_account_not_found',
    });
    loadAccountGachaAnalysis
      .mockRejectedValueOnce(notFoundError)
      .mockResolvedValueOnce({
        availability: 'ready',
        schemaVersion: 1,
        owner: { defaultAccountKey: 'account-default' },
        scope: {
          account: { accountKey: 'account-default' },
          poolManifest: [],
        },
        source: 'site-session',
        meta: { ownerId: 'user-1', accountKey: 'account-default' },
        warnings: [],
      });
    const { result } = renderHook(() => useCloudSync({ showToast: vi.fn() }));

    let snapshot;
    await act(async () => {
      snapshot = await result.current.loadCloudData({ id: 'user-1' }, { preferredGameUid: 'account-removed' });
    });

    expect(loadAccountGachaAnalysis).toHaveBeenNthCalledWith(1, expect.objectContaining({
      accountKey: 'account-removed',
      viewKey: '__group_all',
    }));
    expect(loadAccountGachaAnalysis).toHaveBeenNthCalledWith(2, expect.objectContaining({
      viewKey: '__group_all',
    }));
    expect(snapshot.analysis.meta.accountKey).toBe('account-default');
  });

  it('正式目录替换个人分析旧快照中的明河前瞻角色与武器池', async () => {
    const character = { id: 'special_1_6_2', name: '烟火邀星河', type: 'limited', up_character: '明河', start_time: '2026-11-05T04:00:00Z' };
    const weapon = { id: 'weaponbox_1_6_2', name: '月映申领', type: 'weapon', up_character: '唤月', start_time: character.start_time };
    loadVisiblePools.mockResolvedValue([character, weapon]);
    loadAccountGachaAnalysis.mockResolvedValue({
      availability: 'ready', meta: { ownerId: 'user-1' },
      scope: { poolManifest: [
        { ...character, id: 'special_manual_limited_pool_us8t52_20261105_14pdl0' },
        { ...weapon, id: 'weaponbox_manual_weapon_pool_1bv5uc_20261105_1nb5dl' },
      ] },
    });
    const { result } = renderHook(() => useCloudSync({ showToast: vi.fn() }));
    await act(async () => {
      await result.current.refreshPersonalData({ id: 'user-1' });
    });
    expect(usePoolStore.getState().pools.map(pool => pool.id)).toEqual([character.id, weapon.id]);
  });

  it('building poll 复用公共卡池并跳过目录网络读取', async () => {
    usePersonalDataStore.getState().setPublicPools([
      { id: 'cached-public-pool', name: 'Cached' },
    ]);
    loadAccountGachaAnalysis.mockResolvedValue({
      availability: 'building',
      schemaVersion: 1,
      owner: null,
      scope: null,
      source: 'site-session',
      meta: { ownerId: 'user-1', retryAfterSeconds: 3 },
      warnings: [],
    });
    const { result } = renderHook(() => useCloudSync({ showToast: vi.fn() }));

    let response;
    await act(async () => {
      response = await result.current.refreshPersonalData({ id: 'user-1' }, {
        kind: 'building-poll',
        reason: 'building_poll',
      });
    });

    expect(response.ok).toBe(true);
    expect(loadAccountGachaAnalysis).toHaveBeenCalledTimes(1);
    expect(loadVisiblePools).not.toHaveBeenCalled();
    expect(loadAllPoolsForCatalog).not.toHaveBeenCalled();
    expect(usePoolStore.getState().pools.map((pool) => pool.id)).toContain(
      'cached-public-pool'
    );
  });

  it('当前选择与分析账号不同时自动刷新对应账号且不重复', async () => {
    useAuthStore.setState({ user: { id: 'user-1' }, authResolved: true });
    usePersonalDataStore.getState().switchOwner('user-1');
    usePersonalDataStore.setState({ phase: 'ready', hasSnapshot: true });
    usePersonalAnalysisStore.setState({
      ownerId: 'user-1',
      availability: 'ready',
      scope: { account: { accountKey: 'account-old' } },
      meta: { ownerId: 'user-1', accountKey: 'account-old' },
    });
    usePoolStore.setState({ currentGameUid: 'account-new' });
    loadAccountGachaAnalysis.mockResolvedValue({
      availability: 'ready',
      schemaVersion: 1,
      owner: { defaultAccountKey: 'account-new' },
      scope: {
        account: {
          accountKey: 'account-new',
          gameUid: 'game-new',
          serverScope: 'server-new',
          region: 'cn',
        },
        poolManifest: [],
      },
      source: 'site-session',
      meta: { ownerId: 'user-1', accountKey: 'account-new' },
      warnings: [],
    });

    renderHook(() => useCloudSync({ showToast: vi.fn() }));

    await waitFor(() => {
      expect(loadAccountGachaAnalysis).toHaveBeenCalledWith(expect.objectContaining({
        accountKey: 'account-new',
        viewKey: '__group_all',
      }));
      expect(usePersonalAnalysisStore.getState().meta?.accountKey).toBe('account-new');
    });
    expect(loadAccountGachaAnalysis).toHaveBeenCalledTimes(1);
  });

  it('analysis building 时不重复触发账号 scope 刷新', async () => {
    useAuthStore.setState({ user: { id: 'user-1' }, authResolved: true });
    usePersonalDataStore.getState().switchOwner('user-1');
    usePersonalDataStore.setState({ phase: 'ready', hasSnapshot: true });
    usePersonalAnalysisStore.setState({
      ownerId: 'user-1',
      availability: 'building',
      scope: null,
      meta: { ownerId: 'user-1', accountKey: 'account-old' },
    });
    usePoolStore.setState({ currentGameUid: 'account-new' });

    renderHook(() => useCloudSync({ showToast: vi.fn() }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(loadAccountGachaAnalysis).not.toHaveBeenCalled();
  });

  it('切换卡池时只请求新卡池对应的分析 view', async () => {
    useAuthStore.setState({ user: { id: 'user-1' }, authResolved: true });
    usePersonalDataStore.getState().switchOwner('user-1');
    usePersonalDataStore.setState({ phase: 'ready', hasSnapshot: true });
    usePersonalAnalysisStore.setState({
      ownerId: 'user-1',
      availability: 'ready',
      scope: {
        account: { accountKey: 'account-current' },
        dashboard: { views: { 'pool-old': { total: 1 } } },
      },
      meta: { ownerId: 'user-1', accountKey: 'account-current' },
    });
    usePoolStore.setState({
      currentGameUid: 'account-current',
      currentPoolId: 'pool-old',
    });
    loadAccountGachaAnalysis.mockResolvedValue({
      availability: 'ready',
      schemaVersion: 1,
      owner: { defaultAccountKey: 'account-current' },
      scope: {
        account: { accountKey: 'account-current' },
        poolManifest: [],
        dashboard: { views: { 'pool-new': { total: 2 } } },
      },
      source: 'site-session',
      meta: { ownerId: 'user-1', accountKey: 'account-current' },
      warnings: [],
    });

    renderHook(() => useCloudSync({ showToast: vi.fn() }));
    expect(loadAccountGachaAnalysis).not.toHaveBeenCalled();

    act(() => {
      usePoolStore.setState({ currentPoolId: 'pool-new' });
    });

    await waitFor(() => {
      expect(loadAccountGachaAnalysis).toHaveBeenCalledWith(expect.objectContaining({
        accountKey: 'account-current',
        viewKey: 'pool-new',
      }));
    });
    expect(loadAccountGachaAnalysis).toHaveBeenCalledTimes(1);
  });

  it('快速 B 到 C 切换不会把 C 合并进 B 的在途请求', async () => {
    useAuthStore.setState({ user: { id: 'user-1' }, authResolved: true });
    usePersonalDataStore.getState().switchOwner('user-1');
    usePersonalDataStore.setState({ phase: 'ready', hasSnapshot: true });
    usePersonalAnalysisStore.setState({
      ownerId: 'user-1',
      availability: 'ready',
      scope: { account: { accountKey: 'account-a' } },
      meta: { ownerId: 'user-1', accountKey: 'account-a' },
    });
    usePoolStore.setState({ currentGameUid: 'account-a' });

    let resolveAccountB;
    const accountBPromise = new Promise((resolve) => {
      resolveAccountB = resolve;
    });
    const analysisFor = (accountKey) => ({
      availability: 'ready',
      schemaVersion: 1,
      owner: { defaultAccountKey: accountKey },
      scope: {
        account: { accountKey, gameUid: accountKey, serverScope: '1', region: 'cn' },
        poolManifest: [],
        selector: { poolPullCounts: {} },
      },
      source: 'site-session',
      meta: { ownerId: 'user-1', accountKey },
      warnings: [],
    });
    loadAccountGachaAnalysis.mockImplementation(({ accountKey }) => {
      if (accountKey === 'account-b') return accountBPromise;
      return Promise.resolve(analysisFor(accountKey));
    });

    renderHook(() => useCloudSync({ showToast: vi.fn() }));

    act(() => {
      usePoolStore.setState({ currentGameUid: 'account-b' });
    });
    await waitFor(() => {
      expect(loadAccountGachaAnalysis).toHaveBeenCalledWith(expect.objectContaining({
        accountKey: 'account-b',
        viewKey: '__group_all',
      }));
    });

    act(() => {
      usePoolStore.setState({ currentGameUid: 'account-c' });
    });
    await waitFor(() => {
      expect(loadAccountGachaAnalysis).toHaveBeenCalledWith(expect.objectContaining({
        accountKey: 'account-c',
        viewKey: '__group_all',
      }));
      expect(usePersonalAnalysisStore.getState().meta?.accountKey).toBe('account-c');
    });

    await act(async () => {
      resolveAccountB(analysisFor('account-b'));
      await accountBPromise;
    });
    expect(usePersonalAnalysisStore.getState().meta?.accountKey).toBe('account-c');
  });
});
