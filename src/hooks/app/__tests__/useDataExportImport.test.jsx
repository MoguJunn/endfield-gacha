// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { strToU8, zipSync } from 'fflate';

import { useDataExportImport } from '../useDataExportImport.js';
import { exportSignedAkegfHistory, loadAccountGachaData, loadAllAccountGachaHistoryForAccounts } from '../../../services/accountGachaDataService.js';
import { loadWorkbenchEntriesForExport, importWorkbenchEntries } from '../../../services/workbenchTransferService.js';
import { importRescueSupplements } from '../../../services/rescueImportService.js';
import { loadAllPoolsForCatalog } from '../../../services/poolReadService.js';
import { characterCache } from '../../../utils/characterUtils.js';
import {
  useAuthStore,
  useHistoryStore,
  usePersonalAnalysisStore,
  usePoolStore,
} from '../../../stores/index.js';
import { createPersonalAnalysisInitialState } from '../../../stores/usePersonalAnalysisStore.js';
import {
  buildExportContent,
  buildExportPayload,
  normalizeExportOptions,
} from '../../../utils/dataExport.js';

vi.mock('../../../services/accountGachaDataService.js', () => ({
  exportSignedAkegfHistory: vi.fn(),
  loadAccountGachaData: vi.fn(),
  loadAllAccountGachaHistoryForAccounts: vi.fn(),
}));
vi.mock('../../../services/poolReadService.js', async (importOriginal) => ({
  ...await importOriginal(),
  loadAllPoolsForCatalog: vi.fn(),
}));
vi.mock('../../../services/dataWorkbenchService.js', () => ({ loadWorkbenchContext: vi.fn() }));
vi.mock('../../../services/rescueImportService.js', () => ({ importRescueSupplements: vi.fn().mockResolvedValue({ saved: 1 }) }));
vi.mock('../../../services/workbenchTransferService.js', () => ({
  loadWorkbenchEntriesForExport: vi.fn().mockResolvedValue([]),
  importWorkbenchEntries: vi.fn().mockResolvedValue({ saved: 1, skipped: 0 }),
}));

vi.mock('../../../utils/dataExport.js', async (importOriginal) => ({
  buildDateBoundary: (await importOriginal()).buildDateBoundary,
  normalizeExportOptions: vi.fn((options = {}, context = {}) => ({
    format: context.defaultFormat,
    poolFilter: options.poolFilter || 'all',
    poolId: options.poolId || null,
    accountFilter: options.accountFilter || 'all',
    gameUid: options.gameUid || context.currentGameUid || null,
    dateFrom: options.dateFrom || '',
    dateTo: options.dateTo || '',
  })),
  buildExportPayload: vi.fn(({ history, options }) => ({ history, options })),
  buildExportContent: vi.fn().mockResolvedValue({
    content: '{}',
    mimeType: 'application/json',
    extension: 'json',
    fileName: 'export.json',
  }),
}));

vi.mock('../../../utils/characterUtils.js', () => ({
  characterCache: {
    load: vi.fn().mockResolvedValue(undefined),
    getAll: vi.fn(() => []),
  },
}));

vi.mock('../../../supabaseClient.js', () => ({
  supabase: null,
}));

vi.mock('../../../i18n/index.js', () => ({
  useI18n: () => ({ locale: 'zh-CN' }),
}));

function createCloudSync() {
  return {
    savePoolToCloud: vi.fn().mockResolvedValue(true),
    saveHistoryToCloud: vi.fn(async batch => ({ saved: { history: batch.length }, skipped: { history: 0 } })),
    refreshPersonalData: vi.fn(),
  };
}

