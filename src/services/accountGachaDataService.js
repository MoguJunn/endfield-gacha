import { getSameOriginAuthHeaders } from './authFetchService.js';
import { fetchJsonWithTimeout } from './supabaseRequest.js';
import { retryFileRequest } from './fileImportJobs.js';
import { unpackInheritanceProjection } from '../../shared/simulator/historyCodec.js';
import { PERSONAL_ANALYSIS_SCHEMA_VERSION } from '../../shared/personalAnalysisVersion.js';
import { createContributorDemoReadonlyError, isContributorDemoSessionActive } from '../dev/contributorDemoMode.js';
import { checkSnapshotVersions } from './snapshotChangeService.js';
import { readPersonalSnapshot } from './personalSnapshotCache.js';

const PERSONAL_ANALYSIS_TIMEOUT_MS = 120000;

async function buildAccountGachaHeaders() {
  const baseHeaders = {
    Accept: 'application/json',
  };
  const result = await getSameOriginAuthHeaders(baseHeaders, {
    syncSiteSession: false,
    useSiteSessionCache: true,
    allowSiteSessionToken: false,
  }).catch(() => ({ headers: baseHeaders }));

  return result.headers;
}

function createAccountGachaDataError(data, response, fallbackMessage, fallbackCode) {
  const error = new Error(data?.error || `${fallbackMessage} (${response.status})`);
  error.code = data?.code || fallbackCode;
  error.status = response.status;
  error.requestId = data?.requestId || response?.headers?.get?.('x-request-id') || null;
  throw error;
}

export async function exportSignedAkegfHistory(filters) {
  if (isContributorDemoSessionActive()) throw createContributorDemoReadonlyError();
  const headers = await buildAccountGachaHeaders();
  const params = new URLSearchParams({ ...filters, mode: 'akegf-export' });
  const { response, data } = await fetchJsonWithTimeout(`/api/account-gacha-data?${params}`, {
    method: 'GET', credentials: 'same-origin', headers,
  }, { label: 'akegf-export', timeoutMs: 65000, retries: 0 });
  if (!response.ok || data?.success !== true || typeof data.archiveText !== 'string' || !data.archiveText) {
    createAccountGachaDataError(data, response, '未收到已签名的 AKEGF 档案', 'akegf_export_failed');
  }
  return { archiveText: data.archiveText, skippedCount: data.skippedCount };
}

export async function loadAccountGachaData() {
  if (isContributorDemoSessionActive()) {
    const { getContributorDemoRuntimeHistory } = await import('../dev/contributorDemoRuntimeData.js');
    const history = getContributorDemoRuntimeHistory();
    return {
      history,
      source: 'contributor-local-sandbox',
      meta: { ownerId: 'demo:contributor-admin', count: history.length, readOnly: true },
      warnings: [{ code: 'contributor_local_sandbox' }],
    };
  }
  const headers = await buildAccountGachaHeaders();

  const { response, data } = await fetchJsonWithTimeout(
    '/api/account-gacha-data',
    {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    },
    {
      label: 'account-gacha-data',
      retries: 1,
    }
  );

  if (!response.ok || data?.success === false) {
    createAccountGachaDataError(data, response, '账号抽卡数据读取失败', 'account_gacha_data_load_failed');
  }

  return {
    history: Array.isArray(data?.history) ? data.history : [],
    source: data?.source || 'unknown',
    meta: data?.meta || null,
    warnings: Array.isArray(data?.warnings) ? data.warnings : [],
  };
}

export async function loadAccountGachaAnalysis({ ownerId = '', checkVersion = false, accountKey = '', viewKey = '', locale = 'zh-CN' } = {}) {
  if (!ownerId || isContributorDemoSessionActive()) return fetchAccountGachaAnalysis({ accountKey, viewKey, locale });
  const versions = await checkSnapshotVersions(ownerId, { force: checkVersion });
  return readPersonalSnapshot({ ownerId, key: JSON.stringify(['analysis', accountKey, viewKey, locale]), version: versions.personal?.analysis,
    fetcher: async () => {
      const result = await fetchAccountGachaAnalysis({ accountKey, viewKey, locale });
      if (['building', 'stale'].includes(result.availability)) void checkSnapshotVersions(ownerId, { force: true }).catch(() => {});
      return { ...result, meta: { ...result.meta, clientSnapshotVersion: versions.personal?.analysis } };
    } });
}

