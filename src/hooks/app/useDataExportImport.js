import { useState, useCallback, useEffect, useRef } from 'react';
import {
  useHistoryStore,
  usePoolStore,
  useAuthStore,
  usePersonalAnalysisStore,
} from '../../stores';
import { supabase } from '../../supabaseClient';
import { enqueueFileImport, fileJobsEnabled } from '../../services/fileImportJobs.js';
import { FILE_IMPORT_BATCH_SIZE, orderFileHistory } from '../../../shared/fileImportJob.js';
import { exportSignedAkegfHistory, loadAllAccountGachaHistoryForAccounts } from '../../services/accountGachaDataService.js';
import { applyCloudDataToStores } from '../../utils/cloudDataSync.js';
import {
  buildImportedGameAccountMetadataEntries,
  isGameAccountSelectionMatch,
  saveGameAccountMetadata
} from '../../utils/gameAccountMetadata.js';
import {
  DRAFT_STORAGE_KEY,
  readOwnedImportDraft,
  writeOwnedImportDraft,
} from '../../utils/importPendingDraft.js';
import { buildImportResultNotification } from '../../utils/notificationModel.js';
import { resolveImportResultActionHref } from '../../utils/importResultSummary.js';
import { characterCache } from '../../utils/characterUtils.js';
import { useI18n } from '../../i18n/index.js';
import { validateWorkbenchPoolOperations } from '../../../shared/workbenchPoolAvailability.js';
import { ACCOUNT_SERVER_LABEL_OPTIONS } from '../../utils/accountServerLabelCorrection.js';
import { AKEGF_ARCHIVE_STORAGE_LIMIT, AKEGF_FORMAT, isAkegfArchive } from '../../utils/akegfFormat.js';

function parseXlsxOffThread(content, options, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('../../utils/xlsxImportWorker.js', import.meta.url), { type: 'module' });
    const finish = (value, error) => {
      signal.removeEventListener('abort', abort);
      worker.terminate();
      if (error) reject(error);
      else resolve(value);
    };
    const abort = () => finish(null, signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => finish(data.value, data.error ? new Error(data.error) : null);
    worker.onerror = () => finish(null, new Error('Excel 解析线程无法运行，请重新选择文件。'));
    try {
      worker.postMessage({ content, options }, [content]);
    } catch (error) {
      finish(null, error);
    }
  });
}

function normalizeImportAccountOverride(accountOverride = null) {
  if (!accountOverride || typeof accountOverride !== 'object') {
    return null;
  }

  const gameUid = String(accountOverride.gameUid || accountOverride.game_uid || '').trim();
  const nickName = String(accountOverride.nickName || accountOverride.nick_name || '').trim();

  if (!gameUid || !nickName) {
    return null;
  }

  const serverId = String(accountOverride.serverId || '').trim();
  const server = ACCOUNT_SERVER_LABEL_OPTIONS.find(option => option.serverId === serverId);
  return { gameUid, nickName, ...(server ? { serverId, serverScope: serverId, region: server.region } : {}) };
}

function applyImportAccountOverride(importedData, accountOverride = null) {
  const normalizedAccount = normalizeImportAccountOverride(accountOverride);
  if (!normalizedAccount) {
    return importedData;
  }

  return {
    ...importedData,
    accounts: [{
      ...(Array.isArray(importedData.accounts) ? importedData.accounts[0] : {}),
      ...normalizedAccount,
    }],
    history: (importedData.history || []).map((record) => ({
      ...record,
      gameUid: normalizedAccount.gameUid,
      game_uid: normalizedAccount.gameUid,
      nickName: normalizedAccount.nickName,
      nick_name: normalizedAccount.nickName,
      ...(normalizedAccount.serverId ? { serverId: normalizedAccount.serverId, server_id: normalizedAccount.serverId,
        serverScope: normalizedAccount.serverId, server_scope: normalizedAccount.serverId, region: normalizedAccount.region } : {})
    })),
    workbenchEntries: (importedData.workbenchEntries || []).map(entry => ({ ...entry, gameUid: normalizedAccount.gameUid,
      ...(normalizedAccount.serverId ? { serverScope: normalizedAccount.serverId } : {}) }))
  };
}

/**
 * 数据导入导出 Hook
 */