describe('useDataExportImport export', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadAllPoolsForCatalog.mockResolvedValue([]);
    characterCache.getAll.mockReturnValue([]);
    loadAccountGachaData.mockResolvedValue({ history: [], meta: { ownerId: 'user-1', truncated: false } });
    window.localStorage.clear();
    window.sessionStorage.clear();
    useAuthStore.setState({ user: null, authResolved: true });
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:export'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    Object.defineProperty(HTMLAnchorElement.prototype, 'click', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
    usePoolStore.setState({
      pools: [{ id: 'pool-1', name: 'Pool 1' }],
      currentPoolId: 'pool-1',
      currentGameUid: 'game-1::server:1',
    });
    usePersonalAnalysisStore.setState(createPersonalAnalysisInitialState());
  });

  it('binds a file selected during initial session resolution to the restored owner', async () => {
    useAuthStore.setState({ user: null, authResolved: false });
    const cloudSync = createCloudSync();
    const showToast = vi.fn();
    const { result } = renderHook(() => useDataExportImport({ showToast, cloudSync }));
    const data = { formatId: 'internal_json_v3', schemaVersion: '3.0', pools: [{ id: 'test_p', name: '样本', type: 'standard' }],
      history: [{ id: 'one', poolId: 'test_p', rarity: 4, name: '四星', timestamp: '2026-02-01T00:00:00Z' }] };
    const target = { files: [new File([JSON.stringify(data)], 'backup.json')], value: 'backup.json' };
    act(() => result.current.handleImportFile({ target }));
    expect(result.current.pendingImport).toBeNull();
    act(() => useAuthStore.getState().login({ id: 'restored-owner' }, 'user'));
    await waitFor(() => expect(result.current.pendingImport?.ownerId).toBe('restored-owner'));
    expect(result.current.pendingImport.data.history).toHaveLength(1);
    expect(cloudSync.saveHistoryToCloud).not.toHaveBeenCalled();
  });

  it('downloads server-signed history with the selected filters and reports skipped records', async () => {
    useAuthStore.setState({ user: { id: 'user-1' }, authResolved: true });
    exportSignedAkegfHistory.mockResolvedValue({ archiveText: '{"info":{"version":"v1.2"}}', skippedCount: 2 });
    const showToast = vi.fn();
    const cloudSync = createCloudSync();
    const { result } = renderHook(() => useDataExportImport({ showToast, cloudSync }));
    await act(async () => expect(await result.current.handleExportAkegf({
      poolFilter: 'current', accountFilter: 'specific', gameUid: 'game-1::server:3',
      dateFrom: '2026-06-05', dateTo: '2026-06-05',
    }, { signed: true })).toBe(true));
    expect(exportSignedAkegfHistory).toHaveBeenCalledExactlyOnceWith({ expectedOwnerId: 'user-1',
      accountKey: 'game-1::server:3', poolId: 'pool-1', locale: 'zh-CN',
      start: new Date(2026, 5, 5).toISOString(), end: new Date(2026, 5, 6).toISOString() });
    expect(URL.createObjectURL).toHaveBeenCalledOnce();
    expect(HTMLAnchorElement.prototype.click).toHaveBeenCalledOnce();
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('已跳过 2 条'), 'warning');
    expect(buildExportContent).not.toHaveBeenCalled();
  });

  it('keeps AKEGF in the current account session without creating an import draft', async () => {
    act(() => useAuthStore.getState().login({ id: 'owner-a' }, 'user'));
    const cloudSync = createCloudSync();
    const showToast = vi.fn();
    const { result } = renderHook(() => useDataExportImport({ showToast, cloudSync }));
    const archive = { info: { version: 'v1.1' }, endfield: [{ uid: '000123', list: [{ kind: 'gift_weapon' }] }] };
    const file = new File([JSON.stringify(archive)], 'akegf.json');
    act(() => result.current.handleImportFile({ target: { files: [file], value: file.name } }));
    await waitFor(() => expect(result.current.akegfPreview).toEqual(archive));
    expect(result.current.pendingImport).toBeNull();
    expect(cloudSync.savePoolToCloud).not.toHaveBeenCalled();
    expect(cloudSync.saveHistoryToCloud).not.toHaveBeenCalled();
    act(() => useAuthStore.getState().login({ id: 'owner-b' }, 'user'));
    expect(result.current.akegfPreview).toBeNull();
    act(() => useAuthStore.getState().login({ id: 'owner-a' }, 'user'));
    expect(result.current.akegfPreview).toBeNull();
  });

  it.each([{ personalPools: [] }, { personalPools: [{ id: 'special_existing', name: '已有卡池', type: 'limited' }] }])(
    'uses the full catalog for LCX file validation when personal pools are $personalPools', async ({ personalPools }) => {
      const beginner = { id: 'beginner', name: '启程寻访', type: 'standard' };
      loadAllPoolsForCatalog.mockResolvedValue([beginner]);
      characterCache.getAll.mockReturnValue([{ id: 'chr_qiuli', name: '秋栗', type: 'character', rarity: 4 }]);
      usePoolStore.setState({ pools: personalPools });
      const showToast = vi.fn();
      const cloudSync = createCloudSync();
      const { result } = renderHook(() => useDataExportImport({ showToast, cloudSync }));
      const content = { code: 0, data: { uid: '12345', nickName: '样例', server: 'bilibili', serverId: '1',
        exportTs: '1792514648000', total: 1, list: [{ seqId: '1', gachaTs: '1769053079000', rarity: 4,
          poolName: '启程寻访', isFree: false, charId: '23', charName: '秋栗' }] } };
      const input = { files: [new File([JSON.stringify(content)], '1.txt', { type: 'text/plain' })], value: '1.txt' };

      act(() => result.current.handleImportFile({ target: input }));
      await waitFor(() => expect(result.current.pendingImport?.data.history).toHaveLength(1));

      expect(result.current.pendingImport.data.history[0]).toMatchObject({ poolId: 'beginner', serverScope: 'bilibili', character_id: 'chr_qiuli' });
      expect(loadAllPoolsForCatalog).toHaveBeenCalledTimes(1);
      expect(usePoolStore.getState().pools).toBe(personalPools);
      expect(cloudSync.saveHistoryToCloud).not.toHaveBeenCalled();
      expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ source: 'import.filePreview' }));
      expect(input.value).toBe('');
    }
  );

  it('loads the catalog before parsing a helper Excel file with no personal pool entry', async () => {
    usePoolStore.setState({ pools: [] });
    loadAllPoolsForCatalog.mockResolvedValue([{ id: 'special_fixture', name: '测试寻访', type: 'limited', up_character: '黎风' }]);
    characterCache.getAll.mockReturnValue([{ id: 'chr_fixture', name: '黎风', type: 'character', rarity: 6 }]);
    const rows = [ ['UID', '12345'], ['卡池ID', '卡池名称', '获得内容', '抽取序列ID', '星级', '角色/武器ID', '记录类型', '间隔抽数', '抽卡时间'],
      ['special_fixture', '测试寻访', '黎风', '1', '6', 'chr_fixture', '角色', '40', '46311.5'] ];
    const sheet = '<worksheet><sheetData>' + rows.map((row, index) => `<row r="${index + 1}">` + row.map((value, column) =>
      `<c r="${String.fromCharCode(65 + column)}${index + 1}" t="inlineStr"><is><t>${value}</t></is></c>`).join('') + '</row>').join('') + '</sheetData></worksheet>';
    const bytes = zipSync({ 'xl/worksheets/sheet1.xml': strToU8(sheet) });
    const { result } = renderHook(() => useDataExportImport({ showToast: vi.fn(), cloudSync: createCloudSync() }));
    const input = { files: [new File([bytes], 'summary.xlsx')], value: 'summary.xlsx' };
    act(() => result.current.handleImportFile({ target: input }));
    await waitFor(() => expect(result.current.pendingImport?.data.workbenchEntries.length).toBeGreaterThan(0));
    expect(loadAllPoolsForCatalog).toHaveBeenCalledTimes(1);
    expect(result.current.pendingImport.data.pools[0].id).toBe('special_fixture');
  });

  it('does not generate an empty preview when an xlsx is only an aggregate analysis sheet', async () => {
    usePoolStore.setState({ pools: [] });
    loadAllPoolsForCatalog.mockResolvedValue([{ id: 'special_fixture', name: '测试寻访', type: 'limited' }]);
    characterCache.getAll.mockReturnValue([{ id: 'chr_fixture', name: '梨诺', type: 'character', rarity: 6 }]);
    const rows = [['熔火', '信使', '晨星'], [194, 34, 120], [3, 1, 4]];
    const sheet = '<worksheet><sheetData>' + rows.map((row, index) => `<row r="${index + 1}">` + row.map((value, column) =>
      `<c r="${String.fromCharCode(65 + column)}${index + 1}" t="inlineStr"><is><t>${value}</t></is></c>`).join('') + '</row>').join('') + '</sheetData></worksheet>';
    const bytes = zipSync({ 'xl/worksheets/sheet1.xml': strToU8(sheet) });
    const showToast = vi.fn();
    const cloudSync = createCloudSync();
    const { result } = renderHook(() => useDataExportImport({ showToast, cloudSync }));
    const input = { files: [new File([bytes], '终末地抽卡分析.xlsx')], value: '终末地抽卡分析.xlsx' };

    act(() => result.current.handleImportFile({ target: input }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.objectContaining({
      source: 'import.fileParse',
      message: expect.stringContaining('未能从 Excel 中识别到抽卡记录'),
    })));
    expect(result.current.pendingImport).toBeNull();
    expect(cloudSync.saveHistoryToCloud).not.toHaveBeenCalled();
  });

  it.each(['empty', 'rejected'])('does not generate an import preview when the catalog is %s', async outcome => {
    if (outcome === 'rejected') loadAllPoolsForCatalog.mockRejectedValueOnce(new Error('目录暂时不可用'));
    const showToast = vi.fn();
    const cloudSync = createCloudSync();
    const { result } = renderHook(() => useDataExportImport({ showToast, cloudSync }));
    const content = { code: 0, data: { uid: '12345', serverId: '1', total: 0, list: [] } };
    const input = { files: [new File([JSON.stringify(content)], '1.txt')], value: '1.txt' };
    act(() => result.current.handleImportFile({ target: input }));
    await waitFor(() => expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ source: 'import.fileParse', message: expect.stringContaining('目录') })));
    expect(result.current.pendingImport).toBeNull();
    expect(cloudSync.saveHistoryToCloud).not.toHaveBeenCalled();
    expect(input.value).toBe('');
  });

  it('retains the pending file preview and options across session expiry and recovery', () => {
    useAuthStore.setState({ user: { id: 'user-1' } });
    const cloudSync = createCloudSync();
    const { result } = renderHook(() => useDataExportImport({ showToast: vi.fn(), cloudSync }));
    const pending = { fileName: 'history.json', willSyncToCloud: true,
      data: { pools: [], history: [{ id: 'preview-1', gameUid: 'game-1' }] } };
    act(() => { result.current.setPendingImport(pending); });
    act(() => { useAuthStore.setState({ user: null }); });
    expect(result.current.pendingImport).toBeNull();
    act(() => { useAuthStore.setState({ user: { id: 'user-1' } }); });
    expect(result.current.pendingImport).toMatchObject({ ...pending, ownerId: 'user-1' });
    expect(cloudSync.saveHistoryToCloud).not.toHaveBeenCalled();
  });

  it('reports inserted, existing and conflicting guest rows in both notifications', async () => {
    const common = { poolId: 'pool-1', gameUid: 'fixture', serverId: '1', rarity: 4, timestamp: '2026-01-01T00:00:00Z', name: '样本' };
    const saved = ['1', '2'].map(seqId => ({ ...common, id: seqId, seqId }));
    useHistoryStore.setState({ history: saved });
    const showToast = vi.fn();
    const addDurableNotification = vi.fn();
    const cloudSync = createCloudSync();
    const { result } = renderHook(() => useDataExportImport({ showToast, addDurableNotification, cloudSync }));
    const history = [saved[0], { ...saved[1], rarity: 5 }, { ...common, id: '3', seqId: '3' }];
    act(() => result.current.setPendingImport({ data: { pools: [], history }, willSyncToCloud: false }));
    await act(() => result.current.confirmImport());
    expect(useHistoryStore.getState().history).toEqual(expect.arrayContaining([saved[0], saved[1], history[2]]));
    expect(useHistoryStore.getState().history).toHaveLength(3);
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning', message: expect.stringContaining('已存在 1 条，冲突 1 条') }));
    const notification = addDurableNotification.mock.calls[0][0];
    expect(notification).toMatchObject({ type: 'warning', message: expect.stringContaining('冲突 1 条') });
    expect(JSON.parse(notification.diagnosticText)).toMatchObject({ addedHistory: 1, duplicateHistory: 1, conflictHistory: 1, syncStatus: 'local' });
    expect(cloudSync.saveHistoryToCloud).not.toHaveBeenCalled();
  });

  it('cancels an in-flight history save when the owner switches and leaves its draft resumable', async () => {
    useAuthStore.setState({ user: { id: 'user-1' }, syncing: false });
    const cloudSync = createCloudSync();
    let completeSave;
    cloudSync.saveHistoryToCloud.mockReturnValueOnce(new Promise(resolve => { completeSave = resolve; }));
    const showToast = vi.fn();
    const { result } = renderHook(() => useDataExportImport({ showToast, cloudSync }));
    act(() => result.current.setPendingImport({ willSyncToCloud: true,
      data: { pools: [], history: [{ id: 'preview-1', poolId: 'pool-1', gameUid: 'game-1' }] } }));
    let confirming;
    act(() => { confirming = result.current.confirmImport(); });
    await waitFor(() => expect(cloudSync.saveHistoryToCloud).toHaveBeenCalledTimes(1));
    const [, { signal }] = cloudSync.saveHistoryToCloud.mock.calls[0];
    act(() => useAuthStore.setState({ user: { id: 'user-2' } }));
    expect(signal.aborted).toBe(true);
    expect(result.current.pendingImport).toBeNull();
    expect(useAuthStore.getState().syncing).toBe(false);
    act(() => useAuthStore.setState({ user: { id: 'user-1' } }));
    await act(async () => {
      completeSave({ saved: { history: 1 }, skipped: { history: 0 } });
      await confirming;
    });
    expect(cloudSync.refreshPersonalData).not.toHaveBeenCalled();
    expect(result.current.pendingImport).toMatchObject({ ownerId: 'user-1', progress: { phase: 'failed', completed: 0 } });
  });

  it('loads paged analysis history on click without exporting or replacing the partial store', async () => {
    const setSyncing = vi.fn();
    const setHistory = vi.fn();
    const partialHistory = [{ id: 'partial-record', user_id: 'user-1' }];
    const exportHistory = [{ id: 'full-record', user_id: 'user-1' }];
    const matchingAccount = {
      accountKey: 'game-1::server:1',
      gameUid: 'game-1',
      serverScope: '1',
      region: 'cn',
    };
    const otherAccount = {
      accountKey: 'game-2::server:2',
      gameUid: 'game-2',
      serverScope: '2',
      region: 'intl',
    };
    useAuthStore.setState({ user: { id: 'user-1' }, setSyncing });
    useHistoryStore.setState({ history: partialHistory, setHistory });
    usePersonalAnalysisStore.setState({
      ownerId: 'user-1',
      availability: 'ready',
      owner: { accounts: [matchingAccount, otherAccount] },
      meta: { ownerId: 'user-1' },
    });
    loadAllAccountGachaHistoryForAccounts.mockResolvedValue({
      history: exportHistory,
      accounts: [matchingAccount],
      warnings: [],
    });
    const showToast = vi.fn();
    const { result } = renderHook(() => useDataExportImport({
      showToast,
      cloudSync: createCloudSync(),
    }));

    expect(loadAllAccountGachaHistoryForAccounts).not.toHaveBeenCalled();
    let exported;
    await act(async () => {
      exported = await result.current.handleExportJSON({
        poolFilter: 'all',
        accountFilter: 'current',
        gameUid: matchingAccount.accountKey,
      });
    });

    expect(exported).toBe(true);
    expect(normalizeExportOptions).toHaveBeenCalledWith(expect.objectContaining({
      accountFilter: 'current',
    }), {
      currentGameUid: matchingAccount.accountKey,
      defaultFormat: 'internal_json_v3',
    });
    expect(loadAllAccountGachaHistoryForAccounts).toHaveBeenCalledWith({
      accounts: [matchingAccount],
      expectedOwnerId: 'user-1',
    });
    expect(buildExportPayload).toHaveBeenCalledWith(expect.objectContaining({
      history: exportHistory,
      options: expect.objectContaining({
        accountFilter: 'current',
        gameUid: matchingAccount.accountKey,
      }),
    }));
    expect(buildExportContent).toHaveBeenCalledTimes(1);
    expect(setSyncing.mock.calls).toEqual([[true], [false]]);
    expect(setHistory).not.toHaveBeenCalled();
    expect(useHistoryStore.getState().history).toBe(partialHistory);
    expect(loadWorkbenchEntriesForExport).toHaveBeenCalled();
  });

  it.each(['history', 'workbenchEntries'])('keeps the preview and writes nothing when %s contains an unopened pool', async field => {
    const setHistory = vi.fn(); const setPools = vi.fn();
    useAuthStore.setState({ user: { id: 'user-1' }, setSyncing: vi.fn() });
    useHistoryStore.setState({ history: [], setHistory });
    usePoolStore.setState({ pools: [{ id: 'pool-1', name: '尚未开放卡池', start_time: '2099-01-01' }], setPools });
    const showToast = vi.fn(); const cloudSync = createCloudSync();
    const { result } = renderHook(() => useDataExportImport({ showToast, cloudSync }));
    const pending = { willSyncToCloud: true, data: { pools: [{ id: 'pool-1', start_time: '2020-01-01' }], history: [], workbenchEntries: [],
      [field]: [{ id: 'future-record', poolId: 'pool-1', gameUid: 'game-1' }] } };
    act(() => result.current.setPendingImport(pending));
    await act(async () => result.current.confirmImport());
    expect(result.current.pendingImport).toMatchObject({ ...pending, ownerId: 'user-1' });
    expect(showToast).toHaveBeenCalledWith(expect.stringContaining('尚未开放'), 'warning');
    expect(setHistory).not.toHaveBeenCalled(); expect(setPools).not.toHaveBeenCalled();
    expect(cloudSync.saveHistoryToCloud).not.toHaveBeenCalled(); expect(importWorkbenchEntries).not.toHaveBeenCalled();
  });

  it('persists supplement-only reimports and refreshes personal analysis', async () => {
    useAuthStore.setState({ user: { id: 'user-1' }, setSyncing: vi.fn() });
    useHistoryStore.setState({ history: [], setHistory: vi.fn() });
    const cloudSync = createCloudSync();
    cloudSync.refreshPersonalData.mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useDataExportImport({ showToast: vi.fn(), cloudSync }));
    const supplements = [{ entryId: 'supplement', gameUid: 'game-1', serverScope: '1' }];
    act(() => result.current.setPendingImport({ willSyncToCloud: true, data: { pools: [], history: [], workbenchEntries: supplements } }));
    await act(async () => { await result.current.confirmImport(); });
    expect(importWorkbenchEntries).toHaveBeenCalledWith(supplements, expect.objectContaining({ expectedOwnerId: 'user-1' }));
    expect(cloudSync.saveHistoryToCloud).not.toHaveBeenCalled();
    expect(cloudSync.refreshPersonalData).toHaveBeenCalled();
    expect(result.current.pendingImport).toBeNull();
  });

  it('retains the import preview if supplement validation fails', async () => {
    useAuthStore.setState({ user: { id: 'user-1' }, setSyncing: vi.fn() });
    useHistoryStore.setState({ history: [], setHistory: vi.fn() });
    importWorkbenchEntries.mockRejectedValueOnce(new Error('覆盖范围冲突'));
    const showToast = vi.fn();
    const { result } = renderHook(() => useDataExportImport({ showToast, cloudSync: createCloudSync() }));
    const pending = { willSyncToCloud: true, data: { pools: [], history: [], workbenchEntries: [{ entryId: 'supplement' }] } };
    act(() => result.current.setPendingImport(pending));
    await act(async () => { await result.current.confirmImport(); });
    expect(result.current.pendingImport.data).toEqual(pending.data);
    expect(result.current.pendingImport.progress.phase).toBe('failed');
    expect(showToast).toHaveBeenCalledWith(expect.objectContaining({ type: 'warning', message: expect.stringContaining('导入预览已保留') }));
  });

  it('uses the scoped write receipt to preserve existing official records when the store holds a partial snapshot', async () => {
    useAuthStore.setState({ user: { id: 'user-1' }, setSyncing: vi.fn() });
    useHistoryStore.setState({ history: [], setHistory: vi.fn() });
    loadAccountGachaData.mockResolvedValue({ meta: { ownerId: 'user-1' }, history: [{ game_uid: '123', server_scope: '1', pool_id: 'pool-1', seq_id: '11' }] });
    const cloudSync = createCloudSync(); cloudSync.refreshPersonalData.mockResolvedValue({ ok: true });
    cloudSync.saveHistoryToCloud.mockResolvedValue({ saved: { history: 0 }, skipped: { history: 1 } });
    const { result } = renderHook(() => useDataExportImport({ showToast: vi.fn(), cloudSync }));
    act(() => result.current.setPendingImport({ willSyncToCloud: true, data: { sourceFormatId: 'lcx_wiki_json', pools: [],
      accounts: [{ gameUid: '123', nickName: '测试', serverId: '1' }],
      history: [{ gameUid: '123', serverScope: '1', poolId: 'pool-1', seqId: '11', name: '角色' }],
      workbenchEntries: [{ entryId: 'unknowns', gameUid: '123', serverScope: '1' }] } }));
    await act(async () => result.current.confirmImport());
    expect(loadAccountGachaData).not.toHaveBeenCalled();
    expect(cloudSync.saveHistoryToCloud).toHaveBeenCalledWith(
      [expect.objectContaining({ gameUid: '123', poolId: 'pool-1', seqId: '11' })],
      expect.objectContaining({ fileImport: true, batchNo: 0 })
    );
    expect(importRescueSupplements).toHaveBeenCalled();
    expect(result.current.pendingImport).toBeNull();
  });

  it('resumes a 2164-pull import after 400 saves, even when local history contains the entire failed import', async () => {
    const rows = Array.from({ length: 2164 }, (_, index) => ({ id: `endgacha:uid:pool-1:time:${index}`,
      gameUid: 'uid', serverId: 'bilibili', poolId: 'pool-1', seqId: String(index + 1), name: '武器', rarity: 4 }));
    useAuthStore.setState({ user: { id: 'user-1' }, setSyncing: vi.fn() });
    const setHistory = vi.fn();
    useHistoryStore.setState({ history: rows, setHistory });
    loadAccountGachaData.mockResolvedValue({ history: [], meta: { ownerId: 'user-1' } });
    const cloudSync = createCloudSync();
    let calls = 0;
    cloudSync.saveHistoryToCloud.mockImplementation(async batch => {
      if (++calls === 5) throw new Error('网络中断');
      return { saved: { history: batch.length }, skipped: { history: 0 } };
    });
    cloudSync.refreshPersonalData.mockResolvedValue({ ok: true });
    const { result } = renderHook(() => useDataExportImport({ showToast: vi.fn(), cloudSync }));
    act(() => result.current.setPendingImport({ willSyncToCloud: true, data: { pools: [], history: rows } }));
    await act(async () => result.current.confirmImport());
    expect(result.current.pendingImport.progress).toEqual({ phase: 'failed', completed: 400, total: 2164 });
    expect(setHistory).not.toHaveBeenCalled();
    expect(cloudSync.refreshPersonalData).not.toHaveBeenCalled();
    loadAccountGachaData.mockResolvedValue({ history: rows.slice(0, 400), meta: { ownerId: 'user-1' } });
    cloudSync.saveHistoryToCloud.mockClear();
    await act(async () => result.current.confirmImport());
    const resumed = cloudSync.saveHistoryToCloud.mock.calls.flatMap(([batch]) => batch);
    expect(resumed).toHaveLength(2164);
    expect(resumed[0].seqId).toBe('1');
    expect(cloudSync.saveHistoryToCloud.mock.calls[0][1]).toEqual(expect.objectContaining({ batchNo: 0 }));
    expect(loadAccountGachaData).not.toHaveBeenCalled();
    expect(result.current.pendingImport).toBeNull();
    expect(cloudSync.refreshPersonalData).toHaveBeenCalledTimes(1);
  });

  it.each(['登录账号已变化', '导入批次内容已变化'])('keeps the preview when the server rejects the batch: %s', async message => {
    useAuthStore.setState({ user: { id: 'user-1' }, setSyncing: vi.fn() });
    useHistoryStore.setState({ history: [], setHistory: vi.fn() });
    const cloudSync = createCloudSync();
    cloudSync.saveHistoryToCloud.mockRejectedValue(new Error(message));
    const { result } = renderHook(() => useDataExportImport({ showToast: vi.fn(), cloudSync }));
    act(() => result.current.setPendingImport({ willSyncToCloud: true, data: { pools: [], history: [{ id: 'r' }] } }));
    await act(async () => result.current.confirmImport());
    expect(result.current.pendingImport.progress.phase).toBe('failed');
    expect(cloudSync.saveHistoryToCloud).toHaveBeenCalledTimes(1);
    expect(cloudSync.refreshPersonalData).not.toHaveBeenCalled();
  });

  it('falls back to current history when a logged-in legacy session has no analysis snapshot', async () => {
    const setSyncing = vi.fn();
    const setHistory = vi.fn();
    const legacyHistory = [{ id: 'legacy-record', user_id: 'user-legacy' }];
    useAuthStore.setState({ user: { id: 'user-legacy' }, setSyncing });
    useHistoryStore.setState({ history: legacyHistory, setHistory });
    usePersonalAnalysisStore.setState(createPersonalAnalysisInitialState('legacy_session'));
    const { result } = renderHook(() => useDataExportImport({
      showToast: vi.fn(),
      cloudSync: createCloudSync(),
    }));

    await act(async () => {
      await result.current.handleExportJSON({
        poolFilter: 'all',
        accountFilter: 'all',
      });
    });

    expect(loadAllAccountGachaHistoryForAccounts).not.toHaveBeenCalled();
    expect(buildExportPayload).toHaveBeenCalledWith(expect.objectContaining({
      history: legacyHistory,
    }));
    expect(setSyncing).not.toHaveBeenCalled();
    expect(setHistory).not.toHaveBeenCalled();
  });

  it.each([
    ['account_gacha_history_owner_mismatch', '分页读取返回了不属于当前用户的抽卡记录'],
    ['history_revision_changed', '抽卡记录在分页读取期间再次发生变化'],
  ])('shows the existing export failure toast for %s', async (code, message) => {
    const setSyncing = vi.fn();
    const setHistory = vi.fn();
    const account = {
      accountKey: 'game-1::server:1',
      gameUid: 'game-1',
      serverScope: '1',
      region: 'cn',
    };
    useAuthStore.setState({ user: { id: 'user-1' }, setSyncing });
    useHistoryStore.setState({ history: [{ id: 'partial-record' }], setHistory });
    usePersonalAnalysisStore.setState({
      ownerId: 'user-1',
      availability: 'ready',
      owner: { accounts: [account] },
    });
    loadAllAccountGachaHistoryForAccounts.mockRejectedValue(
      Object.assign(new Error(message), { code })
    );
    const showToast = vi.fn();
    const { result } = renderHook(() => useDataExportImport({
      showToast,
      cloudSync: createCloudSync(),
    }));

    let exported;
    await act(async () => {
      exported = await result.current.handleExportJSON({
        poolFilter: 'all',
        accountFilter: 'all',
      });
    });

    expect(exported).toBe(false);
    expect(showToast).toHaveBeenCalledWith(`导出失败：${message}`, 'error');
    expect(setSyncing.mock.calls).toEqual([[true], [false]]);
    expect(setHistory).not.toHaveBeenCalled();
    expect(buildExportPayload).not.toHaveBeenCalled();
  });
});