async function fetchAccountGachaAnalysis({ accountKey = '', viewKey = '', locale = 'zh-CN' } = {}) {
  if (isContributorDemoSessionActive()) {
    const { getContributorDemoRuntimeAnalysis } = await import('../dev/contributorDemoRuntimeData.js');
    return getContributorDemoRuntimeAnalysis({ accountKey, viewKey, locale });
  }
  const headers = await buildAccountGachaHeaders();
  const params = new URLSearchParams({ mode: 'analysis' });
  if (accountKey) {
    params.set('accountKey', accountKey);
  }
  if (viewKey) {
    params.set('viewKey', viewKey);
  }
  if (locale) {
    params.set('locale', locale);
  }

  const { response, data } = await fetchJsonWithTimeout(
    `/api/account-gacha-data?${params.toString()}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    },
    {
      label: 'account-gacha-data-analysis',
      // 本地 transient fallback 需要读取完整 owner 历史并构建全部视图，
      // 数据量较大时可能超过普通 GET 的 45 秒预算。Abort 后服务端任务仍可能
      // 继续执行，因此这里也不能自动重试，避免并行重复计算。
      timeoutMs: PERSONAL_ANALYSIS_TIMEOUT_MS,
      retries: 0,
    }
  );

  if (!response.ok || data?.success === false) {
    createAccountGachaDataError(data, response, '账号抽卡分析读取失败', 'account_gacha_analysis_load_failed');
  }

  const availability = data?.availability;
  if (!['ready', 'stale', 'building', 'empty'].includes(availability)) {
    createAccountGachaDataError(
      {
        code: 'personal_analysis_response_invalid',
        error: '账号抽卡分析返回了无法识别的快照状态',
        requestId: data?.requestId,
      },
      response,
      '账号抽卡分析响应无效',
      'personal_analysis_response_invalid'
    );
  }

  return {
    availability,
    schemaVersion: Math.max(1, Number(data?.schemaVersion) || 1),
    owner: data?.owner && typeof data.owner === 'object' ? data.owner : null,
    scope: data?.scope && typeof data.scope === 'object' ? data.scope : null,
    source: data?.source || 'unknown',
    meta: data?.meta || null,
    warnings: Array.isArray(data?.warnings) ? data.warnings : [],
  };
}

export async function loadSimulatorInheritance({ accountKey = '' } = {}) {
  if (isContributorDemoSessionActive()) {
    const { getContributorDemoRuntimeSimulatorInheritance } = await import('../dev/contributorDemoRuntimeData.js');
    const result = getContributorDemoRuntimeSimulatorInheritance({ accountKey });
    return {
      ...result,
      simulatorInheritance:
        result.availability === 'ready' ? unpackInheritanceProjection(result.simulatorInheritance) : null,
    };
  }
  const headers = await buildAccountGachaHeaders();
  const params = new URLSearchParams({ mode: 'simulator-inheritance' });
  if (accountKey) params.set('accountKey', accountKey);
  const { response, data } = await fetchJsonWithTimeout(
    `/api/account-gacha-data?${params.toString()}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    },
    { label: 'account-gacha-data-simulator-inheritance', retries: 0 }
  );
  if (!response.ok || data?.success === false) {
    createAccountGachaDataError(data, response, '模拟器继承快照读取失败', 'simulator_inheritance_load_failed');
  }
  const projection = data?.simulatorInheritance;
  const readyValid =
    data?.schemaVersion === PERSONAL_ANALYSIS_SCHEMA_VERSION &&
    projection?.contractVersion === 2 &&
    projection?.historyEncoding === 1 &&
    projection?.histories?.version === 1 &&
    projection?.session?.version === 2 &&
    projection?.session?.scope === data?.meta?.accountKey &&
    (!accountKey || accountKey === data?.meta?.accountKey) &&
    data?.meta?.scopeRevision !== null &&
    data?.meta?.scopeRevision !== undefined &&
    String(data.meta.scopeRevision) === String(data.meta.scopeSnapshotRevision) &&
    projection?.histories &&
    typeof projection.histories === 'object' &&
    !Array.isArray(projection.histories) &&
    typeof projection?.catalogSignature === 'string';
  if (!['ready', 'building', 'empty'].includes(data?.availability) || (data.availability === 'ready' && !readyValid)) {
    createAccountGachaDataError(
      {
        code: 'simulator_inheritance_response_invalid',
        error: '模拟器继承快照版本或修订号无效',
      },
      response,
      '模拟器继承响应无效',
      'simulator_inheritance_response_invalid'
    );
  }
  return {
    availability: data.availability,
    schemaVersion: data.schemaVersion,
    simulatorInheritance: data.availability === 'ready' ? unpackInheritanceProjection(projection) : null,
    source: data.source || 'unknown',
    meta: data.meta || null,
    warnings: Array.isArray(data.warnings) ? data.warnings : [],
  };
}