export function useDataExportImport({
  showToast,
  cloudSync,
  addDurableNotification = null,
}) {
  const { locale } = useI18n();
  const user = useAuthStore(state => state.user);
  const authResolved = useAuthStore(state => state.authResolved);
  const ownerId = user?.id || null;
  const pools = usePoolStore(state => state.pools);
  const currentPoolId = usePoolStore(state => state.currentPoolId);
  const currentGameUid = usePoolStore(state => state.currentGameUid);
  const setPools = usePoolStore(state => state.setPools);
  const switchPool = usePoolStore(state => state.switchPool);
  const switchGameAccount = usePoolStore(state => state.switchGameAccount);
  const history = useHistoryStore(state => state.history);
  const setHistory = useHistoryStore(state => state.setHistory);
  const setSyncing = useAuthStore(state => state.setSyncing);
  const analysisAvailability = usePersonalAnalysisStore(state => state.availability);
  const analysisAccounts = usePersonalAnalysisStore(state => state.owner?.accounts ?? null);

  const { savePoolToCloud, saveHistoryToCloud, refreshPersonalData } = cloudSync;

  const [draft, setPendingImportState] = useState(null);
  const pendingImport = draft?.ownerId === ownerId ? draft : null;
  const [importWizardOpen, setImportWizardOpen] = useState(false);
  const [akegfPreview, setAkegfPreview] = useState(null);
  const [akegfVerification, setAkegfVerification] = useState(null);
  const signedSource = useRef(null);
  const importInFlight = useRef(null);
  const fileRequest = useRef(null);
  const fileAwaitingSession = useRef(null);
  const persistedDraft = useRef(null);
  const storageFailure = useRef(null);

  useEffect(() => {
    const cancel = () => {
      fileRequest.current?.abort();
      importInFlight.current?.abort();
      importInFlight.current = null;
    };
    const unsubscribe = useAuthStore.subscribe((state, previous) => {
      if ((state.user?.id || null) === (previous.user?.id || null)) return;
      setAkegfPreview(null);
      setAkegfVerification(null);
      signedSource.current = null;
      if (previous.authResolved || previous.user) fileAwaitingSession.current = null;
      const wasImporting = Boolean(importInFlight.current);
      cancel();
      if (wasImporting && state.syncing) state.setSyncing(false);
      setPendingImportState(current => current?.progress && current.progress.phase !== 'failed'
        ? { ...current, progress: { ...current.progress, phase: 'failed' } }
        : current);
    });
    return () => {
      unsubscribe();
      fileAwaitingSession.current = null;
      cancel();
    };
  }, []);

  const openImportWizard = useCallback(() => {
    setImportWizardOpen(true);
  }, []);

  const closeImportWizard = useCallback(() => {
    fileAwaitingSession.current = null;
    fileRequest.current?.abort();
    fileRequest.current = null;
    setAkegfPreview(null);
    setAkegfVerification(null);
    signedSource.current = null;
    setImportWizardOpen(false);
  }, []);

  const setPendingImport = useCallback((nextValue) => {
    if ((useAuthStore.getState().user?.id || null) !== ownerId) return;
    setPendingImportState(nextValue ? {
      ...nextValue, ownerId,
      createdAt: nextValue.createdAt || new Date().toISOString(),
      uploadId: nextValue.uploadId || crypto.randomUUID(),
    } : null);
    if (!nextValue) {
      persistedDraft.current = null;
      void writeOwnedImportDraft(ownerId, null).catch(() => {
        showToast('无法清除已保存的导入草稿，刷新后可能再次显示。', 'warning');
      });
    }
  }, [ownerId, showToast]);

  useEffect(() => {
    if (!authResolved) return undefined;
    let active = true;
    try {
      if (sessionStorage.getItem(DRAFT_STORAGE_KEY)) {
        sessionStorage.removeItem(DRAFT_STORAGE_KEY);
        showToast('旧版导入草稿缺少账号信息，请重新选择文件。', 'warning');
      }
    } catch { /* browser storage can be unavailable */ }
    void readOwnedImportDraft(ownerId).then(restored => {
      if (!active || !restored) return;
      setPendingImportState(current => current?.ownerId === ownerId ? current : restored);
    }).catch(() => {
      if (active && globalThis.indexedDB) showToast('无法读取之前的导入草稿，可重新选择文件。', 'warning');
    });
    return () => {
      active = false;
    };
  }, [authResolved, ownerId, showToast]);
  useEffect(() => () => fileRequest.current?.abort(), [ownerId]);

  useEffect(() => {
    if (!pendingImport) return;
    const progressOnly = pendingImport.restoredFromDraft || persistedDraft.current === pendingImport.data;
    persistedDraft.current = pendingImport.data;
    void writeOwnedImportDraft(ownerId, pendingImport, { progressOnly }).catch(() => {
      if (storageFailure.current === pendingImport.createdAt || (useAuthStore.getState().user?.id || null) !== ownerId) return;
      storageFailure.current = pendingImport.createdAt;
      showToast('此导入预览仅在当前页面可用，刷新前请先完成保存。', 'warning');
    });
  }, [ownerId, pendingImport, showToast]);

  const getRecordGameUid = useCallback((record) => (
    record?.gameUid || record?.game_uid || null
  ), []);

  const resolvePreferredImportedGameUid = useCallback((historyRecords, importedAccounts = []) => {
    const availableGameUids = [
      ...new Set([...(Array.isArray(historyRecords) ? historyRecords : []).map(getRecordGameUid),
        ...importedAccounts.map(account => account.gameUid || account.game_uid)].filter(Boolean))
    ];

    if (currentGameUid && availableGameUids.includes(currentGameUid)) {
      return currentGameUid;
    }

    const importedAccountUid = importedAccounts
      .map((account) => account?.gameUid || account?.hgUid || null)
      .find((value) => value && availableGameUids.includes(value));

    return importedAccountUid || availableGameUids[0] || null;
  }, [currentGameUid, getRecordGameUid]);

  const triggerFileDownload = useCallback((content, mimeType, extension, fileName = '') => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const now = new Date();
    const pad = n => n.toString().padStart(2, '0');
    const timeStr = `${now.getFullYear().toString().slice(-2)}-${pad(now.getMonth()+1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
    link.download = fileName || `endfield-gacha-export-${timeStr}.${extension}`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }, []);

  const exportByFormat = useCallback(async (scopeOrOptions, formatId) => {
    try {
      const {
        buildExportContent,
        buildExportPayload,
        normalizeExportOptions,
      } = await import('../../utils/dataExport.js');
      const normalizedOptions = normalizeExportOptions(scopeOrOptions, {
        currentGameUid,
        defaultFormat: formatId,
      });
      if (normalizedOptions.dateFrom && normalizedOptions.dateTo && normalizedOptions.dateFrom > normalizedOptions.dateTo) {
        showToast(locale === 'en-US' ? 'End date must be on or after the start date.' : '结束日期必须等于或晚于开始日期。', 'warning');
        return false;
      }
      const hasAnalysisSnapshot = Boolean(user) && ['ready', 'stale', 'empty'].includes(analysisAvailability);
      let exportHistory = history;

      if (hasAnalysisSnapshot) {
        if (analysisAvailability === 'empty') {
          exportHistory = [];
        } else {
          const availableAccounts = Array.isArray(analysisAccounts) ? analysisAccounts : [];
          const selectedAccountValue = normalizedOptions.gameUid || currentGameUid;
          const selectedAccounts = normalizedOptions.accountFilter === 'all'
            ? availableAccounts
            : availableAccounts.filter((account) => (
                isGameAccountSelectionMatch(account, selectedAccountValue)
              ));

          setSyncing(true);
          try {
            const result = await loadAllAccountGachaHistoryForAccounts({
              accounts: selectedAccounts,
              expectedOwnerId: user.id,
            });
            exportHistory = result.history;
          } finally {
            setSyncing(false);
          }
        }
      }

      let workbenchEntries = [];
      if (user && formatId === 'internal_json_v3') {
        const { loadWorkbenchEntriesForExport } = await import('../../services/workbenchTransferService.js');
        workbenchEntries = await loadWorkbenchEntriesForExport([...(analysisAccounts || []), ...exportHistory]);
      }
      await characterCache.load();
      const payload = buildExportPayload({
        history: exportHistory,
        pools: Array.isArray(pools) ? pools : [],
        currentPoolId,
        currentGameUid,
        currentUserId: user?.id || null,
        characterCatalog: characterCache.getAll(),
        workbenchEntries,
        options: normalizedOptions
      });
      if (payload.history.length === 0 && !payload.supplements?.workbenchEntries?.length) {
        showToast('所选条件下无数据可导出', 'warning');
        return false;
      }

      const file = formatId === AKEGF_FORMAT
        ? await buildExportContent(formatId, payload, { english: locale === 'en-US' })
        : await buildExportContent(formatId, payload);
      if ((useAuthStore.getState().user?.id || null) !== ownerId) return false;
      triggerFileDownload(file.content, file.mimeType, file.extension, file.fileName);
      return true;
    } catch (error) {
      showToast(`导出失败：${error?.message || '导出模块加载失败'}`, 'error');
      return false;
    }
  }, [analysisAccounts, analysisAvailability, currentGameUid, currentPoolId, history, locale, ownerId, pools, setSyncing, showToast, triggerFileDownload, user]);

  const handleExportAkegf = useCallback(async (scopeOrOptions, { signed = false } = {}) => {
    if (!signed) return exportByFormat(scopeOrOptions, AKEGF_FORMAT);
    if (!ownerId) return false;
    try {
      const { buildDateBoundary, normalizeExportOptions } = await import('../../utils/dataExport.js');
      const options = normalizeExportOptions(scopeOrOptions, { currentGameUid });
      const start = buildDateBoundary(options.dateFrom, false);
      const end = buildDateBoundary(options.dateTo, true);
      if ((options.dateFrom && start === null) || (options.dateTo && end === null) || (start !== null && end !== null && start > end)) {
        throw new RangeError(locale === 'en-US' ? 'Invalid export date range.' : '导出日期范围无效。');
      }
      if (useAuthStore.getState().user?.id !== ownerId) return false;
      const { archiveText, skippedCount } = await exportSignedAkegfHistory({
        expectedOwnerId: ownerId,
        accountKey: options.accountFilter === 'all' ? '' : options.gameUid || '',
        poolId: (options.poolFilter === 'current' ? currentPoolId : options.poolFilter === 'specific' ? options.poolId : '') || '',
        start: start === null ? '' : new Date(start).toISOString(),
        end: end === null ? '' : new Date(end + 1).toISOString(),
        locale,
      });
      if (useAuthStore.getState().user?.id !== ownerId) return false;
      triggerFileDownload(archiveText, 'application/json;charset=utf-8', 'json', `endfield-akegf-v1.2-${new Date().toISOString().slice(0, 10)}.json`);
      if (skippedCount > 0) {
        showToast(locale === 'en-US'
          ? `${skippedCount} records without matching official import evidence were skipped. Use v1.1 to export the full selection.`
          : `已跳过 ${skippedCount} 条无法核对官方来源的流水。可用 v1.1 导出完整范围。`, 'warning');
      }
      return true;
    } catch (error) {
      if (useAuthStore.getState().user?.id === ownerId) {
        showToast(`${locale === 'en-US' ? 'Export failed' : '导出失败'} · ${error.message}`, 'error');
      }
      return false;
    }
  }, [currentGameUid, currentPoolId, exportByFormat, locale, ownerId, showToast, triggerFileDownload]);

  const exportAkegfPreview = useCallback(async () => {
    if (!akegfPreview) return;
    const signal = fileRequest.current?.signal;
    try {
      const { buildAkegfDownload } = await import('../../utils/akegf.js');
      if (signal?.aborted) return;
      const file = buildAkegfDownload(akegfPreview.endfield, { english: locale === 'en-US' });
      triggerFileDownload(file.content, file.mimeType, file.extension, file.fileName);
    } catch (error) {
      showToast(error.message, 'error');
    }
  }, [akegfPreview, locale, showToast, triggerFileDownload]);

  const downloadSignedAkegf = useCallback(() => {
    if (!signedSource.current || !['verified', 'example'].includes(akegfVerification?.status)) return;
    triggerFileDownload(signedSource.current, 'application/json;charset=utf-8', 'json', 'endfield-akegf-v1.2.json');
  }, [akegfVerification, triggerFileDownload]);

  const saveSignedAkegf = useCallback(async () => {
    const source = signedSource.current;
    const signal = fileRequest.current?.signal;
    if (!ownerId || !source || akegfVerification?.status !== 'verified' || !signal) throw new Error('请重新打开已验签档案并登录。');
    const { saveAkegfArchive } = await import('../../services/dataWorkbenchService.js');
    const result = await saveAkegfArchive(source, { expectedOwnerId: ownerId, signal });
    if (!result?.digest) throw new Error('服务器没有返回档案保存结果。');
  }, [akegfVerification, ownerId]);

  // 通用导出函数 - JSON
  const handleExportJSON = useCallback((scopeOrOptions) => {
    return exportByFormat(scopeOrOptions, 'internal_json_v3');
  }, [exportByFormat]);

  // 通用导出函数 - CSV
  const handleExportCSV = useCallback((scopeOrOptions) => {
    return exportByFormat(scopeOrOptions, 'internal_csv_flat');
  }, [exportByFormat]);

  const handleExportEndfieldGachaUserDataZip = useCallback((scopeOrOptions) => {
    return exportByFormat(scopeOrOptions, 'bhaoo_endfield_gacha_userdata_zip');
  }, [exportByFormat]);

  const handleExportEndfieldGachaHelperJSON = useCallback((scopeOrOptions) => {
    return exportByFormat(scopeOrOptions, 'endfield_gacha_helper_json');
  }, [exportByFormat]);

  const handleExportEndfieldGachaHelperCSV = useCallback((scopeOrOptions) => {
    return exportByFormat(scopeOrOptions, 'endfield_gacha_helper_csv');
  }, [exportByFormat]);

  const handleExportEndfieldGachaHelperUserDataZip = useCallback((scopeOrOptions) => {
    return exportByFormat(scopeOrOptions, 'endfield_gacha_helper_userdata_zip');
  }, [exportByFormat]);

  const handleExportEndgachaKwerTopPlainJSON = useCallback((scopeOrOptions) => {
    return exportByFormat(scopeOrOptions, 'endgacha_kwer_top_plain_json');
  }, [exportByFormat]);

  const handleExportEndgachaKwerTopPlainTXT = useCallback((scopeOrOptions) => {
    return exportByFormat(scopeOrOptions, 'endgacha_kwer_top_plain_txt');
  }, [exportByFormat]);

  // 导入文件处理
  const parseImportFile = useCallback((file) => {
    fileRequest.current?.abort();
    signedSource.current = null;
    const request = new AbortController();
    fileRequest.current = request;
    const canPublish = () => !request.signal.aborted && (useAuthStore.getState().user?.id || null) === ownerId;

    const maxSize = 10 * 1024 * 1024;
    if (file.size > maxSize) {
      showToast("文件过大，最大支持 10MB", 'error');
      return;
    }

    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const [
          { parseImportFileContent },
          { validateAndNormalizeImportData }
        ] = await Promise.all([
          import('../../utils/dataImportFileParser.js'),
          import('../../utils/dataImport.js')
        ]);
        let importPools = pools;
        const loadRescueDirectory = async () => {
          const { loadAllPoolsForCatalog, mergePoolCollections } = await import('../../services/poolReadService.js');
          const [catalog] = await Promise.all([loadAllPoolsForCatalog(), characterCache.load()]);
          if (!catalog.length) throw new Error('未能加载卡池目录，请稍后重试文件导入。');
          // The personal pool list may only contain pools with existing history.
          // Name-based third-party files need the full public catalog as well.
          importPools = mergePoolCollections(catalog, pools);
        };
        const isExcel = file.name.toLowerCase().endsWith('.xlsx');
        if (isExcel) await loadRescueDirectory();
        const importOptions = { fileName: file.name, existingPools: importPools, characters: characterCache.getAll() };
        const importedData = isExcel && typeof Worker === 'function'
          ? await parseXlsxOffThread(e.target.result, importOptions, request.signal)
          : await parseImportFileContent(e.target.result, importOptions);
        if (isAkegfArchive(importedData)) {
          const { validateAkegfArchive } = await import('../../utils/akegf.js');
          if (!canPublish()) return;
          const archive = validateAkegfArchive(importedData, { english: locale === 'en-US' });
          if (archive.info.version === 'v1.1') {
            setAkegfVerification({ status: 'unsigned' });
            setAkegfPreview(archive);
            return;
          }
          const { verifyAkegfSignedText } = await import('../../utils/akegfSignature.js');
          const rawText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
          if (!canPublish()) return;
          setAkegfVerification({ status: 'checking' });
          setAkegfPreview(archive);
          const { status, provider } = await verifyAkegfSignedText(rawText, { signal: request.signal });
          if (canPublish()) {
            signedSource.current = ['verified', 'example'].includes(status) ? rawText : null;
            setAkegfVerification({ status, provider, canSave: Boolean(user && supabase && file.size <= AKEGF_ARCHIVE_STORAGE_LIMIT),
              tooLargeToSave: file.size > AKEGF_ARCHIVE_STORAGE_LIMIT });
          }
          return;
        }
        if (importedData?.code === 0 && Array.isArray(importedData.data?.list)) await loadRescueDirectory();
        if (!canPublish()) return;

        const validation = validateAndNormalizeImportData(importedData, {
          existingPools: importPools,
          currentUserId: user?.id || null,
          sourceFileName: file.name,
          characters: characterCache.getAll(),
        });
        if (!validation.valid) {
          showToast({
            type: 'error',
            title: '数据验证失败',
            message: validation.errors.slice(0, 3).join('\n'),
            source: 'import.fileValidation',
            diagnostic: {
              phase: 'file_import_validation',
              fileName: file.name,
              fileSize: file.size,
              errors: validation.errors,
            },
          });
          return;
        }

        const willSyncToCloud = !!(user && supabase);
        const nextPendingImport = {
          data: validation.normalizedData,
          willSyncToCloud,
          stats: validation.stats,
          sourceFile: {
            name: file.name,
            size: file.size,
            type: file.type || null,
            lastModified: file.lastModified || null
          },
          createdAt: new Date().toISOString()
        };

        setPendingImport(nextPendingImport);
        closeImportWizard();
        showToast({
          type: 'info',
          title: '导入预览已生成',
          message: `已解析 ${validation.stats.historyCount} 条明细、${validation.stats.supplementCount || 0} 条补录、${validation.stats.poolCount} 个卡池。请在预览中核对后保存。`,
          source: 'import.filePreview'
        });

      } catch (error) {
        if (!canPublish()) return;
        showToast({
          type: 'error',
          title: locale === 'en-US' ? 'Import failed' : '导入失败',
          message: error?.code === 'simulator_export' && locale === 'en-US'
            ? 'This file contains simulated pulls. You can’t import them into your real pull history.'
            : error?.message || '文件解析错误，请确认导入文件格式。',
          source: 'import.fileParse',
          diagnostic: {
            phase: 'file_import_parse',
            fileName: file.name,
            fileSize: file.size,
            fileType: file.type || null,
            error
          }
        });
      }
    };
    if (file.name.toLowerCase().endsWith('.xlsx')) {
      reader.readAsArrayBuffer(file);
    } else {
      reader.readAsText(file);
    }
  }, [closeImportWizard, locale, ownerId, pools, setPendingImport, showToast, user]);

  const handleImportFile = useCallback(event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file) return;
    if (!authResolved && !user) {
      fileAwaitingSession.current = file;
      showToast(locale === 'en-US' ? 'Checking your account before preparing the file preview.' : '正在确认登录状态，随后会打开文件预览。', 'info');
      return;
    }
    fileAwaitingSession.current = null;
    parseImportFile(file);
  }, [authResolved, user, parseImportFile, showToast, locale]);

  useEffect(() => {
    if (!authResolved || !fileAwaitingSession.current) return;
    const file = fileAwaitingSession.current;
    fileAwaitingSession.current = null;
    parseImportFile(file);
  }, [authResolved, parseImportFile]);

  // 确认导入
  const confirmImport = useCallback(async (options = {}) => {
    const operation = new AbortController();
    const isCurrentOwner = () => !operation.signal.aborted && (useAuthStore.getState().user?.id || null) === ownerId;
    if (!pendingImport || !isCurrentOwner() || importInFlight.current) return;
    importInFlight.current = operation;
    try {

    const { willSyncToCloud } = pendingImport;
    const accountOverride = pendingImport.accountOverride ?? normalizeImportAccountOverride(options.accountOverride);
    const importedData = applyImportAccountOverride(pendingImport.data, accountOverride);
    const authoritativePools = [...(pools || []), ...(importedData.pools || []).filter(pool => !(pools || []).some(existing => existing.id === pool.id))];
    const availability = validateWorkbenchPoolOperations({
      entries: [...(importedData.history || []), ...(importedData.workbenchEntries || [])], pools: authoritativePools,
    });
    if (availability.length) {
      showToast(`${availability.map(item => item.message).join('；')}导入预览已保留。`, 'warning');
      return;
    }
    const supplementCount = importedData.workbenchEntries?.length || 0;
    if (importedData.accountServerMissing && !ACCOUNT_SERVER_LABEL_OPTIONS.some(option => option.serverId === importedData.accounts?.[0]?.serverId)) {
      showToast('请先选择这份 Excel 对应的游戏区服，导入预览已保留。', 'warning');
      return;
    }
    if (supplementCount && (!willSyncToCloud || !user)) {
      showToast('补录数据需要登录后由服务器校验保存，导入预览已保留。', 'warning');
      return;
    }
    let savedCount = 0;
    let insertedCount = 0;
    let existingCount = 0;
    let conflictCount = 0;
    const updateProgress = (phase, completed, total) => setPendingImportState(current => (
      isCurrentOwner() && current?.createdAt === pendingImport.createdAt && current.ownerId === ownerId
        ? { ...current, accountOverride, progress: { phase, completed, total } } : current
    ));

    const newPools = [...(pools || [])];
    const existingPoolIds = new Set(newPools.map(pool => pool?.id).filter(Boolean));
    const addedPools = [];
    importedData.pools.forEach((impPool) => {
      if (!existingPoolIds.has(impPool.id)) {
        newPools.push(impPool);
        addedPools.push(impPool);
        existingPoolIds.add(impPool.id);
      }
    });

    const cloudImport = willSyncToCloud && user;
    let localMerge = null;
    if (!cloudImport) {
      const { mergeImportedHistory } = await import('../../utils/importHistoryMerge.js');
      if (!isCurrentOwner()) return;
      localMerge = mergeImportedHistory(importedData.history, history, newPools);
    }
    const addedHistory = cloudImport
      ? orderFileHistory(importedData.history)
      : localMerge.added;
    const newHistory = localMerge?.history ?? importedData.history;

    const importedAccounts = buildImportedGameAccountMetadataEntries({
      accounts: importedData.accounts || [],
      historyRecords: importedData.history || [],
      importedAt: importedData.importedAt,
      importSource: importedData.sourceFormatId || 'file_import'
    });

    const preferredImportedGameUid = resolvePreferredImportedGameUid(newHistory, importedAccounts);
    const actionHref = resolveImportResultActionHref();
    const viewImportedDataAction = {
      label: locale === 'en-US' ? 'View imported data' : '查看已导入数据',
      href: actionHref,
      variant: 'primary',
    };
    const buildImportNotificationPayload = ({
      status,
      partial = false,
      source,
      syncedToCloud,
      completedAt,
      error = null,
    }) => ({
      status,
      partial,
      source,
      sourceFormatId: importedData.sourceFormatId,
      sourceFormatLabel: importedData.sourceFormatLabel,
      data: importedData,
      addedPools: addedPools.length,
      addedHistory: localMerge?.added.length ?? insertedCount,
      duplicateHistory: localMerge?.existingCount ?? existingCount,
      conflictHistory: localMerge?.conflicts ?? conflictCount,
      poolCount: importedData.pools?.length || 0,
      syncedToCloud,
      completedAt,
      actionHref,
      error,
    });

    const applyImportedData = () => {
      importedAccounts.forEach(account => saveGameAccountMetadata(account));
      applyCloudDataToStores(
        { pools: newPools, history: newHistory },
        { setPools, switchPool, setHistory, preferredPoolId: currentPoolId, preferredGameUid: preferredImportedGameUid }
      );
      if (preferredImportedGameUid) {
        switchGameAccount(preferredImportedGameUid);
      }
    };

    if (willSyncToCloud && user) {
      setSyncing(true);
      const background = pendingImport.progress?.background ?? (fileJobsEnabled() && !pendingImport.progress);
      if (background && (addedHistory.length || supplementCount)) {
        const progress = (phase, completed, total) => setPendingImportState(current => (
          isCurrentOwner() && current?.uploadId === pendingImport.uploadId && current.ownerId === ownerId
            ? { ...current, accountOverride, progress: { phase, completed, total, background: true } } : current
        ));
        try {
          await enqueueFileImport(importedData, {
            ownerId, uploadId: pendingImport.uploadId, signal: operation.signal,
            onProgress: (completed, total) => progress('uploading', completed, total),
          });
          if (!isCurrentOwner()) return;
          importedAccounts.forEach(account => saveGameAccountMetadata(account));
          setPendingImport(null);
          showToast(locale === 'en-US' ? 'Upload received. You can close this page and check progress later.'
            : '文件已接收，后台将继续导入。现在可以关闭页面。', 'info');
        } catch (error) {
          if (!isCurrentOwner()) return;
          progress('failed', 0, addedHistory.length);
          showToast(error.message || '文件上传尚未确认，请保留预览重试。', 'warning');
        }
        return;
      }
      updateProgress('saving', 0, addedHistory.length);
      try {
        for (const pool of addedPools) {
          if (!isCurrentOwner()) return;
          // eslint-disable-next-line no-await-in-loop -- imported pools are synced sequentially so partial failures stay attributable
          const saved = await savePoolToCloud(pool);
          if (!saved) throw new Error(`卡池“${pool.name}”保存失败，请重试`);
        }
        const batchSize = FILE_IMPORT_BATCH_SIZE;
        for (let i = 0; i < addedHistory.length; i += batchSize) {
          if (!isCurrentOwner()) return;
          const batch = addedHistory.slice(i, i + batchSize);
          // eslint-disable-next-line no-await-in-loop -- imported history batches are intentionally serialized
          const receipt = await saveHistoryToCloud(batch, {
            fileImport: true, uploadId: pendingImport.uploadId, batchNo: i / batchSize, signal: operation.signal,
          });
          if (!isCurrentOwner()) return;
          const inserted = Number(receipt?.saved?.history);
          const existing = Number(receipt?.skipped?.history);
          const conflicts = Number(receipt?.conflicts?.history || 0);
          if (inserted + existing + conflicts !== batch.length) {
            throw new Error('服务器未确认这一批记录全部保存，请重试继续导入');
          }
          insertedCount += inserted;
          existingCount += existing;
          conflictCount += conflicts;
          savedCount += inserted + existing;
          if (conflicts > 0) throw new Error(`${conflicts} 条记录与云端内容冲突，已保留云端记录。`);
          updateProgress('saving', savedCount, addedHistory.length);
        }
        if (!isCurrentOwner()) return;
        if (supplementCount) {
          if (['endfield_helper_summary_xlsx', 'lcx_wiki_json'].includes(importedData.sourceFormatId)) {
            const { importRescueSupplements } = await import('../../services/rescueImportService.js');
            if (!isCurrentOwner()) return;
            await importRescueSupplements(importedData, { expectedOwnerId: ownerId, signal: operation.signal });
          } else {
            const { importWorkbenchEntries } = await import('../../services/workbenchTransferService.js');
            if (!isCurrentOwner()) return;
            await importWorkbenchEntries(importedData.workbenchEntries, { expectedOwnerId: ownerId, signal: operation.signal });
          }
        }

        if (!isCurrentOwner()) return;
        importedAccounts.forEach(account => saveGameAccountMetadata(account));
        if (typeof refreshPersonalData === 'function' && user) {
          updateProgress('refreshing', savedCount, addedHistory.length);
          const refreshResult = await refreshPersonalData(user, {
            kind: 'mutation',
            reason: 'file_import_complete',
            preferredPoolId: currentPoolId,
            preferredGameUid: preferredImportedGameUid,
          });
          if (!isCurrentOwner()) return;
          if (!refreshResult?.ok && !refreshResult?.stale) {
            throw refreshResult?.error || new Error('导入成功，但云端数据校验失败');
          }
          if (preferredImportedGameUid) {
            switchGameAccount(preferredImportedGameUid);
          }
        }

        setPendingImport(null);
        const duplicateHistory = existingCount;
        const completedAt = new Date().toISOString();
        showToast({
          type: 'success',
          title: '导入成功',
          message: `导入完成：新增 ${insertedCount} 条记录，已存在 ${duplicateHistory} 条${supplementCount ? `，${supplementCount} 条补录已校验保存` : ''}，已同步到云端。`,
          source: 'import.confirm',
          actions: [viewImportedDataAction]
        });
        addDurableNotification?.(buildImportResultNotification(buildImportNotificationPayload({
          status: 'success',
          source: 'import.confirm',
          syncedToCloud: true,
          completedAt,
        }), { locale }));
      } catch (syncError) {
        if (!isCurrentOwner()) return;
        updateProgress('failed', savedCount, addedHistory.length);
        const completedAt = new Date().toISOString();
        showToast({
          type: 'warning',
          title: '部分成功',
          message: `已新增 ${insertedCount} 条，已存在 ${existingCount} 条，共确认 ${savedCount}/${addedHistory.length} 条。${syncError.message}。导入预览已保留。`,
          source: 'import.cloudSync',
          diagnostic: {
            phase: 'file_import_cloud_sync',
            sourceFormatId: importedData.sourceFormatId,
            addedPools: addedPools.length,
            addedHistory: addedHistory.length,
            duplicateHistory: existingCount,
            conflictHistory: conflictCount,
            error: syncError
          },
          actions: [viewImportedDataAction]
        });
        addDurableNotification?.(buildImportResultNotification(buildImportNotificationPayload({
          status: 'partial',
          partial: true,
          source: 'import.cloudSync',
          syncedToCloud: false,
          completedAt,
          error: syncError,
        }), { locale }));
      }
    } else {
      applyImportedData();
      setPendingImport(null);
      const { existingCount: duplicateHistory, conflicts } = localMerge;
      const completedAt = new Date().toISOString();
      showToast({
        type: conflicts ? 'warning' : 'success',
        title: conflicts ? '导入存在冲突' : '导入成功',
        message: `新增 ${addedHistory.length} 条记录，已存在 ${duplicateHistory} 条${conflicts ? `，冲突 ${conflicts} 条，已保留原记录` : ''}。`,
        source: 'import.confirm',
        actions: [viewImportedDataAction]
      });
      addDurableNotification?.(buildImportResultNotification(buildImportNotificationPayload({
        status: 'success',
        source: 'import.confirm',
        syncedToCloud: false,
        completedAt,
      }), { locale }));
    }
    } catch (error) {
      if (isCurrentOwner()) showToast({
        type: 'error',
        title: locale === 'en-US' ? 'Import failed' : '导入失败',
        message: locale === 'en-US' ? 'Your preview is still available. Retry the import.' : '导入预览已保留，可以重试。',
        source: 'import.confirm',
        diagnostic: { phase: 'file_import_confirm', error },
      });
    } finally {
      if (importInFlight.current === operation) importInFlight.current = null;
      if (isCurrentOwner()) setSyncing(false);
    }
  }, [addDurableNotification, pendingImport, ownerId, pools, history, currentPoolId, locale, refreshPersonalData, resolvePreferredImportedGameUid, savePoolToCloud, saveHistoryToCloud, setHistory, setPendingImport, setPools, setSyncing, showToast, switchGameAccount, switchPool, user]);

  return {
    pendingImport,
    akegfPreview,
    akegfVerification,
    downloadSignedAkegf,
    saveSignedAkegf,
    exportAkegfPreview,
    handleExportAkegf,
    setPendingImport,
    importWizardOpen,
    openImportWizard,
    closeImportWizard,
    handleExportJSON,
    handleExportCSV,
    handleExportEndfieldGachaUserDataZip,
    handleImportFile,
    handleExportEndfieldGachaHelperJSON,
    handleExportEndfieldGachaHelperCSV,
    handleExportEndfieldGachaHelperUserDataZip,
    handleExportEndgachaKwerTopPlainJSON,
    handleExportEndgachaKwerTopPlainTXT,
    confirmImport
  };
}

export default useDataExportImport;