export async function loadAccountGachaSeqKeys({ gameUid = '', accountKey = '', serverId = '', region = '' } = {}) {
  if (isContributorDemoSessionActive()) {
    const { getContributorDemoRuntimeHistory } = await import('../dev/contributorDemoRuntimeData.js');
    const history = getContributorDemoRuntimeHistory();
    return {
      keys: history.map((record) => ({
        gameUid: record.game_uid,
        poolId: record.pool_id,
        seqId: record.seq_id,
      })),
      source: 'contributor-local-sandbox',
      meta: { ownerId: 'demo:contributor-admin', readOnly: true, gameUid, accountKey, serverId, region },
      warnings: [{ code: 'contributor_demo_data' }],
    };
  }
  const headers = await buildAccountGachaHeaders();
  const params = new URLSearchParams({ mode: 'seq-keys' });
  if (gameUid) {
    params.set('gameUid', gameUid);
  }
  if (accountKey) {
    params.set('accountKey', accountKey);
  }
  if (serverId) {
    params.set('serverId', serverId);
  }
  if (region) {
    params.set('region', region);
  }

  const { response, data } = await fetchJsonWithTimeout(
    `/api/account-gacha-data?${params.toString()}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    },
    {
      label: 'account-gacha-data-seq-keys',
      retries: 1,
    }
  );

  if (!response.ok || data?.success === false) {
    createAccountGachaDataError(data, response, '账号抽卡记录查重失败', 'account_gacha_data_seq_keys_failed');
  }

  return {
    keys: Array.isArray(data?.keys) ? data.keys : [],
    source: data?.source || 'unknown',
    meta: data?.meta || null,
    warnings: Array.isArray(data?.warnings) ? data.warnings : [],
  };
}

export async function loadAccountGachaHistoryPage({
  gameUid = '',
  accountKey = '',
  serverScope = '',
  poolId = '',
  region = '',
  cursor = '',
  limit = 50,
} = {}) {
  if (isContributorDemoSessionActive()) {
    const { getContributorDemoRuntimeHistoryPage } = await import('../dev/contributorDemoRuntimeData.js');
    return getContributorDemoRuntimeHistoryPage({ poolId, cursor, limit });
  }
  const headers = await buildAccountGachaHeaders();
  const params = new URLSearchParams({
    mode: 'history',
    gameUid: String(gameUid || '').trim(),
    serverScope: String(serverScope || '').trim(),
    limit: String(limit || 50),
  });
  if (accountKey) {
    params.set('accountKey', accountKey);
  }
  if (poolId) {
    params.set('poolId', poolId);
  }
  if (region) {
    params.set('region', region);
  }
  if (cursor) {
    params.set('cursor', cursor);
  }

  const { response, data } = await fetchJsonWithTimeout(
    `/api/account-gacha-data?${params.toString()}`,
    {
      method: 'GET',
      credentials: 'same-origin',
      headers,
    },
    {
      label: 'account-gacha-data-history-page',
      retries: 1,
    }
  );

  if (!response.ok || data?.success === false) {
    createAccountGachaDataError(data, response, '账号抽卡记录读取失败', 'account_gacha_history_page_failed');
  }

  const pageTotal = data?.page?.total;

  return {
    records: Array.isArray(data?.records) ? data.records : [],
    page: {
      limit: Number(data?.page?.limit || limit || 50),
      nextCursor: data?.page?.nextCursor || null,
      hasMore: data?.page?.hasMore === true,
      total:
        pageTotal !== null && pageTotal !== undefined && Number.isFinite(Number(pageTotal)) ? Number(pageTotal) : null,
      revision:
        data?.page?.revision !== null && data?.page?.revision !== undefined
          ? String(data.page.revision)
          : data?.meta?.revision !== null && data?.meta?.revision !== undefined
            ? String(data.meta.revision)
            : null,
    },
    scope: data?.scope || null,
    source: data?.source || 'unknown',
    meta: data?.meta || null,
    warnings: Array.isArray(data?.warnings) ? data.warnings : [],
  };
}

function createHistoryExportError(message, code) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function normalizeHistoryExportAccount(account, accountIndex) {
  const normalized = {
    ...(account && typeof account === 'object' ? account : {}),
    accountKey: String(account?.accountKey || account?.account_key || '').trim(),
    gameUid: String(account?.gameUid || account?.game_uid || '').trim(),
    serverScope: String(account?.serverScope || account?.server_scope || '').trim(),
    region: String(account?.region || '').trim(),
  };

  if (!normalized.accountKey || !normalized.gameUid || !normalized.serverScope) {
    throw createHistoryExportError(
      `第 ${accountIndex + 1} 个导出账号缺少 accountKey、gameUid 或 serverScope`,
      'account_gacha_history_account_invalid'
    );
  }

  return normalized;
}

function buildHistoryExportRecordKey(record) {
  return JSON.stringify(
    [
      record?.id ?? record?.recordId ?? record?.record_id ?? '',
      record?.gameUid ?? record?.game_uid ?? '',
      record?.serverScope ?? record?.server_scope ?? '',
      record?.poolId ?? record?.pool_id ?? '',
      record?.seqId ?? record?.seq_id ?? '',
    ].map((value) => String(value ?? ''))
  );
}

export async function loadAllAccountGachaHistoryForAccounts({
  accounts = [],
  expectedOwnerId = '',
  onProgress = null,
  pageLimit = 200,
  maxPagesPerAccount = 5000,
} = {}) {
  const normalizedAccounts = (Array.isArray(accounts) ? accounts : []).map(normalizeHistoryExportAccount);

  if (normalizedAccounts.length === 0) {
    return { history: [], accounts: [], warnings: [] };
  }

  const normalizedExpectedOwnerId = String(expectedOwnerId || '').trim();
  if (!normalizedExpectedOwnerId) {
    throw createHistoryExportError('全量读取抽卡记录时缺少 expectedOwnerId', 'account_gacha_history_owner_required');
  }

  const normalizedPageLimit = Math.max(1, Number.parseInt(String(pageLimit || ''), 10) || 200);
  const normalizedMaxPages = Math.max(1, Number.parseInt(String(maxPagesPerAccount || ''), 10) || 5000);
  const declaredTotal = normalizedAccounts.every(
    (account) => Number.isFinite(Number(account.recordCount)) && Number(account.recordCount) >= 0
  )
    ? normalizedAccounts.reduce((sum, account) => sum + Number(account.recordCount), 0)
    : null;
  const history = [];
  const historyKeys = new Set();
  const warnings = [];

  for (let accountIndex = 0; accountIndex < normalizedAccounts.length; accountIndex += 1) {
    const account = normalizedAccounts[accountIndex];
    let revisionRetryUsed = false;

    while (true) {
      const accountHistory = [];
      const accountHistoryKeys = new Set();
      const accountWarnings = [];
      const seenCursors = new Set();
      let cursor = '';
      let pageCount = 0;
      let accountRevision = null;
      let accountTotal = null;

      try {
        while (true) {
          if (pageCount >= normalizedMaxPages) {
            throw createHistoryExportError(
              `第 ${accountIndex + 1} 个账号的抽卡记录超过分页读取上限`,
              'account_gacha_history_page_limit_exceeded'
            );
          }

          // eslint-disable-next-line no-await-in-loop -- export pages must remain ordered and cursor-bound
          const result = await loadAccountGachaHistoryPage({
            accountKey: account.accountKey,
            gameUid: account.gameUid,
            serverScope: account.serverScope,
            region: account.region,
            cursor,
            limit: normalizedPageLimit,
          });
          pageCount += 1;

          const responseOwnerId = String(result?.meta?.ownerId || '').trim();
          if (responseOwnerId !== normalizedExpectedOwnerId) {
            throw createHistoryExportError(
              '分页读取返回了不属于当前用户的抽卡记录',
              'account_gacha_history_owner_mismatch'
            );
          }

          const pageRevision =
            result?.page?.revision === null || result?.page?.revision === undefined
              ? null
              : String(result.page.revision);
          if (accountRevision !== null && pageRevision !== accountRevision) {
            throw createHistoryExportError('抽卡记录在分页读取期间发生变化，请重新导出', 'history_revision_changed');
          }
          if (accountRevision === null) {
            accountRevision = pageRevision;
          }
          if (pageCount === 1 && Number.isFinite(Number(result?.page?.total))) {
            accountTotal = Math.max(0, Number(result.page.total));
          }

          (Array.isArray(result?.records) ? result.records : []).forEach((record) => {
            const recordKey = buildHistoryExportRecordKey(record);
            if (!accountHistoryKeys.has(recordKey)) {
              accountHistoryKeys.add(recordKey);
              accountHistory.push(record);
            }
          });
          accountWarnings.push(...(Array.isArray(result?.warnings) ? result.warnings : []));

          onProgress?.({
            accountIndex,
            accountCount: normalizedAccounts.length,
            loaded: history.length + accountHistory.length,
            total: declaredTotal ?? history.length + (accountTotal ?? accountHistory.length),
          });

          if (result?.page?.hasMore !== true) {
            break;
          }

          const nextCursor = String(result?.page?.nextCursor || '').trim();
          if (!nextCursor || seenCursors.has(nextCursor)) {
            throw createHistoryExportError(
              `第 ${accountIndex + 1} 个账号返回了重复的分页游标`,
              'account_gacha_history_cursor_repeated'
            );
          }
          seenCursors.add(nextCursor);
          cursor = nextCursor;
        }

        accountHistory.forEach((record) => {
          const recordKey = buildHistoryExportRecordKey(record);
          if (!historyKeys.has(recordKey)) {
            historyKeys.add(recordKey);
            history.push(record);
          }
        });
        warnings.push(...accountWarnings);
        break;
      } catch (error) {
        if (error?.code === 'history_revision_changed' && !revisionRetryUsed) {
          revisionRetryUsed = true;
          continue;
        }
        throw error;
      }
    }
  }

  return {
    history,
    accounts: normalizedAccounts,
    warnings,
  };
}

export async function saveAccountGachaData({ pools = [], history = [], expectedOwnerId, fileImport = false, uploadId, batchNo, signal } = {}) {
  signal?.throwIfAborted();
  if (isContributorDemoSessionActive()) {
    throw createContributorDemoReadonlyError('saveAccountGachaData');
  }
  const headers = await buildAccountGachaHeaders();
  signal?.throwIfAborted();
  headers['Content-Type'] = 'application/json';
  const send = async () => {
    const { response, data } = await fetchJsonWithTimeout(
    '/api/account-gacha-data',
    {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      ...(signal ? { signal } : {}),
      body: JSON.stringify({ pools, history, expectedOwnerId, ...(fileImport ? { action: 'saveFileHistory', uploadId, batchNo } : {}) }),
    },
    {
      label: 'account-gacha-data-save',
      retries: fileImport ? 0 : 1,
    }
    );
    if (!response.ok || data?.success === false) {
      createAccountGachaDataError(data, response, '账号抽卡数据保存失败', 'account_gacha_data_save_failed');
    }
    return data;
  };
  const data = fileImport && uploadId && Number.isInteger(batchNo) ? await retryFileRequest(send, signal) : await send();

  return {
    saved: data?.saved || { pools: 0, history: 0 },
    skipped: data?.skipped || { pools: 0, history: 0 },
    ...(data?.conflicts ? { conflicts: data.conflicts } : {}),
  };
}

export async function updateAccountGachaServerLabel({
  gameUid = '',
  accountKey = '',
  currentServerId = '',
  currentRegion = '',
  serverId = '',
  region = '',
  mergeGameUid = false,
} = {}) {
  if (isContributorDemoSessionActive()) {
    throw createContributorDemoReadonlyError('updateAccountGachaServerLabel');
  }
  const headers = await buildAccountGachaHeaders();
  headers['Content-Type'] = 'application/json';

  const { response, data } = await fetchJsonWithTimeout(
    '/api/account-gacha-data',
    {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        action: 'updateServerLabel',
        gameUid,
        accountKey,
        currentServerId,
        currentRegion,
        serverId,
        region,
        mergeGameUid,
      }),
    },
    {
      label: 'account-gacha-data-update-server-label',
      retries: 1,
    }
  );

  if (!response.ok || data?.success === false) {
    createAccountGachaDataError(data, response, '账号区服标签更新失败', 'account_gacha_data_server_label_failed');
  }

  return {
    updated: Number(data?.updated || 0),
    deletedDuplicates: Number(data?.deletedDuplicates || 0),
    unchanged: Number(data?.unchanged || 0),
    serverId: data?.serverId || null,
    region: data?.region || null,
  };
}

export async function resolveAccountGachaAliases({ poolIds = [], characterIds = [] } = {}) {
  if (isContributorDemoSessionActive()) {
    return {
      poolAliases: Object.fromEntries((poolIds || []).map((id) => [id, id])),
      characterAliases: Object.fromEntries((characterIds || []).map((id) => [id, id])),
    };
  }
  const headers = await buildAccountGachaHeaders();
  headers['Content-Type'] = 'application/json';

  const { response, data } = await fetchJsonWithTimeout(
    '/api/account-gacha-data',
    {
      method: 'POST',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        action: 'resolveAliases',
        poolIds,
        characterIds,
      }),
    },
    {
      label: 'account-gacha-data-aliases',
      retries: 1,
    }
  );

  if (!response.ok || data?.success === false) {
    createAccountGachaDataError(data, response, '账号抽卡数据 ID 解析失败', 'account_gacha_data_alias_failed');
  }

  return {
    poolAliases: data?.poolAliases && typeof data.poolAliases === 'object' ? data.poolAliases : {},
    characterAliases: data?.characterAliases && typeof data.characterAliases === 'object' ? data.characterAliases : {},
  };
}

export async function updateAccountGachaRecord({
  recordId,
  gameUid,
  serverScope,
  currentPoolId,
  seqId,
  editVersion,
  changes,
  reason = '',
} = {}) {
  if (isContributorDemoSessionActive()) {
    throw createContributorDemoReadonlyError('updateAccountGachaRecord');
  }
  const headers = await buildAccountGachaHeaders();
  headers['Content-Type'] = 'application/json';

  const { response, data } = await fetchJsonWithTimeout(
    '/api/account-gacha-data',
    {
      method: 'PATCH',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify({
        recordId,
        gameUid,
        serverScope,
        currentPoolId,
        seqId,
        editVersion,
        changes,
        reason,
      }),
    },
    {
      label: 'account-gacha-data-record-update',
      retries: 0,
    }
  );

  if (!response.ok || data?.success === false) {
    createAccountGachaDataError(data, response, '抽卡记录更新失败', 'account_gacha_record_update_failed');
  }

  return {
    updated: Number(data?.updated || 0),
    record: data?.record || null,
  };
}

export async function deleteAccountGachaData(payload) {
  if (isContributorDemoSessionActive()) {
    throw createContributorDemoReadonlyError('deleteAccountGachaData');
  }
  const headers = await buildAccountGachaHeaders();
  headers['Content-Type'] = 'application/json';

  const { response, data } = await fetchJsonWithTimeout(
    '/api/account-gacha-data',
    {
      method: 'DELETE',
      credentials: 'same-origin',
      headers,
      body: JSON.stringify(payload || {}),
    },
    {
      label: 'account-gacha-data-delete',
      retries: 1,
    }
  );

  if (!response.ok || data?.success === false) {
    createAccountGachaDataError(data, response, '账号抽卡数据删除失败', 'account_gacha_data_delete_failed');
  }

  return {
    deleted: data?.deleted || { pools: 0, history: 0 },
  };
}

export function deleteAccountGachaRecords(recordIds, expectedOwnerId) {
  return deleteAccountGachaData({
    action: 'records',
    recordIds,
    expectedOwnerId,
  });
}

export function deleteAccountGachaRecord({ recordId, gameUid, serverScope, currentPoolId, seqId, reason = '' } = {}) {
  return deleteAccountGachaData({
    action: 'record',
    recordId,
    gameUid,
    serverScope,
    currentPoolId,
    seqId,
    reason,
  });
}

export function deleteAccountGachaPoolHistory(poolId, expectedOwnerId) {
  return deleteAccountGachaData({
    action: 'poolHistory',
    poolId,
    expectedOwnerId,
  });
}

export function deleteAccountGachaPool(poolId, expectedOwnerId) {
  return deleteAccountGachaData({
    action: 'pool',
    poolId,
    expectedOwnerId,
  });
}

export function deleteAllAccountGachaData(expectedOwnerId) {
  return deleteAccountGachaData({
    action: 'all',
    expectedOwnerId,
  });
}

export default {
  deleteAccountGachaData,
  deleteAccountGachaPool,
  deleteAccountGachaPoolHistory,
  deleteAccountGachaRecord,
  deleteAccountGachaRecords,
  deleteAllAccountGachaData,
  loadAccountGachaAnalysis,
  loadAccountGachaData,
  loadAllAccountGachaHistoryForAccounts,
  loadAccountGachaHistoryPage,
  loadAccountGachaSeqKeys,
  resolveAccountGachaAliases,
  saveAccountGachaData,
  updateAccountGachaServerLabel,
  updateAccountGachaRecord,
};
